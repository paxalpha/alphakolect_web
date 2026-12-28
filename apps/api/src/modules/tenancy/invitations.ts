import type {
  AcceptInvitationRequest,
  CreateInvitationRequest,
  Invitation,
  InvitationList,
  InvitationListQuery,
} from '@alphakolect/contracts';
import { refusalMessage } from '../../platform/authorization.js';
import type { Db } from '../../platform/db.js';
import type { Mailer } from '../../platform/email.js';
import { AppError } from '../../platform/errors.js';
import { decodeCursor, pageOf } from '../../platform/pagination.js';
import { withTenant, type TenantContext } from '../../platform/tenant.js';
import type { AuditLog } from '../audit/index.js';
import { INVITATION_TTL_SECONDS, invitationAcceptEmail, invitationSetupEmail } from '../identity/index.js';
import { burnPasswordCheck, verifyPassword } from '../identity/index.js';
import type { RateLimiter } from '../identity/index.js';
import type { IdentityRepository } from '../identity/index.js';
import type { RequestContext } from '../../platform/request-context.js';
import { hashReceivedToken, newOpaqueToken } from '../identity/index.js';
import { tenancyRepository as repo, type InvitationRow } from './repository.js';

// Staff and agent invitations (P4.6; TARGET_ARCHITECTURE ADR-15 T10, T11, T16; D12).
//
// Issuing and revoking: whoever holds merchant.invitations.manage (checked first by the router's policy middleware,
// P5.4), through the scoped repository; the database decides authority again from the session and every rule, and
// tells this service which email to send — an account-setup link to a new person, the invitation link to an existing
// account, nothing to a disabled one. The issuer's answer never reveals which (D12).
// Acceptance by an existing account: the invitation link plus that account's password (T11), rate-limited, one
// generic error for every failure; the database re-checks the invitation, the business and the person at that
// moment and creates the membership and consumes the invitation together. A new person joins by finishing account
// setup (identity.complete_account_setup admits their invitations, T10).

export const toInvitation = (row: InvitationRow, now = new Date()): Invitation => ({
  invitationId: row.id,
  email: row.email,
  displayName: row.display_name ?? null,
  kind: row.kind,
  roleId: row.role_id,
  branchId: row.branch_id,
  status: row.accepted_at
    ? 'accepted'
    : row.revoked_at
      ? 'revoked'
      : row.expires_at <= now
        ? 'expired'
        : 'pending',
  expiresAt: row.expires_at.toISOString(),
  createdAt: row.created_at.toISOString(),
});

const invalidInvitation = () =>
  new AppError(
    400,
    'INVALID_INVITATION',
    'This invitation cannot be used. Check the link, your email and your password, or ask for a new invitation.',
  );

export type InvitationDeps = {
  db: Db;
  identity: IdentityRepository;
  audit: Pick<AuditLog, 'recordBestEffort'>;
  limiter: RateLimiter;
  mailer: Pick<Mailer, 'dispatch'>;
  webAppUrl: string;
};

export class InvitationService {
  constructor(private readonly deps: InvitationDeps) {}

  /** One page of the invitations, newest first: the open ones (pending and unexpired) or all (P5.8, O9). */
  async list(tenant: TenantContext, query: InvitationListQuery, now = new Date()): Promise<InvitationList> {
    // A cursor is bound to its status filter: one from status=all is refused for the open list, and the reverse.
    const scope = `listInvitations|status=${query.status}`;
    const after = decodeCursor(query.cursor, scope);
    const rows = await withTenant(this.deps.db, tenant, (tx) =>
      repo.invitations(tx, null, { status: query.status, page: { limit: query.limit, after } }),
    );
    return pageOf(rows, query.limit, scope, (row) => toInvitation(row, now));
  }

