import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectAs, expectSqlState, SQLSTATE } from './support/db.js';

// Permission descriptions (P5.6; O13). The catalog holds the wording the owner approved word for word on 2026-10-14
// (docs/business/P5_OWNER_REMAINING_QUESTIONS.md, A1): it is what business owners read when they choose what a role may
// do. A change to any line is a change to an owner decision, so this test pins every one.

let owner: pg.Client;
beforeAll(async () => {
  owner = await connectAs('migrator');
});
afterAll(() => owner.end());

const APPROVED: Record<string, string> = {
  'merchant.profile.read': "See the business's name and whether it is active.",
  'merchant.profile.update': "Change the business's name.",
  'merchant.branches.read': 'See the list of branches, including archived ones.',
  'merchant.branches.manage': 'Add branches, rename them, and archive or restore them.',
  'merchant.roles.read': 'See the roles and the permissions each role has.',
  'merchant.members.read':
    "See the business's members, with their email address, type (owner, staff or agent), role, branch and whether they are active.",
  'merchant.invitations.read':
    'See the invitations sent, with the invited email address and whether each is pending, accepted, cancelled or expired.',
  'merchant.roles.manage':
    "Create, rename, archive and restore roles, and choose each role's permissions. Owner only.",
  'merchant.members.manage':
    "Change a member's role or branch, and deactivate or reactivate members. Owner only.",
  'merchant.invitations.manage': 'Invite new staff and agents, and cancel invitations. Owner only.',
  'merchant.audit.read':
    'See everything that happened in the business, including refused attempts. Owner only.',
  // P6: the books' permissions — approved by the owner as written on 2026-10-23
  // (docs/business/P6_OWNER_LEDGER_PERMISSIONS.md, Q1; Q2: all three grantable to staff)
  'merchant.ledger.read':
    'See the accounts and their balances, account statements, journal entries and the financial reports.',
  'merchant.ledger.manage': "Add the business's own accounts to its chart of accounts.",
  'merchant.ledger.post': 'Post manual journal entries, and reverse them.',
  // P7: the customers' permissions — approved by the owner as written on 2026-10-25
  // (docs/business/P7_OWNER_CUSTOMER_PERMISSIONS.md)
  'merchant.customers.read':
    "See the business's customers, with their phone number, email, address and agent.",
  'merchant.customers.manage':
    'Add customers, change their details or branch, deactivate or reactivate them, and send them the link to the mobile app.',
  'merchant.customers.assign':
    'Give a customer to an agent, move them to another agent, or take them off their agent.',
  'merchant.customers.anonymise':
    "Remove a customer's personal details at their request, once they have nothing left with the business. Owner only.",
  'merchant.periods.close': 'Close a month, so that nothing more is dated into it. Owner only.',
  'merchant.periods.reopen.confirm': 'Confirm the reopening of a closed month that the owner has asked for.',
  'merchant.savings.opening':
    'Record the savings a customer already had before the business used AlphaKolect, and reverse a mistake. Owner only.',
  // P8: the savings permissions — approved by the owner as written on 2026-10-25 (docs/business/P8_OWNER_SAVINGS.md
  // Q11)
  'merchant.savings.read': 'See packages, enrolments, collections, remittances and withdrawals.',
  'merchant.packages.manage': 'Create and change packages, and enrol customers in them.',
  'merchant.remittances.approve':
    "Check an agent's cash and approve or leave out the collections it covers, or cancel a collection recorded by mistake.",
  'merchant.withdrawals.create':
    "Record a customer's withdrawal and pay it out, and move savings into target savings.",
  // P11: the loan permissions, wording decided under the standing rule (the accounting contract in this change)
  'merchant.loans.read': 'See loan products, loan applications and their repayment schedules.',
  'merchant.loans.manage': 'Add, change and archive loan products.',
  'merchant.loans.apply': 'Record or cancel a loan application for a customer.',
  'merchant.loans.approve': 'Approve or reject loan applications that someone else recorded.',
  'merchant.loans.disburse':
    'Open an approved loan, record its money as handed over, or cancel it before that.',
  'merchant.loans.reverse': "Ask for, or confirm, the reversal of a loan's money records.",
  'merchant.loans.repay': "Record a loan repayment, in cash or from the customer's savings.",
  'merchant.loans.default': 'Mark a loan as defaulted, and correct a default someone else marked by mistake.',
  'merchant.loans.write_off':
    'Ask for a loan to be written off, and confirm a write-off someone else asked for.',
  'merchant.investments.read': 'See investment products and investment applications.',
  'merchant.investments.manage': 'Add, change and archive investment products.',
  'merchant.investments.apply': 'Record or cancel an investment application for a customer.',
  'merchant.investments.approve': 'Approve or reject investment applications that someone else recorded.',
  // P9: the Live wallet's permissions — approved by the owner as written on 2026-10-26
  // (docs/business/P9_OWNER_PAYMENTS.md Q8)
  'merchant.wallet.read':
    "See the business's Live wallet: its account number, balance and the money received.",
  'merchant.wallet.classify': 'Record what money received in the Live wallet was for.',
  'merchant.support.read': "Read the business's support tickets to AlphaKolect.",
  'merchant.support.create': 'Open support tickets to AlphaKolect and reply to them.',
  // P10: the owner approved this wording on 2026-11-11 (docs/business/P10_OWNER_BILLING.md on the P10 branch)
  // P10 slice 2: proposed wording, not yet approved by the owner
  'merchant.subscription.pay': 'Report a payment made to AlphaKolect for an invoice',
  'merchant.subscription.read':
    'See the subscription: price, trial, billing date, invoices and the amount owed',
};

