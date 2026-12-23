import { z } from 'zod';
import { AmountMinor, ErrorResponse, Id, IdempotencyKeyHeader, Money, PageQuery } from '../primitives.js';
import { defineEndpoint } from '../registry.js';
import { Timestamp } from './merchant.js';

// Loans, first slice (P11): a business's loan products, and applications with their repayment schedules, approved or
// rejected by another person. No money moves: no disbursement, no repayment, no journal entry, no balance. Amounts are
// kobo strings (ADR-11). A staff member restricted to a branch reaches that branch's customers only (P5 §7.6).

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

const customerParams = z.object({ customerId: Id });
const applicationParams = z.object({ applicationId: Id });
const permission = (
  name: 'merchant.loans.read' | 'merchant.loans.manage' | 'merchant.loans.apply' | 'merchant.loans.approve',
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
