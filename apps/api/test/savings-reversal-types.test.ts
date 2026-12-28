import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createTestApp } from './support/app.js';
import { reversalResources, savingsResources } from './support/savings.js';
import { tenancyFixtures } from './support/tenancy.js';

// A collection's request to undo is unknown to the movement routes, and the reverse, for someone who holds both
// permissions: the answer of a request that does not exist, and nothing changed.

const { app, auth } = await createTestApp();
const { owner, business, member, call } = tenancyFixtures(app, auth);

async function setUp() {
  const b = await business('Reversal Types');
  const roleId = (
    await owner.query(`INSERT INTO tenancy.roles (merchant_id, name) VALUES ($1, 'Both') RETURNING id`, [
      b.merchantId,
    ])
  ).rows[0].id as string;
  for (const permission of ['merchant.remittances.approve', 'merchant.withdrawals.create'])
    await owner.query(
      `INSERT INTO tenancy.role_permissions (merchant_id, role_id, permission) VALUES ($1, $2, $3)`,
      [b.merchantId, roleId, permission],
    );
  const staff = await member({ merchantId: b.merchantId, roleId }, 'staff');
  const savings = await savingsResources(owner, b.merchantId, b.branchId, b.owner.sessionId);
  const reversals = await reversalResources(owner, b.owner.sessionId, b.branchId, savings);
  return { b, staff, reversals };
}

const answer = (
  token: string,
  of: 'collection' | 'movement',
  id: string,
  what: 'confirmation' | 'withdrawal',
) => {
  const req = call(token, 'post', `/v1/merchant/savings/${of}-reversal-requests/${id}/${what}`);
  return what === 'confirmation'
    ? req.set('Idempotency-Key', `types-${randomBytes(8).toString('hex')}`)
    : req;
};

describe('confirming and withdrawing an undoing answer only for their own type of record', () => {
  it('each mismatched pair is not found and changes nothing; the matching routes still work', async () => {
    const { b, staff, reversals } = await setUp();
    const state = async () =>
      (
        await owner.query(
          `SELECT (SELECT count(*) FROM ledger.journal_entries WHERE merchant_id = $1)::int AS entries,
                  (SELECT string_agg(status, ',' ORDER BY id) FROM tenancy.confirmation_requests
                    WHERE merchant_id = $1) AS requests`,
          [b.merchantId],
        )
      ).rows[0];
    const before = await state();
    const mismatched = [
      ['movement', reversals.collectionReversalId],
      ['collection', reversals.movementReversalId],
    ] as const;
    for (const [of, id] of mismatched)
      for (const what of ['confirmation', 'withdrawal'] as const)
        for (const who of [staff, b.owner]) {
          // The owner asked, so only the staff member could confirm: either way the request is unknown here.
          const res = await answer(who.token, of, id, what);
          expect([res.status, res.body.error?.code], `${of} ${what}`).toEqual([404, 'NOT_FOUND']);
        }
    expect(await state()).toEqual(before);

    const confirmed = await answer(staff.token, 'collection', reversals.collectionReversalId, 'confirmation');
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
    const withdrawn = await answer(b.owner.token, 'movement', reversals.movementReversalId, 'withdrawal');
    expect(withdrawn.status, JSON.stringify(withdrawn.body)).toBe(200);
  });
});
