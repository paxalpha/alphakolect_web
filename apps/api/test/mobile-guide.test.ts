import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ACCESS_TOKEN_TTL_SECONDS } from '../src/modules/identity/access-tokens.js';
import { LIMITS } from '../src/modules/identity/rate-limits.js';

// The numbers docs/api/MOBILE_GUIDE.md gives the phone apps are the server's own. Its requests and answers are
// checked against the contract in packages/contracts.

const guide = readFileSync(new URL('../../../docs/api/MOBILE_GUIDE.md', import.meta.url), 'utf8');
const day = 86_400;
// The lifetimes are private to the session service: read them from its source.
const sessions = readFileSync(new URL('../src/modules/identity/sessions.ts', import.meta.url), 'utf8');
const lifetime = (audience: string) => {
  const found = new RegExp(`${audience}: \\{ idleSeconds: (\\d+), absoluteSeconds: (\\d+) \\}`).exec(
    sessions,
  );
  return { idle: Number(found?.[1]), absolute: Number(found?.[2]) };
};

describe('the mobile guide', () => {
  it('gives the session lifetimes of both apps', () => {
    const agent = lifetime('agent');
    expect(lifetime('customer')).toEqual(agent);
    expect(guide).toContain(`| Access token | ${ACCESS_TOKEN_TTL_SECONDS / 60} minutes |`);
    expect(guide).toContain(`| Refresh token, unused | ${agent.idle / day} days |`);
    expect(guide).toContain(`| ${agent.absolute / day} days, then sign in again |`);
  });

  it('gives the limits of the calls the apps make', () => {
    // A refresh is limited by address only (the route passes no identifier).
    const names = [
      'login',
      'membership_selection',
      'refresh',
      'password_forgot',
      'password_change',
      'customer_app_accept',
    ] as const;
    const rows = names.map((name) => {
      const { windowSeconds, perIp, perIdentifier } = LIMITS[name];
      const other = name === 'refresh' ? '–' : String(perIdentifier);
      return `| \`${name}\` | ${windowSeconds / 60} min | ${perIp} | ${other} |`;
    });
    expect(guide.split(/\r?\n/).filter((line) => /^\| `[a-z_]+` \| \d+ min \|/.test(line))).toEqual(rows);
  });
});
