import { AUTH_COOKIES, CSRF_HEADER as CONTRACT_HEADER } from '@alphakolect/contracts';
import { expect, it } from 'vitest';
import { CSRF_COOKIE, CSRF_HEADER } from '../src/api/auth-names';

it('uses the names the contract states', () => {
  expect(CSRF_COOKIE).toBe(AUTH_COOKIES.csrf);
  expect(CSRF_HEADER).toBe(CONTRACT_HEADER);
});