  async create(
    tenant: TenantContext,
    input: CreateInvitationRequest,
    ctx: RequestContext,
  ): Promise<InvitationRow> {
    const { db, audit, limiter, mailer, webAppUrl } = this.deps;
    const event = this.event(tenant, 'merchant.invitation_issued', null, ctx);
    await limiter.enforce('invitation_issue', ctx.ip, tenant.merchantId);

    const token = newOpaqueToken();
    const setup = newOpaqueToken();
    const result = await withTenant(db, tenant, async (tx) => {
      if (input.displayName) await repo.nameNewInvitation(tx, input.displayName);
      const issued = await repo.issueInvitation(
        tx,
        {
          email: input.email,
          kind: input.kind,
          roleId: input.roleId ?? null,
          branchId: input.branchId ?? null,
        },
        token.hash,
        setup.hash,
        INVITATION_TTL_SECONDS,
        ctx,
      );
      // On success the function wrote the invitation's audit row itself, in this transaction (pattern A, §8.1).
      if (issued.outcome !== 'ok') return { issued, row: null, business: null };
      const [row] = await repo.invitations(tx, issued.invitation_id);
      // The business's name for the email: the issuer's own business (read_own_membership; no permission needed).
      const own = await repo.ownMembership(tx);
      return { issued, row: row!, business: own!.merchant_name };
    });

    const { issued, row, business } = result;
    if (issued.outcome !== 'ok') {
      await audit.recordBestEffort({
        ...event,
        outcome: issued.outcome === 'forbidden' ? 'denied' : 'failure',
        summary: { reason: issued.outcome },
      });
      if (issued.outcome === 'forbidden') {
        throw new AppError(403, 'FORBIDDEN', refusalMessage('merchant.invitations.manage'));
      }
      throw issued.outcome === 'already_member'
        ? new AppError(409, 'ALREADY_MEMBER', 'This person is already a member of the business')
        : new AppError(409, 'INVALID_ASSIGNMENT', 'The role or branch is not an active one of this business');
    }

    // Sent only after the commit: an email never announces an invitation that does not exist.
    if (issued.delivery === 'setup') {
      mailer.dispatch(invitationSetupEmail(row!.email, webAppUrl, setup.raw, business!));
    } else if (issued.delivery === 'accept') {
      mailer.dispatch(invitationAcceptEmail(row!.email, webAppUrl, token.raw, business!));
    }
    return row!;
  }

  async revoke(tenant: TenantContext, invitationId: string, ctx: RequestContext): Promise<InvitationRow> {
    const { db, audit } = this.deps;
    const event = this.event(tenant, 'merchant.invitation_revoked', invitationId, ctx);

    const result = await withTenant(db, tenant, async (tx) => {
      // On success the function wrote the revocation's audit row itself, in this transaction (pattern A, §8.1).
      const outcome = await repo.revokeInvitation(tx, invitationId, ctx);
      if (outcome !== 'ok') return { outcome, row: null };
      const [row] = await repo.invitations(tx, invitationId);
      return { outcome, row: row! };
    });
    if (result.outcome !== 'ok') {
      await audit.recordBestEffort({
        ...event,
        outcome: result.outcome === 'forbidden' ? 'denied' : 'failure',
        summary: { reason: result.outcome },
      });
      switch (result.outcome) {
        case 'forbidden':
          throw new AppError(403, 'FORBIDDEN', refusalMessage('merchant.invitations.manage'));
        case 'not_found':
          throw new AppError(404, 'NOT_FOUND', 'Invitation not found');
        case 'invalid_transition':
          throw new AppError(409, 'INVALID_LIFECYCLE_TRANSITION', 'The invitation is no longer pending');
      }
    }
    return result.row!;
  }

  /** T11: an existing account joins with the invitation link and its password. */
  async accept(input: AcceptInvitationRequest, ctx: RequestContext): Promise<void> {
    const { db, identity, audit, limiter } = this.deps;
    await limiter.enforce('invitation_accept', ctx.ip, input.email);

    const candidate = await identity.loginIdentity(input.email);
    // D12: an unknown account costs the same password check as a known one and fails identically.
    const passwordOk = candidate?.password_hash
      ? await verifyPassword(input.password, candidate.password_hash)
      : await burnPasswordCheck(input.password);
    const tokenHash = hashReceivedToken(input.token);

    const event = {
      action: 'auth.invitation_accepted' as const,
      actorIdentityId: candidate?.identity_id ?? null,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      requestId: ctx.requestId,
    };
    const fail = async (reason: string) => {
      await audit.recordBestEffort({ ...event, outcome: 'failure', summary: { reason } });
      return invalidInvitation();
    };

    if (!candidate || !passwordOk) throw await fail(candidate ? 'wrong_password' : 'unknown_account');
    if (!tokenHash) throw await fail('malformed_token');

    // The database admits and records the acceptance (#14) together (pattern A, P5.5): the actor is the invitation's
    // identity, never this request's claim of one; the request context is recorded as given.
    const outcome = await db.transaction(async (tx) => {
      const [result] = await tx.query<{ outcome: string }>(
        `SELECT outcome FROM tenancy.accept_invitation($1, $2, $3, $4, $5)`,
        [tokenHash, candidate.identity_id, ctx.ip, ctx.userAgent, ctx.requestId],
      );
      return result!.outcome;
    });
    if (outcome !== 'ok') throw await fail(outcome);
  }

  private event<A extends 'merchant.invitation_issued' | 'merchant.invitation_revoked'>(
    tenant: TenantContext,
    action: A,
    targetId: string | null,
    ctx: RequestContext,
  ) {
    return {
      action,
      merchantId: tenant.merchantId,
      actorIdentityId: tenant.identityId,
      actorAudience: tenant.audience,
      actorMembershipId: tenant.membershipId,
      targetType: 'invitation',
      targetId,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      requestId: ctx.requestId,
    };
  }
}
