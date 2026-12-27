import type { Loan } from '@alphakolect/contracts';
import type { Position } from '../../platform/pagination.js';
import type { RequestContext } from '../../platform/request-context.js';
import { scopeOf, type TenantTx } from '../../platform/tenant.js';
import type { ConfirmationResult } from '../confirmations/index.js';
import { loansRepository } from './repository.js';

// The loans.* money functions (migrations 20261226000400 and 20261226000500), one call each.

export type LoanFields = {
  id: string;
  application_id: string;
  customer_id: string;
  reference: string;
  principal_minor: string;
  interest_minor: string;
  total_minor: string;
  charge_minor: string;
  frequency: Loan['frequency'];
  installments: number;
  status: Loan['status'];
  paid_minor: string;
  opened_at: Date;
  disbursed_at: Date | null;
  disbursed_on: string | null;
  closed_at: Date | null;
};
export type LoanRow = LoanFields & { position_at: string };

export type LoanScheduleRow = {
  number: number;
  due_on: string;
  principal_minor: string;
  interest_minor: string;
  amount_minor: string;
  paid_minor: string;
};

export type LoanRepaymentRow = {
  id: string;
  number: number;
  source: 'cash' | 'savings' | 'target_savings';
  amount_minor: string;
  interest_minor: string;
  recorded_at: Date;
  recorded_on: string;
  reversed_at: Date | null;
};

export type LoanCommandOutcome =
  | 'ok'
  | 'forbidden'
  | 'not_claimed'
  | 'invalid'
  | 'not_found'
  | 'invalid_status'
  | 'customer_inactive'
  | 'already_open'
  | 'insufficient_cash'
  | 'insufficient_savings'
  | 'overpayment'
  | 'second_person_needed';
export type LoanCommandResult = {
  outcome: LoanCommandOutcome;
  loan_id?: string | null;
  repayment_id?: string | null;
};

export type WaitingReversal = {
  id: string;
  loan_id: string;
  reference: string;
  customer_id: string;
  reason: string;
  requested_by_membership_id: string;
  requested_at: Date;
  expires_at: Date;
  mine: boolean;
  may_confirm: boolean;
  would_be_alone: boolean;
  kind: string;
  repayment_id: string | null;
  amount_minor: string;
};

export type LoanDefaultRow = {
  marked_at: Date;
  marked_by_membership_id: string;
  reason: string;
  mine: boolean;
};

export type LoanWriteOffRow = {
  id: string;
  number: number;
  principal_minor: string;
  interest_minor: string;
  written_off_at: Date;
  written_off_on: string;
  reversed_at: Date | null;
};

export type WaitingWriteOff = {
  id: string;
  loan_id: string;
  reference: string;
  customer_id: string;
  reason: string;
  requested_by_membership_id: string;
  requested_at: Date;
  expires_at: Date;
  mine: boolean;
  may_confirm: boolean;
  would_be_alone: boolean;
  amount_minor: string;
};

type Claimed = { key: string; fingerprint: string };

// The date is read as text: a driver's Date would move it by the server's time zone.
const LOAN_FIELDS = `id, application_id, customer_id, reference, principal_minor, interest_minor, total_minor,
              charge_minor, frequency, installments, status, paid_minor, opened_at, disbursed_at,
              disbursed_on::text AS disbursed_on, closed_at`;
// The list's position is when a loan was opened.
const OPENED_POSITION = `to_char(opened_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS position_at`;
const audit = (ctx: RequestContext) => [ctx.ip, ctx.userAgent, ctx.requestId];

