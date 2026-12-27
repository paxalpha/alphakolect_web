import { z } from 'zod';
import { AmountMinor, ErrorResponse, Id, IdempotencyKeyHeader, Money, PageQuery } from '../primitives.js';
import { defineEndpoint } from '../registry.js';
import { ConfirmationAccepted } from './ledger.js';
import { Timestamp } from './merchant.js';

// Loans (P11): a business's loan products; applications with their repayment schedules, approved or rejected by another
// person; and the loan opened from an approved one, whose money is recorded as handed over, or reversed by two people.
// Repayments come later. Amounts are kobo strings (ADR-11). A staff member restricted to a branch reaches that branch's customers only (P5 §7.6).

const error = (description: string) => ({ description, schema: ErrorResponse });
const PositiveAmountMinor = AmountMinor.refine((v) => v !== '0', 'must be more than zero');

export const LoanFrequency = z
  .enum(['daily', 'weekly', 'monthly'])
  .meta({ id: 'LoanFrequency', description: 'How often an instalment falls due' });

export const LoanProduct = z
  .object({
    productId: Id,
    name: z.string(),
    /** Flat interest for the whole loan, in basis points of the amount borrowed (1000 = 10%). */
    interestRateBp: z.number().int(),
    frequency: LoanFrequency,
    installments: z.number().int(),
    /** Stored for the loan's later handing over; this slice posts nothing. */
    charge: Money,
    minPrincipal: Money,
    maxPrincipal: Money,
    status: z.enum(['active', 'archived']),
    createdAt: Timestamp,
    updatedAt: Timestamp,
    archivedAt: Timestamp.nullable(),
  })
  .meta({ id: 'LoanProduct' });
export type LoanProduct = z.infer<typeof LoanProduct>;

export const LoanProductList = z
  .object({ items: z.array(LoanProduct) })
  .meta({ id: 'LoanProductList', description: 'Oldest first' });
export type LoanProductList = z.infer<typeof LoanProductList>;

export const LoanProductQuery = z.object({ status: z.enum(['active', 'archived']).optional() });
export type LoanProductQuery = z.infer<typeof LoanProductQuery>;

const terms = {
  name: z.string().trim().min(1).max(80),
  interestRateBp: z.number().int().min(0).max(100000),
  frequency: LoanFrequency,
  installments: z.number().int().min(1).max(400),
  chargeMinor: AmountMinor,
  minPrincipalMinor: PositiveAmountMinor,
  maxPrincipalMinor: PositiveAmountMinor,
};

export const CreateLoanProductRequest = z.object(terms).meta({ id: 'CreateLoanProductRequest' });
export type CreateLoanProductRequest = z.infer<typeof CreateLoanProductRequest>;

export const UpdateLoanProductRequest = z
  .object(terms)
  .partial()
  .extend({ status: z.enum(['active', 'archived']).optional() })
  .refine((v) => Object.keys(v).length > 0, 'at least one field to change')
  .meta({
    id: 'UpdateLoanProductRequest',
    description: 'A change never alters an application already made',
  });
export type UpdateLoanProductRequest = z.infer<typeof UpdateLoanProductRequest>;

export const LoanApplicationStatus = z
  .enum(['submitted', 'approved', 'rejected', 'cancelled'])
  .meta({ id: 'LoanApplicationStatus', description: 'approved is only approved: no money has moved' });

export const LoanApplication = z
  .object({
    applicationId: Id,
    customerId: Id,
    productId: Id,
    /** The product's name and terms as they were when the application was made. */
    productName: z.string(),
    interestRateBp: z.number().int(),
    frequency: LoanFrequency,
    installments: z.number().int(),
    charge: Money,
    principal: Money,
    interest: Money,
    total: Money,
    purpose: z.string().nullable(),
    status: LoanApplicationStatus,
    submittedByMembershipId: Id,
    decidedByMembershipId: Id.nullable(),
    decidedAt: Timestamp.nullable(),
    decisionReason: z.string().nullable(),
    createdAt: Timestamp,
  })
  .meta({ id: 'LoanApplication' });
export type LoanApplication = z.infer<typeof LoanApplication>;

export const LoanInstallment = z
  .object({ number: z.number().int(), principal: Money, interest: Money, amount: Money })
  .meta({ id: 'LoanInstallment' });

export const LoanApplicationDetail = LoanApplication.extend({
  /**
   * A preview only: how the amount would be repaid. Nothing is due, and due dates do not exist, until a loan is handed
   * over, which this release does not do.
   */
  schedulePreview: z.array(LoanInstallment),
}).meta({ id: 'LoanApplicationDetail' });
export type LoanApplicationDetail = z.infer<typeof LoanApplicationDetail>;

