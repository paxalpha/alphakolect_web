import type { AssignMemberRequest, Member, MemberList, PageQuery } from '@alphakolect/contracts';
import { refusalMessage } from '../../platform/authorization.js';
import type { Db } from '../../platform/db.js';
import { AppError } from '../../platform/errors.js';
import { decodeCursor, pageOf } from '../../platform/pagination.js';
import { withTenant, type TenantContext } from '../../platform/tenant.js';
import type { AuditLog } from '../audit/index.js';
import type { RequestContext } from '../../platform/request-context.js';
import {
  tenancyRepository as repo,
  type MemberRow,
  type MembershipAction,
  type MembershipChange,
} from './repository.js';

// Members are managed by whoever holds merchant.members.manage — in practice the owner until P5.6 lets roles hold it
// (P4.5; ADR-15 T5, T7, T8, T15; ADR-16).
//
// The router's policy middleware answers early with 403 (P5.4); the database functions decide authority again from
// the session, at the moment of the change, under the merchant lock — they are the boundary, that check only the
// courtesy. Each change and its audit row commit together; a refused one is audited on its own. The effect on the
// member is immediate: their next request re-reads the membership (T5), and a deactivation also revokes their
// sessions.

const AUDIT_ACTION = {
  assign: 'merchant.member_assigned',
  deactivate: 'merchant.member_deactivated',
  reactivate: 'merchant.member_reactivated',
} as const satisfies Record<MembershipAction, string>;

/** The members list's cursor scope: the business comes from the session, never from a cursor. */
const LIST_SCOPE = 'listMembers';

export const toMember = (row: MemberRow): Member => ({
  membershipId: row.membership_id,
  kind: row.kind,
  status: row.status,
  email: row.email,
  displayName: row.display_name ?? null,
  roleId: row.role_id,
  branchId: row.branch_id,
  createdAt: row.created_at.toISOString(),
  deactivatedAt: row.deactivated_at?.toISOString() ?? null,
});

function refusal(outcome: Exclude<MembershipChange['outcome'], 'ok'>, action: MembershipAction): AppError {
  switch (outcome) {
    case 'forbidden':
      return new AppError(403, 'FORBIDDEN', refusalMessage('merchant.members.manage'));
    case 'owner_protected':
      return new AppError(403, 'FORBIDDEN', 'The owner’s membership changes only by an ownership transfer');
    case 'not_found':
      return new AppError(404, 'NOT_FOUND', 'Member not found');
    case 'invalid_target':
      return new AppError(409, 'INVALID_ASSIGNMENT', 'Only staff members have a role and branch');
    case 'invalid_assignment':
      return new AppError(
        409,
        'INVALID_ASSIGNMENT',
        'The role or branch is not an active one of this business',
      );
    case 'invalid_transition':
      return new AppError(
        409,
        'INVALID_LIFECYCLE_TRANSITION',
        action === 'deactivate' ? 'The member is already deactivated' : 'The member is not deactivated',
      );
  }
}

export class MembershipService {
  constructor(private readonly deps: { db: Db; audit: Pick<AuditLog, 'recordBestEffort'> }) {}

  /** One page of the members, oldest first (P5.8, O9). */
  async list(tenant: TenantContext, query: PageQuery): Promise<MemberList> {
    const after = decodeCursor(query.cursor, LIST_SCOPE);
    const rows = await withTenant(this.deps.db, tenant, (tx) =>
      repo.members(tx, null, { limit: query.limit, after }),
    );
    return pageOf(rows, query.limit, LIST_SCOPE, toMember);
  }

  async get(tenant: TenantContext, membershipId: string): Promise<MemberRow> {
    const [row] = await withTenant(this.deps.db, tenant, (tx) => repo.members(tx, membershipId));
    if (!row) throw new AppError(404, 'NOT_FOUND', 'Member not found');
    return row;
  }

  /** Set or remove a member's display name. The name is in no audit summary. */
  async name(
    tenant: TenantContext,
    membershipId: string,
    displayName: string | null,
    ctx: RequestContext,
  ): Promise<MemberRow> {
    const result = await withTenant(this.deps.db, tenant, async (tx) => {
      const outcome = await repo.nameMember(tx, membershipId, displayName, ctx);
      if (outcome !== 'ok') return { outcome, member: null };
      const [member] = await repo.members(tx, membershipId);
      return { outcome, member: member! };
    });
    if (result.outcome === 'ok') return result.member!;

    await this.deps.audit.recordBestEffort({
      action: 'merchant.member_renamed',
      merchantId: tenant.merchantId,
      actorIdentityId: tenant.identityId,
      actorAudience: tenant.audience,
      actorMembershipId: tenant.membershipId,
      targetType: 'membership',
      targetId: membershipId,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      requestId: ctx.requestId,
      outcome: result.outcome === 'not_found' ? 'failure' : 'denied',
      summary: { reason: result.outcome },
    });
    throw refusal(result.outcome, 'assign');
  }

  async change(
    tenant: TenantContext,
    membershipId: string,
    action: MembershipAction,
    assignment: AssignMemberRequest | null,
    ctx: RequestContext,
  ): Promise<MemberRow> {
    const event = {
      action: AUDIT_ACTION[action],
      merchantId: tenant.merchantId,
      actorIdentityId: tenant.identityId,
      actorAudience: tenant.audience,
      actorMembershipId: tenant.membershipId,
      targetType: 'membership',
      targetId: membershipId,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      requestId: ctx.requestId,
    };
    const result = await withTenant(this.deps.db, tenant, async (tx) => {
      // On success the function wrote the change's audit row itself, in this transaction (pattern A, §8.1).
      const change = await repo.changeMembership(tx, membershipId, action, assignment, ctx);
      if (change.outcome !== 'ok') return { change, member: null };
      const [member] = await repo.members(tx, membershipId);
      return { change, member: member! };
    });

    if (result.change.outcome !== 'ok') {
      const outcome = result.change.outcome;
      await this.deps.audit.recordBestEffort({
        ...event,
        outcome: outcome === 'forbidden' || outcome === 'owner_protected' ? 'denied' : 'failure',
        summary: { reason: outcome },
      });
      throw refusal(outcome, action);
    }
    return result.member!;
  }
}
