import { describe, expect, it } from 'vitest';
import { myLastDay, teamLastDay } from '../src/subscription/last-day';

// The last day to pay is the server's, and the same on both screens (review 77.1).

describe('the last day to pay an invoice', () => {
  const owed = { status: 'issued' as const, lastPayOn: '2026-12-31' };
  const notYet = { status: 'issued' as const, lastPayOn: null };

  it('is the date the server gives, to the business and to the team', () => {
    expect(myLastDay(owed)).toBe('2026-12-31');
    expect(teamLastDay({ ...owed, ownerNotice: 'shown' })).toBe('2026-12-31');
  });

  it('is not set until the notice arrives, and the team sees why', () => {
    expect(myLastDay(notYet)).toBe('Not set yet');
    expect(teamLastDay({ ...notYet, ownerNotice: 'waiting' })).toBe('Not set: not yet shown to the owner');
    expect(teamLastDay({ ...notYet, ownerNotice: 'nobody' })).toBe(
      'Needs attention: nobody to tell, so not restricted',
    );
    expect(teamLastDay({ ...notYet, ownerNotice: 'failed' })).toBe(
      'Needs attention: the notice failed, so not restricted',
    );
  });

  it('is nothing for an invoice no longer owed', () => {
    expect(myLastDay({ status: 'paid', lastPayOn: null })).toBe('—');
    expect(teamLastDay({ status: 'void', lastPayOn: null, ownerNotice: null })).toBe('—');
  });
});