export const LoanApplicationList = z
  .object({ items: z.array(LoanApplication), nextCursor: z.string().nullable() })
  .meta({ id: 'LoanApplicationList', description: 'Oldest first' });
export type LoanApplicationList = z.infer<typeof LoanApplicationList>;

export const LoanApplicationListQuery = PageQuery.extend({
  customerId: Id.optional(),
  status: LoanApplicationStatus.optional(),
});
export type LoanApplicationListQuery = z.infer<typeof LoanApplicationListQuery>;

export const SubmitLoanApplicationRequest = z
  .object({
    productId: Id,
    principalMinor: PositiveAmountMinor,
    purpose: z.string().trim().max(300).optional(),
  })
  .meta({ id: 'SubmitLoanApplicationRequest' });
export type SubmitLoanApplicationRequest = z.infer<typeof SubmitLoanApplicationRequest>;

export const LoanDecisionRequest = z
  .object({
    decision: z.enum(['approved', 'rejected']),
    /** Why: every decision is kept with its reason, on the application and in the audit history. */
    reason: z.string().trim().min(1).max(300),
  })
  .meta({ id: 'LoanDecisionRequest' });
export type LoanDecisionRequest = z.infer<typeof LoanDecisionRequest>;

export const LoanWithdrawalRequest = z
  .object({ reason: z.string().trim().min(1).max(300) })
  .meta({ id: 'LoanWithdrawalRequest' });
export type LoanWithdrawalRequest = z.infer<typeof LoanWithdrawalRequest>;

// The whole lifecycle from the start: a client built against it does not break when a later state first appears.
export const LoanStatus = z
  .enum(['awaiting_disbursement', 'active', 'defaulted', 'repaid', 'written_off', 'cancelled', 'reversed'])
  .meta({
    id: 'LoanStatus',
    description:
      'awaiting_disbursement: no money has moved; active: the money was handed over; defaulted: marked as not being ' +
      'repaid; repaid: paid in full; written_off: the rest was recorded as a bad debt; cancelled before the money ' +
      'moved; reversed after it',
  });

export const Loan = z
  .object({
    loanId: Id,
    applicationId: Id,
    customerId: Id,
    /** The short reference the ledger's narratives carry. */
    reference: z.string(),
    principal: Money,
    interest: Money,
    total: Money,
    /** Taken from the customer's savings when the money is handed over. */
    charge: Money,
    frequency: LoanFrequency,
    installments: z.number().int(),
    status: LoanStatus,
    paid: Money,
    openedAt: Timestamp,
    disbursedAt: Timestamp.nullable(),
    /** The business's day (Lagos) the money was handed over; the due dates count from it. */
    disbursedOn: z.iso.date().nullable(),
    closedAt: Timestamp.nullable(),
  })
  .meta({ id: 'Loan' });
export type Loan = z.infer<typeof Loan>;

export const LoanRepaymentSource = z.enum(['cash', 'savings', 'target_savings']).meta({
  id: 'LoanRepaymentSource',
  description: 'cash taken at the office, or moved from the customer’s savings or target savings',
});

export const LoanRepayment = z
  .object({
    repaymentId: Id,
    /** 1, 2, 3… in the order recorded, reversed ones included. */
    number: z.number().int(),
    source: LoanRepaymentSource,
    amount: Money,
    /** The interest this repayment earned; the rest of it is principal. */
    interest: Money,
    recordedAt: Timestamp,
    recordedOn: z.iso.date(),
    reversedAt: Timestamp.nullable(),
  })
  .meta({ id: 'LoanRepayment' });
export type LoanRepayment = z.infer<typeof LoanRepayment>;

export const LoanDefaultMark = z
  .object({
    markedAt: Timestamp,
    markedByMembershipId: Id,
    reason: z.string(),
    /** The caller marked it, so someone else must correct it, where anyone else may. */
    mine: z.boolean(),
  })
  .meta({ id: 'LoanDefaultMark' });
export type LoanDefaultMark = z.infer<typeof LoanDefaultMark>;

export const LoanWriteOff = z
  .object({
    writeOffId: Id,
    /** 1, 2, 3… for the loan, reversed ones included. */
    number: z.number().int(),
    /** The unpaid principal recorded as a bad debt. */
    principal: Money,
    /** The interest not yet earned, cancelled. */
    interest: Money,
    writtenOffAt: Timestamp,
    writtenOffOn: z.iso.date(),
    reversedAt: Timestamp.nullable(),
  })
  .meta({ id: 'LoanWriteOff' });
export type LoanWriteOff = z.infer<typeof LoanWriteOff>;

