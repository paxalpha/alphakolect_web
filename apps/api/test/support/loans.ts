import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { uniquePhone } from './customers.js';

// Loans for the tests that call every endpoint of the registry: a business's product, and an application waiting for a
// decision, submitted by another member (nobody decides their own), for a customer of its own.

export type LoanResources = {
  productId: string;
  /** Submitted by a member other than the owner, so the owner and granted staff may decide or cancel it. */
  applicationId: string;
  /** The customer of that application. */
  applicantId: string;
};

/** Switch a product on for a business, as an operator does: both are off until then. */
export async function switchOn(owner: pg.Client, merchantId: string, product: 'loans' | 'investments') {
  const { rows } = await owner.query(
    `SELECT outcome FROM tenancy.set_product_access($1, $2, true, 'test', 'test')`,
    [merchantId, product],
  );
  if (rows[0]?.outcome !== 'ok') throw new Error(`product switch: ${String(rows[0]?.outcome)}`);
}

export async function loanResources(
  owner: pg.Client,
  merchantId: string,
  branchId: string,
  ownerSessionId: string,
): Promise<LoanResources> {
  await switchOn(owner, merchantId, 'loans');
  const one = async (sql: string, params: unknown[]) => (await owner.query(sql, params)).rows[0];
  const productId = (
    await one(`SELECT id FROM loans.create_product($1, $2, 1000, 'weekly', 4, 0, 1000, 100000000)`, [
      ownerSessionId,
      `Matrix ${randomBytes(3).toString('hex')}`,
    ])
  ).id as string;
  const identityId = (
    await one(`INSERT INTO identity.identities (email, email_verified_at) VALUES ($1, now()) RETURNING id`, [
      `matrix-applicant-${randomBytes(6).toString('hex')}@example.test`,
    ])
  ).id as string;
  const submitter = (
    await one(
      `INSERT INTO tenancy.merchant_memberships (merchant_id, identity_id, kind) VALUES ($1, $2, 'agent') RETURNING id`,
      [merchantId, identityId],
    )
  ).id as string;
  const applicantId = (
    await one(`SELECT id FROM customers.create_customer($1, $2, 'Borrower', $3, NULL, NULL, NULL, NULL)`, [
      ownerSessionId,
      branchId,
      uniquePhone(),
    ])
  ).id as string;
  const applicationId = (
    await one(
      `INSERT INTO loans.applications
         (merchant_id, customer_id, product_id, product_name, interest_rate_bp, frequency, installments, charge_minor,
          principal_minor, interest_minor, total_minor, submitted_by_membership_id, idem_key)
       VALUES ($1, $2, $3, 'Matrix', 1000, 'weekly', 4, 0, 100000, 10000, 110000, $4, $5) RETURNING id`,
      [merchantId, applicantId, productId, submitter, `matrix-${randomBytes(8).toString('hex')}`],
    )
  ).id as string;
  await owner.query(
    `INSERT INTO loans.application_installments
       (merchant_id, application_id, number, principal_minor, interest_minor, amount_minor)
     SELECT $1, $2, s.number, s.principal_minor, s.interest_minor, s.amount_minor FROM loans.schedule(100000, 10000, 4) s`,
    [merchantId, applicationId],
  );
  return { productId, applicationId, applicantId };
}

/** Valid request bodies of the loan commands. */
export const loanBodies = {
  createLoanProduct: () => ({
    name: `Matrix ${randomBytes(3).toString('hex')}`,
    interestRateBp: 500,
    frequency: 'monthly',
    installments: 3,
    chargeMinor: '0',
    minPrincipalMinor: '1000',
    maxPrincipalMinor: '1000000',
  }),
  updateLoanProduct: () => ({ name: `Matrix ${randomBytes(3).toString('hex')}` }),
  submitLoanApplication: (w: { loans: LoanResources }) => ({
    productId: w.loans.productId,
    principalMinor: '100000',
  }),
  decideLoanApplication: () => ({ decision: 'approved', reason: 'Matrix' }),
  cancelLoanApplication: () => ({ reason: 'Matrix' }),
};

/** The business's loan rows, for the snapshots that prove a refused call changed nothing. */
export const LOANS_SNAPSHOT_SQL = `
  'loanProducts', (SELECT json_agg(p ORDER BY p.id) FROM loans.products p WHERE p.merchant_id = $1),
  'loanApplications', (SELECT json_agg(a ORDER BY a.id) FROM loans.applications a WHERE a.merchant_id = $1),
  'loanInstallments', (SELECT count(*) FROM loans.application_installments i WHERE i.merchant_id = $1)`;
