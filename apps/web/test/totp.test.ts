import { describe, expect, it } from 'vitest';
import { totpCode } from '../demo/totp.mjs';

// The published test vectors of RFC 6238 (SHA-1), cut to six digits. The key is the RFC's own public one.
const RFC_KEY = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // gitleaks:allow (the published RFC 6238 test key)

describe('the codes of the demonstration and the tests', () => {
  it.each([
    [59, '287082'],
    [1111111109, '081804'],
    [2000000000, '279037'],
  ])('match the standard at %i seconds', (seconds, code) => {
    expect(totpCode(RFC_KEY, 0, seconds * 1000)).toBe(code);
  });

  it('can be asked for one step ahead', () => {
    expect(totpCode(RFC_KEY, 1, 29_000)).toBe(totpCode(RFC_KEY, 0, 59_000));
  });
});