export const LoanDetail = Loan.extend({
  /** The default mark, while one stands: a loan repaid or written off after it keeps it. */
  defaultMark: LoanDefaultMark.nullable(),
  /** Oldest first; empty unless the loan has been written off. */
  writeOffs: z.array(LoanWriteOff),
  /** Oldest first; empty until something is repaid. */
  repayments: z.array(LoanRepayment),
  /** Empty until the money is handed over. */
  schedule: z.array(
    z.object({
      number: z.number().int(),
      dueOn: z.iso.date(),
      principal: Money,
      interest: Money,
      amount: Money,
      /** What the repayments have covered of it, oldest instalment first. */
      paid: Money,
    }),
  ),
}).meta({ id: 'LoanDetail' });
export type LoanDetail = z.infer<typeof LoanDetail>;

export const LoanList = z
  .object({ items: z.array(Loan), nextCursor: z.string().nullable() })
  .meta({ id: 'LoanList', description: 'Oldest first' });
export type LoanList = z.infer<typeof LoanList>;

export const LoanListQuery = PageQuery.extend({
  applicationId: Id.optional(),
  customerId: Id.optional(),
  status: LoanStatus.optional(),
});
export type LoanListQuery = z.infer<typeof LoanListQuery>;

export const LoanAccepted = z.object({ loanId: Id }).meta({ id: 'LoanAccepted' });
export type LoanAccepted = z.infer<typeof LoanAccepted>;

export const LoanCancellationRequest = z
  .object({ reason: z.string().trim().min(1).max(300) })
  .meta({ id: 'LoanCancellationRequest' });
export type LoanCancellationRequest = z.infer<typeof LoanCancellationRequest>;

export const LoanReversalRequest = z
  .object({ reason: z.string().trim().min(1).max(500) })
  .meta({ id: 'LoanReversalRequest' });
export type LoanReversalRequest = z.infer<typeof LoanReversalRequest>;

// The code is what the activity record keeps. The words stay on the loan, where removing the customer clears them.
export const LoanDefaultRequest = z
  .object({
    reasonCode: z.enum(['missed_repayments', 'borrower_unreachable', 'borrower_cannot_repay', 'other']),
    reason: z.string().trim().min(1).max(500),
  })
  .meta({ id: 'LoanDefaultRequest' });
export type LoanDefaultRequest = z.infer<typeof LoanDefaultRequest>;

export const LoanDefaultCorrectionRequest = z
  .object({
    reasonCode: z.enum(['marked_in_error', 'repayment_received', 'new_terms_agreed', 'other']),
    reason: z.string().trim().min(1).max(500),
  })
  .meta({ id: 'LoanDefaultCorrectionRequest' });
export type LoanDefaultCorrectionRequest = z.infer<typeof LoanDefaultCorrectionRequest>;

export const LoanWriteOffRequest = z
  .object({ reason: z.string().trim().min(1).max(500) })
  .meta({ id: 'LoanWriteOffRequest' });
export type LoanWriteOffRequest = z.infer<typeof LoanWriteOffRequest>;

export const WaitingLoanWriteOff = z
  .object({
    writeOffRequestId: Id,
    loanId: Id,
    reference: z.string(),
    customerId: Id,
    /** What is unpaid now: the principal and the interest a confirmation would write off. */
    amount: Money,
    reason: z.string(),
    requestedByMembershipId: Id,
    requestedAt: Timestamp,
    expiresAt: Timestamp,
    mine: z.boolean(),
    mayConfirm: z.boolean(),
    /** Nobody else may confirm it, so the owner who asked may: recorded as having no second person. */
    wouldBeAlone: z.boolean(),
  })
  .meta({ id: 'WaitingLoanWriteOff' });
export type WaitingLoanWriteOff = z.infer<typeof WaitingLoanWriteOff>;

export const LoanWriteOffList = z
  .object({ items: z.array(WaitingLoanWriteOff) })
  .meta({ id: 'LoanWriteOffList', description: 'Newest first' });
export type LoanWriteOffList = z.infer<typeof LoanWriteOffList>;

export const LoanRepaymentRequest = z
  .object({ amountMinor: PositiveAmountMinor, source: LoanRepaymentSource })
  .meta({ id: 'LoanRepaymentRequest' });
export type LoanRepaymentRequest = z.infer<typeof LoanRepaymentRequest>;

export const LoanRepaymentAccepted = z.object({ repaymentId: Id }).meta({ id: 'LoanRepaymentAccepted' });
export type LoanRepaymentAccepted = z.infer<typeof LoanRepaymentAccepted>;

export const LoanRepaymentReversalRequest = z
  .object({ repaymentId: Id, reason: z.string().trim().min(1).max(500) })
  .meta({ id: 'LoanRepaymentReversalRequest' });
