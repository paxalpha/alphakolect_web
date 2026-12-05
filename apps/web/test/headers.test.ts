import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy, STATIC_HEADERS } from '../src/security/headers';

describe('security headers', () => {
  const policy = contentSecurityPolicy('abc', false);

  it('allows only nonced scripts, no eval and no framing in production', () => {
    expect(policy).toContain("script-src 'self' 'nonce-abc' 'strict-dynamic'");
    expect(policy).not.toContain('unsafe-eval');
    expect(policy).not.toContain('unsafe-inline');
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("connect-src 'self'");
  });

  it('keeps no copy of a page and sends no referrer', () => {
    expect(Object.fromEntries(STATIC_HEADERS)).toMatchObject({
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    });
  });
});