export const loanMoneyRepository = {
  async loans(
    tx: TenantTx,
    filter: { applicationId: string | null; customerId: string | null; status: string | null },
    page: { limit: number; after: Position | null },
  ): Promise<LoanRow[]> {
    const { sessionId } = scopeOf(tx);
    return tx.query<LoanRow>(
      `SELECT ${LOAN_FIELDS}, ${OPENED_POSITION}
         FROM loans.list_loans($1, NULL, $2, $3, $4, $5, $6::timestamptz, $7)`,
      [
        sessionId,
        filter.applicationId,
        filter.customerId,
        filter.status,
        page.limit,
        page.after?.at ?? null,
        page.after?.id ?? null,
      ],
    );
  },

  async loan(tx: TenantTx, loanId: string): Promise<LoanFields | undefined> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<LoanFields>(`SELECT ${LOAN_FIELDS} FROM loans.list_loans($1, $2)`, [
      sessionId,
      loanId,
    ]);
    return row;
  },

  async schedule(tx: TenantTx, loanId: string): Promise<LoanScheduleRow[]> {
    const { sessionId } = scopeOf(tx);
    return tx.query<LoanScheduleRow>(
      `SELECT number, due_on::text AS due_on, principal_minor, interest_minor, amount_minor, paid_minor
         FROM loans.loan_schedule($1, $2)`,
      [sessionId, loanId],
    );
  },

  async repayments(tx: TenantTx, loanId: string): Promise<LoanRepaymentRow[]> {
    const { sessionId } = scopeOf(tx);
    return tx.query<LoanRepaymentRow>(
      `SELECT id, number, source, amount_minor, interest_minor, recorded_at, recorded_on::text AS recorded_on,
              reversed_at
         FROM loans.list_repayments($1, $2)`,
      [sessionId, loanId],
    );
  },

  async repay(
    tx: TenantTx,
    claim: Claimed,
    loanId: string,
    body: { amountMinor: string; source: string },
    ctx: RequestContext,
  ): Promise<LoanCommandResult> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<LoanCommandResult>(
      `SELECT outcome, repayment_id FROM loans.repay($1, $2, $3, $4, $5::bigint, $6, $7, $8, $9)`,
      [sessionId, claim.key, claim.fingerprint, loanId, body.amountMinor, body.source, ...audit(ctx)],
    );
    return row!;
  },

  async requestRepaymentReversal(
    tx: TenantTx,
    claim: Claimed,
    loanId: string,
    body: { repaymentId: string; reason: string },
    ctx: RequestContext,
  ): Promise<ConfirmationResult> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<ConfirmationResult>(
      `SELECT outcome, confirmation_id
         FROM loans.request_repayment_reversal($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [sessionId, claim.key, claim.fingerprint, loanId, body.repaymentId, body.reason, ...audit(ctx)],
    );
    return row!;
  },

  async confirmRepaymentReversal(
    tx: TenantTx,
    claim: Claimed,
    reversalId: string,
    ctx: RequestContext,
  ): Promise<ConfirmationResult> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<{ outcome: ConfirmationResult['outcome'] }>(
      `SELECT outcome FROM loans.confirm_repayment_reversal($1, $2, $3, $4, $5, $6, $7)`,
      [sessionId, reversalId, claim.key, claim.fingerprint, ...audit(ctx)],
    );
    return { outcome: row!.outcome, confirmation_id: reversalId };
  },

  async loanBranch(tx: TenantTx, loanId: string): Promise<string | null> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<{ branch_id: string | null }>(
      `SELECT loans.loan_branch($1, $2) AS branch_id`,
      [sessionId, loanId],
    );
    return row?.branch_id ?? null;
  },

  async reversalBranch(tx: TenantTx, reversalId: string): Promise<string | null> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<{ branch_id: string | null }>(
      `SELECT loans.reversal_branch($1, $2) AS branch_id`,
      [sessionId, reversalId],
    );
    return row?.branch_id ?? null;
  },

  async applicationBranch(tx: TenantTx, applicationId: string): Promise<string | null> {
    return loansRepository.applicationBranch(tx, applicationId);
  },

  async open(
    tx: TenantTx,
    claim: Claimed,
    applicationId: string,
    ctx: RequestContext,
  ): Promise<LoanCommandResult> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<LoanCommandResult>(
      `SELECT outcome, loan_id FROM loans.open_loan($1, $2, $3, $4, $5, $6, $7)`,
      [sessionId, claim.key, claim.fingerprint, applicationId, ...audit(ctx)],
    );
    return row!;
  },

  async cancel(
    tx: TenantTx,
    claim: Claimed,
    loanId: string,
    reason: string,
    ctx: RequestContext,
  ): Promise<LoanCommandResult> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<LoanCommandResult>(
      `SELECT outcome, loan_id FROM loans.cancel_loan($1, $2, $3, $4, $5, $6, $7, $8)`,
      [sessionId, claim.key, claim.fingerprint, loanId, reason, ...audit(ctx)],
    );
    return row!;
  },

  async disburse(
    tx: TenantTx,
    claim: Claimed,
    loanId: string,
    ctx: RequestContext,
  ): Promise<LoanCommandResult> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<LoanCommandResult>(
      `SELECT outcome, loan_id FROM loans.disburse($1, $2, $3, $4, $5, $6, $7)`,
      [sessionId, claim.key, claim.fingerprint, loanId, ...audit(ctx)],
    );
    return row!;
  },

  async requestReversal(
    tx: TenantTx,
    claim: Claimed,
    loanId: string,
    reason: string,
    ctx: RequestContext,
  ): Promise<ConfirmationResult> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<ConfirmationResult>(
      `SELECT outcome, confirmation_id FROM loans.request_disbursement_reversal($1, $2, $3, $4, $5, $6, $7, $8)`,
      [sessionId, claim.key, claim.fingerprint, loanId, reason, ...audit(ctx)],
    );
    return row!;
  },

  async reversals(tx: TenantTx): Promise<WaitingReversal[]> {
    const { sessionId } = scopeOf(tx);
    return tx.query<WaitingReversal>(
      `SELECT id, kind, loan_id, reference, customer_id, reason, requested_by_membership_id, requested_at,
              expires_at, mine, may_confirm, would_be_alone, repayment_id, amount_minor
         FROM loans.list_reversal_requests($1)`,
      [sessionId],
    );
  },

  async confirmReversal(
    tx: TenantTx,
    claim: Claimed,
    reversalId: string,
    ctx: RequestContext,
  ): Promise<ConfirmationResult> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<{ outcome: ConfirmationResult['outcome'] }>(
      `SELECT outcome FROM loans.confirm_disbursement_reversal($1, $2, $3, $4, $5, $6, $7)`,
      [sessionId, reversalId, claim.key, claim.fingerprint, ...audit(ctx)],
    );
    return { outcome: row!.outcome, confirmation_id: reversalId };
  },

  async defaultMark(tx: TenantTx, loanId: string): Promise<LoanDefaultRow | undefined> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<LoanDefaultRow>(
      `SELECT marked_at, marked_by_membership_id, reason, mine FROM loans.loan_default($1, $2)`,
      [sessionId, loanId],
    );
    return row;
  },

  async writeOffs(tx: TenantTx, loanId: string): Promise<LoanWriteOffRow[]> {
    const { sessionId } = scopeOf(tx);
    return tx.query<LoanWriteOffRow>(
      `SELECT id, number, principal_minor, interest_minor, written_off_at, written_off_on::text AS written_off_on,
              reversed_at
         FROM loans.list_write_offs($1, $2)`,
      [sessionId, loanId],
    );
  },

  async markDefaulted(
    tx: TenantTx,
    claim: Claimed,
    loanId: string,
    body: { reasonCode: string; reason: string },
    ctx: RequestContext,
  ): Promise<LoanCommandResult> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<LoanCommandResult>(
      `SELECT outcome, loan_id FROM loans.mark_defaulted($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [sessionId, claim.key, claim.fingerprint, loanId, body.reasonCode, body.reason, ...audit(ctx)],
    );
    return row!;
  },

  async correctDefault(
    tx: TenantTx,
    claim: Claimed,
    loanId: string,
    body: { reasonCode: string; reason: string },
    ctx: RequestContext,
  ): Promise<LoanCommandResult> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<LoanCommandResult>(
      `SELECT outcome, loan_id FROM loans.correct_default($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [sessionId, claim.key, claim.fingerprint, loanId, body.reasonCode, body.reason, ...audit(ctx)],
    );
    return row!;
  },

  async requestWriteOff(
    tx: TenantTx,
    claim: Claimed,
    loanId: string,
    reason: string,
    ctx: RequestContext,
  ): Promise<ConfirmationResult> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<ConfirmationResult>(
      `SELECT outcome, confirmation_id FROM loans.request_write_off($1, $2, $3, $4, $5, $6, $7, $8)`,
      [sessionId, claim.key, claim.fingerprint, loanId, reason, ...audit(ctx)],
    );
    return row!;
  },

  async confirmWriteOff(
    tx: TenantTx,
    claim: Claimed,
    requestId: string,
    ctx: RequestContext,
  ): Promise<ConfirmationResult> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<{ outcome: ConfirmationResult['outcome'] }>(
      `SELECT outcome FROM loans.confirm_write_off($1, $2, $3, $4, $5, $6, $7)`,
      [sessionId, requestId, claim.key, claim.fingerprint, ...audit(ctx)],
    );
    return { outcome: row!.outcome, confirmation_id: requestId };
  },

  async requestWriteOffReversal(
    tx: TenantTx,
    claim: Claimed,
    loanId: string,
    reason: string,
    ctx: RequestContext,
  ): Promise<ConfirmationResult> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<ConfirmationResult>(
      `SELECT outcome, confirmation_id FROM loans.request_write_off_reversal($1, $2, $3, $4, $5, $6, $7, $8)`,
      [sessionId, claim.key, claim.fingerprint, loanId, reason, ...audit(ctx)],
    );
    return row!;
  },

  async confirmWriteOffReversal(
    tx: TenantTx,
    claim: Claimed,
    requestId: string,
    ctx: RequestContext,
  ): Promise<ConfirmationResult> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<{ outcome: ConfirmationResult['outcome'] }>(
      `SELECT outcome FROM loans.confirm_write_off_reversal($1, $2, $3, $4, $5, $6, $7)`,
      [sessionId, requestId, claim.key, claim.fingerprint, ...audit(ctx)],
    );
    return { outcome: row!.outcome, confirmation_id: requestId };
  },

  async waitingWriteOffs(tx: TenantTx): Promise<WaitingWriteOff[]> {
    const { sessionId } = scopeOf(tx);
    return tx.query<WaitingWriteOff>(
      `SELECT id, loan_id, reference, customer_id, reason, requested_by_membership_id, requested_at, expires_at,
              mine, may_confirm, would_be_alone, amount_minor
         FROM loans.list_write_off_requests($1)`,
      [sessionId],
    );
  },

  async writeOffBranch(tx: TenantTx, requestId: string): Promise<string | null> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<{ branch_id: string | null }>(
      `SELECT loans.write_off_branch($1, $2) AS branch_id`,
      [sessionId, requestId],
    );
    return row?.branch_id ?? null;
  },

  async withdraw(
    tx: TenantTx,
    reversalId: string,
    ctx: RequestContext,
  ): Promise<{ outcome: ConfirmationResult['outcome'] }> {
    const { sessionId } = scopeOf(tx);
    const [row] = await tx.query<{ outcome: ConfirmationResult['outcome'] }>(
      `SELECT outcome FROM tenancy.withdraw_confirmation($1, $2, $3, $4, $5)`,
      [sessionId, reversalId, ...audit(ctx)],
    );
    return row!;
  },
};