export type LoanRepaymentReversalRequest = z.infer<typeof LoanRepaymentReversalRequest>;

export const WaitingLoanReversal = z
  .object({
    reversalId: Id,
    // Every kind from the start, so a client does not break when write-offs arrive.
    kind: z.enum(['disbursement', 'repayment', 'write_off']),
    /** The repayment it would undo; null for a disbursement. */
    repaymentId: Id.nullable(),
    /** The repayment's amount, or the loan's principal. */
    amount: Money,
    loanId: Id,
    reference: z.string(),
    customerId: Id,
    reason: z.string(),
    requestedByMembershipId: Id,
    requestedAt: Timestamp,
    expiresAt: Timestamp,
    mine: z.boolean(),
    mayConfirm: z.boolean(),
    /** Nobody else may confirm it, so the owner who asked may: recorded as having no second person. */
    wouldBeAlone: z.boolean(),
  })
  .meta({ id: 'WaitingLoanReversal' });
export type WaitingLoanReversal = z.infer<typeof WaitingLoanReversal>;

export const LoanReversalList = z
  .object({ items: z.array(WaitingLoanReversal) })
  .meta({ id: 'LoanReversalList', description: 'Newest first' });
export type LoanReversalList = z.infer<typeof LoanReversalList>;

const customerParams = z.object({ customerId: Id });
const applicationParams = z.object({ applicationId: Id });
const permission = (
  name:
    | 'merchant.loans.read'
    | 'merchant.loans.manage'
    | 'merchant.loans.apply'
    | 'merchant.loans.approve'
    | 'merchant.loans.disburse'
    | 'merchant.loans.reverse'
    | 'merchant.loans.repay'
    | 'merchant.loans.default'
    | 'merchant.loans.write_off',
  branchScope: 'branch' | 'merchant_wide',
) => ({ class: 'permission', permission: name, branchScope }) as const;
const forbidden = (name: string) => ({ 403: error(`FORBIDDEN — the caller does not hold ${name}`) });
const applicationNotFound = {
  404: error('NOT_FOUND — no such application in this business (or in your branch)'),
};

export const listLoanProducts = defineEndpoint({
  id: 'listLoanProducts',
  method: 'get',
  path: '/v1/merchant/loan-products',
  authorization: permission('merchant.loans.read', 'merchant_wide'),
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'The business’s loan products',
  request: { query: LoanProductQuery },
  responses: {
    200: { description: 'Every product, oldest first', schema: LoanProductList },
    ...forbidden('merchant.loans.read'),
  },
});

export const createLoanProduct = defineEndpoint({
  id: 'createLoanProduct',
  method: 'post',
  path: '/v1/merchant/loan-products',
  authorization: permission('merchant.loans.manage', 'merchant_wide'),
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'Add a loan product with its terms and limits',
  request: { body: CreateLoanProductRequest },
  responses: {
    201: { description: 'The product', schema: LoanProduct },
    400: error('VALIDATION_ERROR'),
    ...forbidden('merchant.loans.manage'),
    409: error('NAME_TAKEN — an active loan product of the business has this name'),
  },
});

export const updateLoanProduct = defineEndpoint({
  id: 'updateLoanProduct',
  method: 'patch',
  path: '/v1/merchant/loan-products/{productId}',
  authorization: permission('merchant.loans.manage', 'merchant_wide'),
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'Change or archive a loan product; applications already made keep their terms',
  request: { params: z.object({ productId: Id }), body: UpdateLoanProductRequest },
  responses: {
    200: { description: 'The product', schema: LoanProduct },
    400: error('VALIDATION_ERROR'),
    ...forbidden('merchant.loans.manage'),
    404: error('NOT_FOUND — no such product in this business'),
    409: error('NAME_TAKEN — an active loan product of the business has this name'),
  },
});

export const listLoanApplications = defineEndpoint({
  id: 'listLoanApplications',
  method: 'get',
  path: '/v1/merchant/loan-applications',
  authorization: permission('merchant.loans.read', 'branch'),
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'Loan applications, by customer or status',
  request: { query: LoanApplicationListQuery },
  responses: {
    200: { description: 'A page of applications', schema: LoanApplicationList },
    400: error('VALIDATION_ERROR'),
    ...forbidden('merchant.loans.read'),
  },
});

