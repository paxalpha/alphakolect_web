import { timingSafeEqual } from 'node:crypto';
import {
  AUTH_COOKIES,
  CSRF_HEADER,
  PERMISSIONS,
  type EndpointContract,
  type Permission,
} from '@alphakolect/contracts';
import type { Request, RequestHandler } from 'express';
import type { Logger } from 'pino';
import type { AccessTokens, SessionAudience } from '../../modules/identity/access-tokens.js';
import type { IdentityRepository } from '../../modules/identity/repository.js';
import { authorizationResolutionFailure } from '../authorization.js';
import { AppError } from '../errors.js';

// Authentication for secured endpoints (TARGET_ARCHITECTURE §3.2, ADR-14 D6, D7). Mounted automatically by the
// router for every endpoint whose contract declares `security`, so a secured endpoint cannot be reached
// without it.

export type AuthContext = Readonly<{
  identityId: string;
  sessionId: string;
  audience: SessionAudience;
  membershipId: string;
  /** Tenant of a merchant, agent or customer session (the source of TenantContext); null for platform. */
  merchantId: string | null;
  scope: 'full' | 'mfa_enrollment';
  /**
   * owner | staff | agent for a merchant membership; customer for a customer session (P7); the platform role for a
   * platform session. Current (T5).
   */
  kind: string;
  /** A staff member's role and branch restriction (null branch = all branches); null for everyone else. */
  roleId: string | null;
  branchId: string | null;
  /** The restricting branch's state (active | archived); null when there is no restriction. Decides branch scope. */
  branchStatus: string | null;
  /**
   * Effective permissions (P5.2, ADR-16): resolved by the database on this request (identity.session_authority),
   * never cached, never from claims. The early policy check uses them; the database still decides every write.
   */
  permissions: readonly Permission[];
  /** The business is restricted for an overdue invoice (BR-10.4). The permissions above already reflect it. */
  restricted: boolean;
  transport: 'cookie' | 'bearer';
}>;

// Express's request type merges the global Express.Request interface.
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

export type AuthDeps = {
  accessTokens: AccessTokens;
  identity: IdentityRepository;
  /** Origins allowed to make cookie-authenticated state changes (CSRF defence). Empty = none. */
  webOrigins: ReadonlySet<string>;
};

/** The middleware also reports a failure to resolve authority (§9.4 authorization_resolution_failure). */
export type AuthenticateDeps = AuthDeps & { logger: Pick<Logger, 'error'> };

const KNOWN_PERMISSIONS: ReadonlySet<string> = new Set(PERMISSIONS);

/**
 * The resolver's identifiers, checked at the boundary (P5.2 gate review). The catalog and the contracts list the same
 * identifiers — compared on every test run — so normally nothing is dropped. An identifier this version does not know
 * can only appear between a catalog migration and the release that ships its code; no code of this version can check
 * it, so it is dropped: the result can only hold fewer permissions, never more. Throwing instead would turn every
 * owner's request into a 500 in that window, since owners hold every merchant permission.
 */
export function knownPermissions(resolved: readonly string[]): readonly Permission[] {
  return Object.freeze(resolved.filter((p): p is Permission => KNOWN_PERMISSIONS.has(p)));
}

/** D7: which transport each audience may use. */
const COOKIE_AUDIENCES: ReadonlySet<SessionAudience> = new Set(['platform', 'merchant']);
const BEARER_AUDIENCES: ReadonlySet<SessionAudience> = new Set(['agent', 'customer']);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function parseCookies(header: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const part of (header ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    if (!cookies.has(name)) cookies.set(name, part.slice(eq + 1).trim());
  }
  return cookies;
}

const unauthenticated = () => new AppError(401, 'UNAUTHENTICATED', 'Authentication required');

