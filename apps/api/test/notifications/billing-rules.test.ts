import { describe, expect, it } from 'vitest';
import { RULES } from '../../src/modules/notifications/rules.js';

// What the owner is told about the subscription (P10 slice 4). The words are fixed: no amount, name or date, since a
// notice stays visible after the person loses the permission it was sent under.

describe('the billing notices', () => {
  const events = [
    'billing.invoice.issued.v1',
    'billing.invoice.due_soon.v1',
    'billing.invoice.cancelled.v1',
    'billing.subscription.restricted.v1',
    'billing.subscription.restored.v1',
  ];

  it('each goes to the business’s owner alone, with words that carry no detail', () => {
    for (const event of events) {
      const rules = RULES[event]!;
      expect(rules.map((r) => r.permission)).toEqual(['merchant.members.manage']);
      const [rule] = rules;
      const words = `${rule!.title({ amountMinor: '500000' })} ${rule!.body({ amountMinor: '500000' })}`;
      expect(words).not.toMatch(/\d|NGN|₦/);
    }
  });
});