export const submitLoanApplication = defineEndpoint({
  id: 'submitLoanApplication',
  method: 'post',
  path: '/v1/merchant/customers/{customerId}/loan-applications',
  authorization: permission('merchant.loans.apply', 'branch'),
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'Submit a customer’s loan application; a preview of its schedule is worked out in whole kobo',
  request: { params: customerParams, headers: IdempotencyKeyHeader, body: SubmitLoanApplicationRequest },
  responses: {
    201: { description: 'The application and its schedule preview', schema: LoanApplicationDetail },
    400: error('VALIDATION_ERROR'),
    ...forbidden('merchant.loans.apply'),
    404: error('NOT_FOUND — no such customer (in your branch) or product in this business'),
    409: error(
      'APPLICATION_WAITING — the customer already has one waiting; IDEMPOTENCY_KEY_REUSED; INVALID_LIFECYCLE_TRANSITION — the customer is not active',
    ),
    422: error('INVALID_AMOUNT — outside the product’s limits; PRODUCT_ARCHIVED'),
  },
});

export const getLoanApplication = defineEndpoint({
  id: 'getLoanApplication',
  method: 'get',
  path: '/v1/merchant/loan-applications/{applicationId}',
  authorization: permission('merchant.loans.read', 'branch'),
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'An application with a preview of its repayment schedule',
  request: { params: applicationParams },
  responses: {
    200: { description: 'The application', schema: LoanApplicationDetail },
    ...forbidden('merchant.loans.read'),
    ...applicationNotFound,
  },
});

export const decideLoanApplication = defineEndpoint({
  id: 'decideLoanApplication',
  method: 'post',
  path: '/v1/merchant/loan-applications/{applicationId}/decision',
  authorization: permission('merchant.loans.approve', 'branch'),
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'Approve or reject an application someone else submitted; no money moves',
  request: { params: applicationParams, body: LoanDecisionRequest },
  responses: {
    200: { description: 'The application', schema: LoanApplication },
    400: error('VALIDATION_ERROR'),
    403: error(
      'FORBIDDEN — the caller does not hold merchant.loans.approve; SELF_APPROVAL_REFUSED — the caller submitted it',
    ),
    ...applicationNotFound,
    409: error('INVALID_LIFECYCLE_TRANSITION — not waiting, or the customer is not active'),
  },
});

export const cancelLoanApplication = defineEndpoint({
  id: 'cancelLoanApplication',
  method: 'post',
  path: '/v1/merchant/loan-applications/{applicationId}/cancellation',
  authorization: permission('merchant.loans.apply', 'branch'),
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'Withdraw a waiting application',
  request: { params: applicationParams, body: LoanWithdrawalRequest },
  responses: {
    200: { description: 'The application', schema: LoanApplication },
    400: error('VALIDATION_ERROR'),
    ...forbidden('merchant.loans.apply'),
    ...applicationNotFound,
    409: error('INVALID_LIFECYCLE_TRANSITION — not waiting'),
  },
});

const loanParams = z.object({ loanId: Id });
const reversalParams = z.object({ reversalId: Id });
const loanNotFound = { 404: error('NOT_FOUND — no such loan in this business (or in your branch)') };
const reversalNotFound = { 404: error('NOT_FOUND — no such request in this business (or in your branch)') };
const keyRefusals = 'IDEMPOTENCY_KEY_REUSED; IDEMPOTENCY_IN_PROGRESS';
const disburser = permission('merchant.loans.disburse', 'branch');
const reverser = permission('merchant.loans.reverse', 'branch');
const repayer = permission('merchant.loans.repay', 'branch');
const defaulter = permission('merchant.loans.default', 'branch');
const writer = permission('merchant.loans.write_off', 'branch');
const writeOffParams = z.object({ writeOffRequestId: Id });
const writeOffNotFound = {
  404: error('NOT_FOUND — no such write-off request in this business (or in your branch)'),
};

export const listLoans = defineEndpoint({
  id: 'listLoans',
  method: 'get',
  path: '/v1/merchant/loans',
  authorization: permission('merchant.loans.read', 'branch'),
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'The business’s loans, by application, customer or status',
  request: { query: LoanListQuery },
  responses: {
    200: { description: 'A page of loans', schema: LoanList },
    400: error('VALIDATION_ERROR'),
    ...forbidden('merchant.loans.read'),
  },
});

export const getLoan = defineEndpoint({
  id: 'getLoan',
  method: 'get',
  path: '/v1/merchant/loans/{loanId}',
  authorization: permission('merchant.loans.read', 'branch'),
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'A loan with its repayment schedule',
  request: { params: loanParams },
  responses: {
    200: { description: 'The loan', schema: LoanDetail },
    ...forbidden('merchant.loans.read'),
    ...loanNotFound,
  },
});

