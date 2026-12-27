import { AUTH_COOKIES, CSRF_HEADER, endpoints, type EndpointContract } from '@alphakolect/contracts';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createTestApp, TEST_WEB_ORIGIN } from '../support/app.js';
import { investmentBodies } from '../support/investments.js';
import { requiredHeaders } from '../support/ledger.js';
import { loanBodies, switchOn } from '../support/loans.js';
import { requiredQuery } from '../support/required-query.js';
import { tenancyFixtures } from '../support/tenancy.js';

// The product switches, called directly. The list comes from the contract: every operation whose permission is of
// loans or investments, so the next endpoint somebody adds is called here too. Hiding a screen protects nothing; this
// is what does.

const { app, auth } = await createTestApp();
const { owner, business, call } = tenancyFixtures(app, auth);

type Business = Awaited<ReturnType<typeof business>>;
const PRODUCTS = ['loans', 'investments'] as const;
/** What a business switched on and off again keeps, to see through what it already has. */
const SERVICING = ['read', 'repay', 'reverse', 'default', 'write_off', 'withdraw'];

const gated = (Object.entries(endpoints) as [keyof typeof endpoints, EndpointContract][]).flatMap(
  ([id, e]) => {
    const permission = e.authorization.class === 'permission' ? e.authorization.permission : '';
    const [audience, product, action] = permission.split('.');
    return audience === 'merchant' && PRODUCTS.some((p) => p === product) ? [{ id, e, action }] : [];
  },
);
const changes = gated.filter((g) => g.e.method !== 'get');

/** A valid body for each command: the API validates before it asks for the permission. */
const nowhere = () => '01900000-0000-7000-8000-00000000dead';
const BODIES: Partial<Record<keyof typeof endpoints, () => object>> = {
  ...loanBodies,
  submitLoanApplication: () => loanBodies.submitLoanApplication({ loans: { productId: nowhere() } as never }),
  requestLoanRepaymentReversal: () =>
    loanBodies.requestLoanRepaymentReversal({ loans: { repaymentId: nowhere() } as never }),
  ...investmentBodies,
  submitInvestmentApplication: () =>
    investmentBodies.submitInvestmentApplication({ investments: { productId: nowhere() } as never }),
};

async function direct(b: Business, { id, e }: (typeof gated)[number]) {
  const path = e.path.replace(/\{[A-Za-z]+\}/g, nowhere()) + requiredQuery(id);
  const client = request(app);
  const req = client[e.method](path)
    .set(requiredHeaders(id))
    .set('Cookie', `${AUTH_COOKIES.access}=${b.owner.token}; ${AUTH_COOKIES.csrf}=switch-csrf`)
    .set('Origin', TEST_WEB_ORIGIN)
    .set(CSRF_HEADER, 'switch-csrf');
  const body = BODIES[id]?.();
  return body ? req.send(body) : req.send();
}

/** Every row of the two products and of the ledger's journal that the business holds. */
async function holdings(b: Business) {
  const { rows: tables } = await owner.query<{ name: string }>(
    `SELECT format('%I.%I', table_schema, table_name) AS name FROM information_schema.tables
      WHERE table_type = 'BASE TABLE' AND (table_schema IN ('loans', 'investments') OR table_name = 'journal_entries')
      ORDER BY 1`,
  );
  const held: Record<string, unknown> = {};
  for (const { name } of tables) {
    const { rows } = await owner.query(`SELECT to_jsonb(t) AS row FROM ${name} t WHERE t.merchant_id = $1`, [
      b.merchantId,
    ]);
    held[name] = rows.map((r) => JSON.stringify(r.row)).sort();
  }
  return held;
}

async function answers(b: Business, list: typeof gated) {
  const out: Record<string, string> = {};
  for (const g of list) {
    const res = await direct(b, g);
    out[g.id] = `${res.status} ${(res.body as { error?: { code?: string } }).error?.code ?? ''}`.trim();
  }
  return out;
}

describe('the product switches, called directly', () => {
  it('finds both products’ operations (control)', () => {
    expect(changes.length).toBeGreaterThanOrEqual(10);
    expect(
      changes.filter((g) => g.e.request?.body && !BODIES[g.id]).map((g) => `${g.id}: no sample body`),
    ).toEqual([]);
  });

  it('refuse every operation of a business never switched on, and change nothing', async () => {
    const b = await business(`Off ${randomBytes(3).toString('hex')}`);
    const before = await holdings(b);
    expect(await answers(b, gated)).toEqual(Object.fromEntries(gated.map((g) => [g.id, '403 FORBIDDEN'])));
    expect(await holdings(b)).toEqual(before);
  });

  it('keep servicing after a switch off, and refuse everything new', async () => {
    const b = await business(`Off again ${randomBytes(3).toString('hex')}`);
    for (const product of PRODUCTS) {
      await switchOn(owner, b.merchantId, product);
      await owner.query(`SELECT tenancy.set_product_access($1, $2, false, 'test', 'test')`, [
        b.merchantId,
        product,
      ]);
    }
    const kept = gated.filter((g) => SERVICING.includes(g.action!));
    const fresh = gated.filter((g) => !SERVICING.includes(g.action!));
    expect(fresh.length).toBeGreaterThan(0);
    const before = await holdings(b);
    expect(await answers(b, fresh)).toEqual(Object.fromEntries(fresh.map((g) => [g.id, '403 FORBIDDEN'])));
    // Servicing gets past the permission: whatever it then answers about a thing that is not there, it is not 403.
    const allowed = await answers(b, kept);
    expect(Object.entries(allowed).filter(([, a]) => a.startsWith('403') || a.startsWith('5'))).toEqual([]);
    expect(await holdings(b)).toEqual(before);
    expect((await call(b.owner.token, 'get', '/v1/merchant/loan-products')).status).toBe(200);
  });
});
