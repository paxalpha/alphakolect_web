// The two names the browser needs from the contract. Importing them from '@alphakolect/contracts' would pull the
// whole endpoint registry (including operations the web must never call) into the browser bundle, so they are
// repeated here and test/auth-names.test.ts fails if they ever differ from the contract.

export const CSRF_COOKIE = '__Secure-ak_csrf';
export const CSRF_HEADER = 'X-CSRF-Token';