export const openLoan = defineEndpoint({
  id: 'openLoan',
  method: 'post',
  path: '/v1/merchant/loan-applications/{applicationId}/loan',
  authorization: disburser,
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'Open the loan of an approved application; nothing is posted until the money is handed over',
  request: { params: applicationParams, headers: IdempotencyKeyHeader },
  responses: {
    201: { description: 'The loan (or, for a retry, the first answer)', schema: LoanAccepted },
    ...forbidden('merchant.loans.disburse'),
    ...applicationNotFound,
    409: error(
      `LOAN_ALREADY_OPEN; INVALID_LIFECYCLE_TRANSITION — not approved, or the customer is not active; ${keyRefusals}`,
    ),
  },
});

export const cancelLoan = defineEndpoint({
  id: 'cancelLoan',
  method: 'post',
  path: '/v1/merchant/loans/{loanId}/cancellation',
  authorization: disburser,
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'Cancel a loan whose money was not handed over',
  request: { params: loanParams, headers: IdempotencyKeyHeader, body: LoanCancellationRequest },
  responses: {
    200: { description: 'The loan (or, for a retry, the first answer)', schema: LoanAccepted },
    400: error('VALIDATION_ERROR'),
    ...forbidden('merchant.loans.disburse'),
    ...loanNotFound,
    409: error(`INVALID_LIFECYCLE_TRANSITION — the money was handed over, or it is closed; ${keyRefusals}`),
  },
});

export const disburseLoan = defineEndpoint({
  id: 'disburseLoan',
  method: 'post',
  path: '/v1/merchant/loans/{loanId}/disbursement',
  authorization: disburser,
  audience: 'merchant',
  security: ['cookieSession'],
  summary:
    'Record the cash as handed over: principal and interest owed, the charge from savings, all or nothing',
  request: { params: loanParams, headers: IdempotencyKeyHeader },
  responses: {
    200: { description: 'The loan (or, for a retry, the first answer)', schema: LoanAccepted },
    ...forbidden('merchant.loans.disburse'),
    ...loanNotFound,
    409: error(
      `INSUFFICIENT_CASH — the books hold less cash than the loan; INSUFFICIENT_SAVINGS — the savings cannot cover the charge; INVALID_LIFECYCLE_TRANSITION; ${keyRefusals}`,
    ),
  },
});

export const requestLoanDisbursementReversal = defineEndpoint({
  id: 'requestLoanDisbursementReversal',
  method: 'post',
  path: '/v1/merchant/loans/{loanId}/disbursement-reversal-requests',
  authorization: reverser,
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'Ask for a disbursement to be reversed: nothing changes until someone else confirms',
  request: { params: loanParams, headers: IdempotencyKeyHeader, body: LoanReversalRequest },
  responses: {
    201: { description: 'The request (or, for a retry, the first answer)', schema: ConfirmationAccepted },
    400: error('VALIDATION_ERROR'),
    ...forbidden('merchant.loans.reverse'),
    ...loanNotFound,
    409: error(
      `CONFIRMATION_WAITING; LOAN_HAS_REPAYMENTS; INVALID_LIFECYCLE_TRANSITION — not active; ${keyRefusals}`,
    ),
  },
});

export const recordLoanRepayment = defineEndpoint({
  id: 'recordLoanRepayment',
  method: 'post',
  path: '/v1/merchant/loans/{loanId}/repayments',
  authorization: repayer,
  audience: 'merchant',
  security: ['cookieSession'],
  summary:
    'Record a repayment, in cash or from the customer’s savings: what is owed falls, its interest is earned',
  request: { params: loanParams, headers: IdempotencyKeyHeader, body: LoanRepaymentRequest },
  responses: {
    201: { description: 'The repayment (or, for a retry, the first answer)', schema: LoanRepaymentAccepted },
    400: error('VALIDATION_ERROR'),
    ...forbidden('merchant.loans.repay'),
    ...loanNotFound,
    409: error(
      `LOAN_OVERPAYMENT — more than is owed; INSUFFICIENT_SAVINGS; INVALID_LIFECYCLE_TRANSITION — nothing to repay; ${keyRefusals}`,
    ),
  },
});

export const requestLoanRepaymentReversal = defineEndpoint({
  id: 'requestLoanRepaymentReversal',
  method: 'post',
  path: '/v1/merchant/loans/{loanId}/repayment-reversal-requests',
  authorization: reverser,
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'Ask for the newest repayment to be reversed: nothing changes until someone else confirms',
  request: { params: loanParams, headers: IdempotencyKeyHeader, body: LoanRepaymentReversalRequest },
  responses: {
    201: { description: 'The request (or, for a retry, the first answer)', schema: ConfirmationAccepted },
    400: error('VALIDATION_ERROR'),
    ...forbidden('merchant.loans.reverse'),
    ...loanNotFound,
    409: error(
      `CONFIRMATION_WAITING; LOAN_NOT_NEWEST_REPAYMENT; INVALID_LIFECYCLE_TRANSITION; ${keyRefusals}`,
    ),
  },
});