describe('the merchant permission descriptions (O13)', () => {
  it('are exactly the wording the owner approved, for every merchant permission', async () => {
    const { rows } = await owner.query(
      `SELECT identifier, description FROM identity.permission_catalog WHERE scope = 'merchant' ORDER BY identifier`,
    );
    expect(Object.fromEntries(rows.map((r) => [r.identifier, r.description]))).toEqual(APPROVED);
  });

  it('every owner-only permission says so, and no grantable one does', async () => {
    const { rows } = await owner.query(
      `SELECT identifier, grantable, description FROM identity.permission_catalog WHERE scope = 'merchant'`,
    );
    for (const r of rows) expect(r.description.endsWith('Owner only.'), r.identifier).toBe(!r.grantable);
  });

  it('a merchant permission cannot be added without one, and the platform ones are the approved few', async () => {
    await owner.query('BEGIN');
    try {
      await expectSqlState(
        owner.query(
          `INSERT INTO identity.permission_catalog (identifier, scope, grantable) VALUES ('merchant.test.undescribed', 'merchant', true)`,
        ),
        SQLSTATE.checkViolation,
      );
    } finally {
      await owner.query('ROLLBACK');
    }
    // Platform wording covers the staff editor's selectable grants and P9's existing permission descriptions.
    const { rows } = await owner.query(
      `SELECT identifier, description FROM identity.permission_catalog
        WHERE scope = 'platform' AND description IS NOT NULL ORDER BY identifier`,
    );
    expect(rows).toEqual([
      {
        identifier: 'platform.audit.read',
        description: 'Read platform audit history, including recorded access refusals.',
      },
      {
        identifier: 'platform.billing.custom_price',
        description: 'Set the price of a business with 21 or more agents',
      },
      {
        identifier: 'platform.billing.manage',
        description: "Start a business's subscription and issue the invoices that are due",
      },
      { identifier: 'platform.billing.prices', description: 'Set new prices and the date they start' },
      {
        identifier: 'platform.billing.read',
        description:
          "See every business's billing: state, invoices, amount owed, and what billing would charge",
      },
      {
        identifier: 'platform.billing.record',
        description: 'Record a payment a business made outside the app',
      },
      {
        identifier: 'platform.billing.verify',
        description: 'Confirm or reject a payment somebody else reported or recorded',
      },
      {
        identifier: 'platform.jobs.read',
        description: 'See background work that failed: dead events and scheduled tasks.',
      },
      {
        identifier: 'platform.jobs.requeue',
        description: 'Put a dead event back in the queue, with a reason.',
      },
      {
        identifier: 'platform.merchants.read',
        description: 'View the businesses on AlphaKolect and their members.',
      },
      {
        identifier: 'platform.payments.read',
        description: 'See the Live wallets, payments and reconciliation results of every business.',
      },
      {
        identifier: 'platform.payments.resolve',
        description: 'Resolve money we have no record of, and differences found by reconciliation.',
      },
      {
        identifier: 'platform.support.manage',
        description: 'Reply to support tickets and change their state.',
      },
      {
        identifier: 'platform.support.read',
        description: "Read every business's support tickets.",
      },
      {
        identifier: 'platform.wallet.create',
        description: "Create AlphaKolect's Platform Live wallet, once. Super admin only.",
      },
    ]);
  });
});
