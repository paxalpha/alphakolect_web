import { describe, expect, it } from 'vitest';
import { RULES } from '../../src/modules/notifications/rules.js';

// What a notice may say (P12): fixed words, nothing taken from the event, so no message, name or amount can reach one.

describe('the notice rules', () => {
  it('say the same words whatever the event carries', () => {
    const planted = { ticketId: 'PLANTED-ID', message: 'PLANTED-TEXT', name: 'PLANTED-NAME', amount: 123456 };
    for (const [event, rules] of Object.entries(RULES)) {
      for (const rule of rules) {
        expect(rule.title(planted), event).toBe(rule.title({}));
        expect(rule.body(planted), event).toBe(rule.body({}));
        expect(`${rule.title(planted)} ${rule.body(planted)}`, event).not.toMatch(/PLANTED|123456/);
      }
    }
  });

  it('narrow no platform notice by branch', () => {
    for (const event of ['support.ticket.opened.v1', 'support.request.replied.v1']) {
      for (const rule of RULES[event]!) {
        expect([rule.branchId, rule.allBranchesOnly], event).toEqual([undefined, undefined]);
      }
    }
  });

  it('send a business’s events to the business and the platform’s to the team', () => {
    const scopes = Object.fromEntries(
      Object.entries(RULES).map(([event, rules]) => [event, rules.map((r) => r.permission.split('.')[0])]),
    );
    expect(scopes).toEqual({
      // the payment account: every billing permission, one rule each
      'billing.account.proposed.v1': Array(7).fill('platform'),
      'billing.account.confirmed.v1': Array(7).fill('platform'),
      'billing.account.hidden.v1': Array(7).fill('platform'),
      'support.ticket.opened.v1': ['platform'],
      'support.request.replied.v1': ['platform'],
      'support.message.added.v1': ['merchant'],
      'support.ticket.status_changed.v1': ['merchant'],
      'billing.invoice.issued.v1': ['merchant'],
      'billing.invoice.due_soon.v1': ['merchant'],
      'billing.invoice.cancelled.v1': ['merchant'],
      'billing.subscription.restricted.v1': ['merchant'],
      'billing.subscription.restored.v1': ['merchant'],
      'billing.payment.submitted.v1': ['platform'],
      'billing.payment.confirmed.v1': ['merchant'],
      'billing.payment.rejected.v1': ['merchant'],
      'billing.charge.coming.v1': ['merchant'],
      'billing.price.changed.v1': ['merchant'],
    });
  });
});