export const confirmLoanRepaymentReversal = defineEndpoint({
  id: 'confirmLoanRepaymentReversal',
  method: 'post',
  path: '/v1/merchant/loan-repayment-reversal-requests/{reversalId}/confirmation',
  authorization: reverser,
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'Confirm a repayment reversal someone else asked for: the mirror entries are posted',
  request: { params: reversalParams, headers: IdempotencyKeyHeader },
  responses: {
    200: { description: 'Reversed (or, for a retry, the first answer)', schema: ConfirmationAccepted },
    403: error(
      'FORBIDDEN — the caller does not hold merchant.loans.reverse; SECOND_PERSON_NEEDED — someone else must confirm',
    ),
    ...reversalNotFound,
    409: error(
      `CONFIRMATION_DECIDED; CONFIRMATION_EXPIRED; CONFIRMATION_CHANGED; INSUFFICIENT_CASH — the books hold less cash than the repayment; ${keyRefusals}`,
    ),
  },
});

export const listLoanReversals = defineEndpoint({
  id: 'listLoanReversals',
  method: 'get',
  path: '/v1/merchant/loan-reversal-requests',
  authorization: reverser,
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'The loan reversals waiting for a second person',
  request: {},
  responses: {
    200: { description: 'The requests', schema: LoanReversalList },
    ...forbidden('merchant.loans.reverse'),
  },
});

export const confirmLoanReversal = defineEndpoint({
  id: 'confirmLoanReversal',
  method: 'post',
  path: '/v1/merchant/loan-reversal-requests/{reversalId}/confirmation',
  authorization: reverser,
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'Confirm a reversal someone else asked for: the mirror entries are posted',
  request: { params: reversalParams, headers: IdempotencyKeyHeader },
  responses: {
    200: { description: 'Reversed (or, for a retry, the first answer)', schema: ConfirmationAccepted },
    403: error(
      'FORBIDDEN — the caller does not hold merchant.loans.reverse; SECOND_PERSON_NEEDED — someone else must confirm',
    ),
    ...reversalNotFound,
    409: error(
      `CONFIRMATION_DECIDED; CONFIRMATION_EXPIRED; CONFIRMATION_CHANGED — no longer as asked, ask again; ${keyRefusals}`,
    ),
  },
});

export const withdrawLoanReversal = defineEndpoint({
  id: 'withdrawLoanReversal',
  method: 'post',
  path: '/v1/merchant/loan-reversal-requests/{reversalId}/withdrawal',
  authorization: reverser,
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'Withdraw a waiting request',
  request: { params: reversalParams },
  responses: {
    200: { description: 'Withdrawn', schema: ConfirmationAccepted },
    ...forbidden('merchant.loans.reverse'),
    ...reversalNotFound,
    409: error('CONFIRMATION_DECIDED; CONFIRMATION_NOT_YOURS — only the asker or the owner withdraws'),
  },
});

export const recordLoanDefault = defineEndpoint({
  id: 'recordLoanDefault',
  method: 'post',
  path: '/v1/merchant/loans/{loanId}/default',
  authorization: defaulter,
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'Mark an active loan as defaulted: nothing is posted, and it can still be repaid',
  request: { params: loanParams, headers: IdempotencyKeyHeader, body: LoanDefaultRequest },
  responses: {
    200: { description: 'Marked (or, for a retry, the first answer)', schema: LoanAccepted },
    400: error('VALIDATION_ERROR'),
    ...forbidden('merchant.loans.default'),
    ...loanNotFound,
    409: error(`INVALID_LIFECYCLE_TRANSITION — only an active loan; ${keyRefusals}`),
  },
});

export const correctLoanDefault = defineEndpoint({
  id: 'correctLoanDefault',
  method: 'post',
  path: '/v1/merchant/loans/{loanId}/default-correction',
  authorization: defaulter,
  audience: 'merchant',
  security: ['cookieSession'],
  summary:
    'Correct a default marked by mistake: someone other than the one who marked it, where anyone else may',
  request: { params: loanParams, headers: IdempotencyKeyHeader, body: LoanDefaultCorrectionRequest },
  responses: {
    200: { description: 'Active again (or, for a retry, the first answer)', schema: LoanAccepted },
    400: error('VALIDATION_ERROR'),
    403: error(
      'FORBIDDEN — the caller does not hold merchant.loans.default; SECOND_PERSON_NEEDED — someone else must correct it',
    ),
    ...loanNotFound,
    409: error(`INVALID_LIFECYCLE_TRANSITION — the loan is not defaulted; ${keyRefusals}`),
  },
});

