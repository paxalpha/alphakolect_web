import { CSRF_COOKIE, CSRF_HEADER } from './auth-names';
import { refusedWrite } from './refused-writes';

// The one place requests leave the browser (P13 plan §5.2, §5.3). Authentication is the API's cookies only:
// the tokens are HttpOnly, nothing is stored by this code, and no Authorization header is ever sent.

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const REFRESH_PATH = '/v1/auth/refresh';
const LOGOUT_PATH = '/v1/auth/logout';
/** A 401 from these means "wrong credentials or challenge", not "the access token expired". */
const NO_REFRESH = new Set([
  '/v1/auth/login',
  '/v1/auth/login/memberships',
  '/v1/auth/login/select',
  '/v1/auth/mfa/verify',
  REFRESH_PATH,
]);

export type Transport = (request: Request) => Promise<Response>;
export type Lock = <T>(work: () => Promise<T>) => Promise<T>;

export function readCookie(cookies: string, name: string): string | undefined {
  for (const part of cookies.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

/** Across tabs: the refresh token rotates and a second use of the old one ends the whole session. */
const browserLock: Lock = (work) =>
  typeof navigator !== 'undefined' && navigator.locks
    ? (navigator.locks.request('alphakolect-refresh', work) as ReturnType<typeof work>)
    : work();

export function createSessionFetch(options: {
  transport: Transport;
  cookies: () => string;
  lock?: Lock;
}): Transport {
  const { transport, cookies, lock = browserLock } = options;
  /** Resolves to nothing when the session was renewed, otherwise to the answer that refused it. */
  let refreshing: Promise<Response | undefined> | undefined;

  const withCsrf = (request: Request): Request => {
    if (SAFE_METHODS.has(request.method)) return request;
    const token = readCookie(cookies(), CSRF_COOKIE);
    if (token) request.headers.set(CSRF_HEADER, token);
    return request;
  };

  const refresh = (origin: string, seen: string | undefined): Promise<Response | undefined> => {
    refreshing ??= lock(async () => {
      // Another tab renewed the session while this one waited: its cookies are already ours.
      const current = readCookie(cookies(), CSRF_COOKIE);
      if (seen !== undefined && current !== undefined && current !== seen) return undefined;
      const response = await transport(
        withCsrf(new Request(`${origin}${REFRESH_PATH}`, { method: 'POST', credentials: 'same-origin' })),
      );
      return response.ok ? undefined : response;
    }).finally(() => {
      refreshing = undefined;
    });
    return refreshing;
  };

  const send: Transport = async (request) => {
    const url = new URL(request.url);
    const seen = readCookie(cookies(), CSRF_COOKIE);
    const again = request.clone();
    const response = await transport(withCsrf(request));
    if (response.status !== 401 || NO_REFRESH.has(url.pathname)) return response;
    const refused = await refresh(url.origin, seen);
    // 401 and 403 mean there is no session to renew, so the first answer stands. Anything else (a limit, a
    // server fault) says nothing about the session: the caller must not conclude that it has ended.
    if (refused) return refused.status === 401 || refused.status === 403 ? response : refused.clone();
    // Only what the server cannot apply twice is repeated. Anything else is shown to the person to submit again.
    const repeatable =
      SAFE_METHODS.has(again.method) || url.pathname === LOGOUT_PATH || again.headers.has('Idempotency-Key');
    return repeatable ? transport(withCsrf(again)) : response;
  };

  /** Writes that ended without saying whether they were made. */
  const unanswered = new Set<string>();

  return async (request) => {
    if (SAFE_METHODS.has(request.method)) return send(request);
    const write = `${request.method} ${new URL(request.url).pathname}`;
    try {
      const response = await send(request);
      // 409 may be the same request still being worked on.
      if (response.status === 409 || response.status >= 500) unanswered.add(write);
      else if (response.status === 403) refusedWrite({ unsure: unanswered.has(write) });
      return response;
    } catch (error) {
      unanswered.add(write);
      throw error;
    }
  };
}