function sameSecret(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * D7 CSRF defence for a cookie-carrying state change: an allowed Origin, and the CSRF header equal to the CSRF
 * cookie (double-submit). Used here and by the refresh endpoint, which is cookie-driven but not authenticated
 * by an access token.
 */
export function assertCsrf(
  req: Request,
  cookies: ReadonlyMap<string, string>,
  webOrigins: ReadonlySet<string>,
): void {
  const origin = req.headers.origin;
  if (
    !origin ||
    !webOrigins.has(origin) ||
    !sameSecret(req.get(CSRF_HEADER), cookies.get(AUTH_COOKIES.csrf))
  ) {
    throw new AppError(403, 'CSRF_FAILED', 'Request could not be verified');
  }
}

function presentedCredential(req: Request, endpoint: EndpointContract) {
  const allowed = new Set(endpoint.security ?? []);
  const authorization = req.headers.authorization;
  const bearer = authorization?.startsWith('Bearer ')
    ? authorization.slice('Bearer '.length).trim()
    : undefined;
  const cookies = parseCookies(req.headers.cookie);
  const cookie = cookies.get(AUTH_COOKIES.access);

  if (bearer && cookie) return null; // ambiguous: refuse rather than guess
  if (bearer && allowed.has('bearer')) return { token: bearer, transport: 'bearer' as const, cookies };
  if (cookie && allowed.has('cookieSession')) return { token: cookie, transport: 'cookie' as const, cookies };
  return null; // includes tokens sent in the query string or body: never read, never accepted
}

export function authenticate(endpoint: EndpointContract, deps: AuthenticateDeps): RequestHandler {
  return async function authenticateRequest(req, _res, next) {
    try {
      const credential = presentedCredential(req, endpoint);
      if (!credential) throw unauthenticated();

      const claims = await deps.accessTokens.verify(credential.token);
      if (!claims) throw unauthenticated();

      const transportAllowed =
        credential.transport === 'cookie'
          ? COOKIE_AUDIENCES.has(claims.aud)
          : BEARER_AUDIENCES.has(claims.aud);
      if (!transportAllowed) throw unauthenticated();

      if (endpoint.audience !== 'authenticated' && endpoint.audience !== claims.aud) {
        throw new AppError(403, 'WRONG_AUDIENCE', 'This endpoint is not available to this session');
      }

      // Claims are hints: the session, identity and membership are re-validated on every request (§3.2), and the
      // effective permissions resolved with them in the same round trip (P5.2, ADR-16 §3.5). A failure here is a
      // failure to resolve authority: 500 through the error handler, with its signal (P5.4, §9.4) — never a 401/403.
      let session: Awaited<ReturnType<IdentityRepository['sessionAuthority']>>;
      try {
        session = await deps.identity.sessionAuthority(claims.sid);
      } catch (err) {
        authorizationResolutionFailure(deps.logger, req.id);
        throw err;
      }
      if (
        !session ||
        session.identity_id !== claims.sub ||
        session.audience !== claims.aud ||
        session.membership_id !== claims.mid
      ) {
        throw unauthenticated();
      }

      if (session.scope === 'mfa_enrollment' && endpoint.sessionScope !== 'mfa_enrollment') {
        throw new AppError(403, 'MFA_ENROLLMENT_REQUIRED', 'Set up two-factor authentication to continue');
      }

      // BR-10.4: a restricted business's agents do nothing for it. They hold no permissions, so they are refused
      // here; the database refuses their two commands as well.
      if (session.restricted && claims.aud === 'agent' && endpoint.audience === 'agent') {
        throw new AppError(
          403,
          'MERCHANT_SUSPENDED',
          'This business cannot be used at the moment. Please contact the company.',
        );
      }

      if (credential.transport === 'cookie' && !SAFE_METHODS.has(req.method)) {
        assertCsrf(req, credential.cookies, deps.webOrigins);
      }

      req.auth = Object.freeze({
        identityId: session.identity_id,
        sessionId: claims.sid,
        audience: session.audience,
        membershipId: session.membership_id,
        merchantId: session.merchant_id,
        scope: session.scope,
        kind: session.kind,
        roleId: session.role_id,
        branchId: session.branch_id,
        branchStatus: session.branch_status,
        permissions: knownPermissions(session.permissions),
        restricted: session.restricted,
        transport: credential.transport,
      });
      next();
    } catch (err) {
      next(err);
    }
  };
}