export const requestLoanWriteOff = defineEndpoint({
  id: 'requestLoanWriteOff',
  method: 'post',
  path: '/v1/merchant/loans/{loanId}/write-off-requests',
  authorization: writer,
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'Ask for a loan to be written off: nothing changes until someone else confirms',
  request: { params: loanParams, headers: IdempotencyKeyHeader, body: LoanWriteOffRequest },
  responses: {
    201: { description: 'The request (or, for a retry, the first answer)', schema: ConfirmationAccepted },
    400: error('VALIDATION_ERROR'),
    ...forbidden('merchant.loans.write_off'),
    ...loanNotFound,
    409: error(`CONFIRMATION_WAITING; INVALID_LIFECYCLE_TRANSITION — nothing to write off; ${keyRefusals}`),
  },
});

export const listLoanWriteOffRequests = defineEndpoint({
  id: 'listLoanWriteOffRequests',
  method: 'get',
  path: '/v1/merchant/loan-write-off-requests',
  authorization: writer,
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'The write-offs waiting for a second person',
  request: {},
  responses: {
    200: { description: 'The requests', schema: LoanWriteOffList },
    ...forbidden('merchant.loans.write_off'),
  },
});

export const confirmLoanWriteOff = defineEndpoint({
  id: 'confirmLoanWriteOff',
  method: 'post',
  path: '/v1/merchant/loan-write-off-requests/{writeOffRequestId}/confirmation',
  authorization: writer,
  audience: 'merchant',
  security: ['cookieSession'],
  summary:
    'Confirm a write-off someone else asked for: unearned interest is cancelled, unpaid principal is a bad debt',
  request: { params: writeOffParams, headers: IdempotencyKeyHeader },
  responses: {
    200: { description: 'Written off (or, for a retry, the first answer)', schema: ConfirmationAccepted },
    403: error(
      'FORBIDDEN — the caller does not hold merchant.loans.write_off; SECOND_PERSON_NEEDED — someone else must confirm',
    ),
    ...writeOffNotFound,
    409: error(
      `CONFIRMATION_DECIDED; CONFIRMATION_EXPIRED; CONFIRMATION_CHANGED — no longer as asked, ask again; INVALID_LIFECYCLE_TRANSITION — the customer is deactivated; ${keyRefusals}`,
    ),
  },
});

export const withdrawLoanWriteOff = defineEndpoint({
  id: 'withdrawLoanWriteOff',
  method: 'post',
  path: '/v1/merchant/loan-write-off-requests/{writeOffRequestId}/withdrawal',
  authorization: writer,
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'Withdraw a waiting write-off request',
  request: { params: writeOffParams },
  responses: {
    200: { description: 'Withdrawn', schema: ConfirmationAccepted },
    ...forbidden('merchant.loans.write_off'),
    ...writeOffNotFound,
    409: error('CONFIRMATION_DECIDED; CONFIRMATION_NOT_YOURS — only the asker or the owner withdraws'),
  },
});

export const requestLoanWriteOffReversal = defineEndpoint({
  id: 'requestLoanWriteOffReversal',
  method: 'post',
  path: '/v1/merchant/loans/{loanId}/write-off-reversal-requests',
  authorization: reverser,
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'Ask for a write-off made by mistake to be reversed: nothing changes until someone else confirms',
  request: { params: loanParams, headers: IdempotencyKeyHeader, body: LoanReversalRequest },
  responses: {
    201: { description: 'The request (or, for a retry, the first answer)', schema: ConfirmationAccepted },
    400: error('VALIDATION_ERROR'),
    ...forbidden('merchant.loans.reverse'),
    ...loanNotFound,
    409: error(`CONFIRMATION_WAITING; INVALID_LIFECYCLE_TRANSITION — not written off; ${keyRefusals}`),
  },
});

export const confirmLoanWriteOffReversal = defineEndpoint({
  id: 'confirmLoanWriteOffReversal',
  method: 'post',
  path: '/v1/merchant/loan-write-off-reversal-requests/{reversalId}/confirmation',
  authorization: reverser,
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'Confirm a write-off reversal someone else asked for: the mirror entries are posted',
  request: { params: reversalParams, headers: IdempotencyKeyHeader },
  responses: {
    200: { description: 'Reversed (or, for a retry, the first answer)', schema: ConfirmationAccepted },
    403: error(
      'FORBIDDEN — the caller does not hold merchant.loans.reverse; SECOND_PERSON_NEEDED — someone else must confirm',
    ),
    ...reversalNotFound,
    409: error(
      `CONFIRMATION_DECIDED; CONFIRMATION_EXPIRED; CONFIRMATION_CHANGED — no longer as asked, ask again; INVALID_LIFECYCLE_TRANSITION — the customer is deactivated; ${keyRefusals}`,
    ),
  },
});
