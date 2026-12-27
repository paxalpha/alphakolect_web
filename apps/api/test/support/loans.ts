import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { uniquePhone } from './customers.js';

// Loans for the tests that call every endpoint of the registry: a business's product; an application waiting for a
// decision, submitted by another member (nobody decides their own), for a customer of its own; a loan of an approved
// one waiting for its money; and a reversal request about that loan.

export type LoanResources = {
  productId: string;
  /** Submitted by a member other than the owner, so the owner and granted staff may decide or cancel it. */
  applicationId: string;
  /** The customer of that application. */
  applicantId: string;
  /** Opened from an approved application, its money not handed over. */
  loanId: string;
  /**
   * A waiting request to reverse that loan's disbursement, asked by the submitter, who may no longer ask: confirming
   * it is answered as changed.
   */
  reversalId: string;
  /**
   * A waiting request to write off a loan of its own, asked by the submitter, who may no longer ask: confirming it is
   * answered as changed.
   */
  writeOffRequestId: string;
  /** A repayment recorded on the first loan. */
  repaymentId: string;
  /** Waiting requests to reverse a repayment and a write-off, each on a loan of its own. */
  repaymentReversalId: string;
  writeOffReversalId: string;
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
  const approvedId = (
    await one(
      `INSERT INTO loans.applications
         (merchant_id, customer_id, product_id, product_name, interest_rate_bp, frequency, installments, charge_minor,
          principal_minor, interest_minor, total_minor, submitted_by_membership_id, idem_key, status,
          decided_by_membership_id, decided_at, decision_reason)
       SELECT merchant_id, customer_id, product_id, product_name, interest_rate_bp, frequency, installments,
              charge_minor, principal_minor, interest_minor, total_minor, submitted_by_membership_id, idem_key || '-a',
              'approved', (SELECT merchant_membership_id FROM identity.sessions WHERE id = $2), now(), 'Matrix'
         FROM loans.applications WHERE id = $1 RETURNING id`,
      [applicationId, ownerSessionId],
    )
  ).id as string;
  const loanId = (
    await one(
      `INSERT INTO loans.loans
         (merchant_id, application_id, customer_id, reference, principal_minor, interest_minor, total_minor,
          charge_minor, frequency, installments, opened_by_membership_id)
       VALUES ($1, $2, $3, $4, 100000, 10000, 110000, 0, 'weekly', 4, $5) RETURNING id`,
      [merchantId, approvedId, applicantId, randomBytes(4).toString('hex').toUpperCase(), submitter],
    )
  ).id as string;
  const reversalId = (
    await one(
      `INSERT INTO tenancy.confirmation_requests
         (merchant_id, kind, subject_type, subject_id, reason, facts, requested_by_membership_id, expires_at)
       VALUES ($1, 'loans.disbursement_reversal', 'loan', $2, 'Matrix', '{"paidMinor": "0"}', $3,
               now() + interval '1 day') RETURNING id`,
      [merchantId, loanId, submitter],
    )
  ).id as string;
  // One request at most waits for a loan, so every further request has a loan of its own.
  const anotherLoan = async (suffix: string) => {
    const application = (
      await one(
        `INSERT INTO loans.applications
           (merchant_id, customer_id, product_id, product_name, interest_rate_bp, frequency, installments, charge_minor,
            principal_minor, interest_minor, total_minor, submitted_by_membership_id, idem_key, status,
            decided_by_membership_id, decided_at, decision_reason)
         SELECT merchant_id, customer_id, product_id, product_name, interest_rate_bp, frequency, installments,
                charge_minor, principal_minor, interest_minor, total_minor, submitted_by_membership_id,
                idem_key || $2, status, decided_by_membership_id, decided_at, decision_reason
           FROM loans.applications WHERE id = $1 RETURNING id`,
        [approvedId, suffix],
      )
    ).id as string;
    return (
      await one(
        `INSERT INTO loans.loans
           (merchant_id, application_id, customer_id, reference, principal_minor, interest_minor, total_minor,
            charge_minor, frequency, installments, opened_by_membership_id)
         VALUES ($1, $2, $3, $4, 100000, 10000, 110000, 0, 'weekly', 4, $5) RETURNING id`,
        [merchantId, application, applicantId, randomBytes(4).toString('hex').toUpperCase(), submitter],
      )
    ).id as string;
  };
  const request = async (kind: string, loan: string, facts: object) =>
    (
      await one(
        `INSERT INTO tenancy.confirmation_requests
           (merchant_id, kind, subject_type, subject_id, reason, facts, requested_by_membership_id, expires_at)
         VALUES ($1, $2, 'loan', $3, 'Matrix', $4, $5, now() + interval '1 day') RETURNING id`,
        [merchantId, kind, loan, JSON.stringify(facts), submitter],
      )
    ).id as string;
  const repayment = async (loan: string) =>
    (
      await one(
        `INSERT INTO loans.repayments
           (id, merchant_id, loan_id, customer_id, number, source, amount_minor, interest_minor,
            recorded_by_membership_id, recorded_on, entry_id)
         VALUES (util.uuid_v7(), $1, $2, $3, 1, 'cash', 1000, 0, $4, current_date, util.uuid_v7()) RETURNING id`,
        [merchantId, loan, applicantId, submitter],
      )
    ).id as string;
  const writeOffRequestId = await request('loans.write_off', await anotherLoan('-w'), { paidMinor: '0' });
  const repaymentId = await repayment(loanId);
  const repaidLoanId = await anotherLoan('-b');
  const repaymentReversalId = await request('loans.repayment_reversal', repaidLoanId, {
    repaymentId: await repayment(repaidLoanId),
  });
  const writeOffReversalId = await request('loans.write_off_reversal', await anotherLoan('-r'), {});
  return {
    productId,
    applicationId,
    applicantId,
    loanId,
    reversalId,
    writeOffRequestId,
    repaymentId,
    repaymentReversalId,
    writeOffReversalId,
  };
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
  cancelLoan: () => ({ reason: 'Matrix' }),
  requestLoanDisbursementReversal: () => ({ reason: 'Matrix' }),
  recordLoanRepayment: () => ({ amountMinor: '1', source: 'cash' }),
  requestLoanRepaymentReversal: (w: { loans: LoanResources }) => ({
    repaymentId: w.loans.repaymentId,
    reason: 'Matrix',
  }),
  recordLoanDefault: () => ({ reasonCode: 'other', reason: 'Matrix' }),
  correctLoanDefault: () => ({ reasonCode: 'other', reason: 'Matrix' }),
  requestLoanWriteOff: () => ({ reason: 'Matrix' }),
  requestLoanWriteOffReversal: () => ({ reason: 'Matrix' }),
};

/** The business's loan rows, for the snapshots that prove a refused call changed nothing. */
export const LOANS_SNAPSHOT_SQL = `
  'loanProducts', (SELECT json_agg(p ORDER BY p.id) FROM loans.products p WHERE p.merchant_id = $1),
  'loanApplications', (SELECT json_agg(a ORDER BY a.id) FROM loans.applications a WHERE a.merchant_id = $1),
  'loanInstallments', (SELECT count(*) FROM loans.application_installments i WHERE i.merchant_id = $1),
  'loans', (SELECT json_agg(l ORDER BY l.id) FROM loans.loans l WHERE l.merchant_id = $1),
  'loanSchedules', (SELECT count(*) FROM loans.installments i WHERE i.merchant_id = $1),
  'loanWriteOffs', (SELECT count(*) FROM loans.write_offs w WHERE w.merchant_id = $1),
  'loanReversals', (SELECT json_agg(r ORDER BY r.id) FROM tenancy.confirmation_requests r
                     WHERE r.merchant_id = $1 AND r.kind LIKE 'loans.%')`;
