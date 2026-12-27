import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { uniquePhone } from './customers.js';
import { switchOn } from './loans.js';

// Investments for the tests that call every endpoint of the registry: a business's product, and an application waiting for a
// decision, submitted by another member (nobody decides their own), for a customer of its own.

export type InvestmentResources = {
  productId: string;
  /** Submitted by a member other than the owner, so the owner and granted staff may decide or cancel it. */
  applicationId: string;
  /** The customer of that application. */
  applicantId: string;
};

export async function investmentResources(
  owner: pg.Client,
  merchantId: string,
  branchId: string,
  ownerSessionId: string,
): Promise<InvestmentResources> {
  await switchOn(owner, merchantId, 'investments');
  const one = async (sql: string, params: unknown[]) => (await owner.query(sql, params)).rows[0];
  const productId = (
    await one(`SELECT id FROM investments.create_product($1, $2, 1000, 90, 1000, 100000000)`, [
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
      `INSERT INTO investments.applications
         (merchant_id, customer_id, product_id, product_name, rate_bp, term_days, principal_minor, interest_minor,
          total_minor, submitted_by_membership_id, idem_key)
       VALUES ($1, $2, $3, 'Matrix', 1000, 90, 100000, 10000, 110000, $4, $5) RETURNING id`,
      [merchantId, applicantId, productId, submitter, `matrix-${randomBytes(8).toString('hex')}`],
    )
  ).id as string;
  return { productId, applicationId, applicantId };
}

/** Valid request bodies of the investment commands. */
export const investmentBodies = {
  createInvestmentProduct: () => ({
    name: `Matrix ${randomBytes(3).toString('hex')}`,
    rateBp: 500,
    termDays: 30,
    minPrincipalMinor: '1000',
    maxPrincipalMinor: '1000000',
  }),
  updateInvestmentProduct: () => ({ name: `Matrix ${randomBytes(3).toString('hex')}` }),
  submitInvestmentApplication: (w: { investments: InvestmentResources }) => ({
    productId: w.investments.productId,
    principalMinor: '100000',
  }),
  decideInvestmentApplication: () => ({ decision: 'approved', reason: 'Matrix' }),
  cancelInvestmentApplication: () => ({ reason: 'Matrix' }),
};

/** The business's investment rows, for the snapshots that prove a refused call changed nothing. */
export const INVESTMENTS_SNAPSHOT_SQL = `
  'investmentProducts', (SELECT json_agg(p ORDER BY p.id) FROM investments.products p WHERE p.merchant_id = $1),
  'investmentApplications', (SELECT json_agg(a ORDER BY a.id) FROM investments.applications a WHERE a.merchant_id = $1)`;
