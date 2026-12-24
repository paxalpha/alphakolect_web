import { z } from 'zod';
import { AmountMinor, ErrorResponse, Id, IdempotencyKeyHeader, Money, PageQuery } from '../primitives.js';
import { defineEndpoint } from '../registry.js';
import { Timestamp } from './merchant.js';

// Investments, first slice (P11): a business's investment products, and applications with a preview of the return,
// approved or rejected by another person. No money moves: nothing is taken in or paid out, no journal entry, no
// balance, no return posted. Amounts are kobo strings (ADR-11). A staff member restricted to a branch reaches that
// branch's customers only (P5 §7.6).

const error = (description: string) => ({ description, schema: ErrorResponse });
const PositiveAmountMinor = AmountMinor.refine((v) => v !== '0', 'must be more than zero');

export const InvestmentProduct = z
  .object({
    productId: Id,
    name: z.string(),
    /** A flat rate for the whole term, in basis points of the amount invested (1000 = 10%). */
    rateBp: z.number().int(),
    termDays: z.number().int(),
    minPrincipal: Money,
    maxPrincipal: Money,
    status: z.enum(['active', 'archived']),
    createdAt: Timestamp,
    updatedAt: Timestamp,
    archivedAt: Timestamp.nullable(),
  })
  .meta({ id: 'InvestmentProduct' });
export type InvestmentProduct = z.infer<typeof InvestmentProduct>;

export const InvestmentProductList = z
  .object({ items: z.array(InvestmentProduct) })
  .meta({ id: 'InvestmentProductList', description: 'Oldest first' });
export type InvestmentProductList = z.infer<typeof InvestmentProductList>;

export const InvestmentProductQuery = z.object({ status: z.enum(['active', 'archived']).optional() });
export type InvestmentProductQuery = z.infer<typeof InvestmentProductQuery>;

const terms = {
  name: z.string().trim().min(1).max(80),
  rateBp: z.number().int().min(0).max(100000),
  termDays: z.number().int().min(1).max(3660),
  minPrincipalMinor: PositiveAmountMinor,
  maxPrincipalMinor: PositiveAmountMinor,
};

export const CreateInvestmentProductRequest = z.object(terms).meta({ id: 'CreateInvestmentProductRequest' });
export type CreateInvestmentProductRequest = z.infer<typeof CreateInvestmentProductRequest>;

export const UpdateInvestmentProductRequest = z
  .strictObject({ name: terms.name.optional(), status: z.enum(['active', 'archived']).optional() })
  .refine((v) => Object.keys(v).length > 0, 'at least one field to change')
  .meta({
    id: 'UpdateInvestmentProductRequest',
    description: 'The terms of a product never change: a new rate or term is a new product',
  });
export type UpdateInvestmentProductRequest = z.infer<typeof UpdateInvestmentProductRequest>;

export const InvestmentApplicationStatus = z
  .enum(['submitted', 'approved', 'rejected', 'cancelled'])
  .meta({ id: 'InvestmentApplicationStatus', description: 'approved is only approved: no money has moved' });

export const InvestmentApplication = z
  .object({
    applicationId: Id,
    customerId: Id,
    productId: Id,
    /** The product's name and terms as they were when the application was made. */
    productName: z.string(),
    rateBp: z.number().int(),
    termDays: z.number().int(),
    principal: Money,
    /** A preview only: what the flat rate would give over the term. Nothing is earned, due or posted. */
    returnPreview: Money,
    totalPreview: Money,
    purpose: z.string().nullable(),
    status: InvestmentApplicationStatus,
    submittedByMembershipId: Id,
    decidedByMembershipId: Id.nullable(),
    decidedAt: Timestamp.nullable(),
    decisionReason: z.string().nullable(),
    createdAt: Timestamp,
  })
  .meta({ id: 'InvestmentApplication' });
export type InvestmentApplication = z.infer<typeof InvestmentApplication>;

export const InvestmentApplicationList = z
  .object({ items: z.array(InvestmentApplication), nextCursor: z.string().nullable() })
  .meta({ id: 'InvestmentApplicationList', description: 'Oldest first' });
export type InvestmentApplicationList = z.infer<typeof InvestmentApplicationList>;

export const InvestmentApplicationListQuery = PageQuery.extend({
  customerId: Id.optional(),
  status: InvestmentApplicationStatus.optional(),
});
export type InvestmentApplicationListQuery = z.infer<typeof InvestmentApplicationListQuery>;

export const SubmitInvestmentApplicationRequest = z
  .object({
    productId: Id,
    principalMinor: PositiveAmountMinor,
    purpose: z.string().trim().max(300).optional(),
  })
  .meta({ id: 'SubmitInvestmentApplicationRequest' });
export type SubmitInvestmentApplicationRequest = z.infer<typeof SubmitInvestmentApplicationRequest>;

export const InvestmentDecisionRequest = z
  .object({
    decision: z.enum(['approved', 'rejected']),
    /** Why: every decision is kept with its reason, on the application and in the audit history. */
    reason: z.string().trim().min(1).max(300),
  })
  .meta({ id: 'InvestmentDecisionRequest' });
export type InvestmentDecisionRequest = z.infer<typeof InvestmentDecisionRequest>;

export const InvestmentWithdrawalRequest = z
  .object({ reason: z.string().trim().min(1).max(300) })
  .meta({ id: 'InvestmentWithdrawalRequest' });
export type InvestmentWithdrawalRequest = z.infer<typeof InvestmentWithdrawalRequest>;

const customerParams = z.object({ customerId: Id });
const applicationParams = z.object({ investmentApplicationId: Id });
const permission = (
  name:
    | 'merchant.investments.read'
    | 'merchant.investments.manage'
    | 'merchant.investments.apply'
    | 'merchant.investments.approve',
  branchScope: 'branch' | 'merchant_wide',
) => ({ class: 'permission', permission: name, branchScope }) as const;
const forbidden = (name: string) => ({ 403: error(`FORBIDDEN — the caller does not hold ${name}`) });
const applicationNotFound = {
  404: error('NOT_FOUND — no such application in this business (or in your branch)'),
};

export const listInvestmentProducts = defineEndpoint({
  id: 'listInvestmentProducts',
  method: 'get',
  path: '/v1/merchant/investment-products',
  authorization: permission('merchant.investments.read', 'merchant_wide'),
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'The business’s investment products',
  request: { query: InvestmentProductQuery },
  responses: {
    200: { description: 'Every product, oldest first', schema: InvestmentProductList },
    ...forbidden('merchant.investments.read'),
  },
});

export const createInvestmentProduct = defineEndpoint({
  id: 'createInvestmentProduct',
  method: 'post',
  path: '/v1/merchant/investment-products',
  authorization: permission('merchant.investments.manage', 'merchant_wide'),
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'Add a investment product with its terms and limits',
  request: { body: CreateInvestmentProductRequest },
  responses: {
    201: { description: 'The product', schema: InvestmentProduct },
    400: error('VALIDATION_ERROR'),
    ...forbidden('merchant.investments.manage'),
    409: error('NAME_TAKEN — an active investment product of the business has this name'),
  },
});

export const updateInvestmentProduct = defineEndpoint({
  id: 'updateInvestmentProduct',
  method: 'patch',
  path: '/v1/merchant/investment-products/{investmentProductId}',
  authorization: permission('merchant.investments.manage', 'merchant_wide'),
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'Change or archive a investment product; applications already made keep their terms',
  request: { params: z.object({ investmentProductId: Id }), body: UpdateInvestmentProductRequest },
  responses: {
    200: { description: 'The product', schema: InvestmentProduct },
    400: error('VALIDATION_ERROR'),
    ...forbidden('merchant.investments.manage'),
    404: error('NOT_FOUND — no such product in this business'),
    409: error('NAME_TAKEN — an active investment product of the business has this name'),
  },
});

export const listInvestmentApplications = defineEndpoint({
  id: 'listInvestmentApplications',
  method: 'get',
  path: '/v1/merchant/investment-applications',
  authorization: permission('merchant.investments.read', 'branch'),
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'Investment applications, by customer or status',
  request: { query: InvestmentApplicationListQuery },
  responses: {
    200: { description: 'A page of applications', schema: InvestmentApplicationList },
    400: error('VALIDATION_ERROR'),
    ...forbidden('merchant.investments.read'),
  },
});

export const submitInvestmentApplication = defineEndpoint({
  id: 'submitInvestmentApplication',
  method: 'post',
  path: '/v1/merchant/customers/{customerId}/investment-applications',
  authorization: permission('merchant.investments.apply', 'branch'),
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'Submit a customer’s investment application; the return shown is a preview',
  request: {
    params: customerParams,
    headers: IdempotencyKeyHeader,
    body: SubmitInvestmentApplicationRequest,
  },
  responses: {
    201: { description: 'The application, with a preview of the return', schema: InvestmentApplication },
    400: error('VALIDATION_ERROR'),
    ...forbidden('merchant.investments.apply'),
    404: error('NOT_FOUND — no such customer (in your branch) or product in this business'),
    409: error(
      'APPLICATION_WAITING — the customer already has one waiting; IDEMPOTENCY_KEY_REUSED; INVALID_LIFECYCLE_TRANSITION — the customer is not active',
    ),
    422: error('INVALID_AMOUNT — outside the product’s limits; PRODUCT_ARCHIVED'),
  },
});

export const getInvestmentApplication = defineEndpoint({
  id: 'getInvestmentApplication',
  method: 'get',
  path: '/v1/merchant/investment-applications/{investmentApplicationId}',
  authorization: permission('merchant.investments.read', 'branch'),
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'An application with a preview of its return',
  request: { params: applicationParams },
  responses: {
    200: { description: 'The application', schema: InvestmentApplication },
    ...forbidden('merchant.investments.read'),
    ...applicationNotFound,
  },
});

export const decideInvestmentApplication = defineEndpoint({
  id: 'decideInvestmentApplication',
  method: 'post',
  path: '/v1/merchant/investment-applications/{investmentApplicationId}/decision',
  authorization: permission('merchant.investments.approve', 'branch'),
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'Approve or reject an application someone else submitted; no money moves',
  request: { params: applicationParams, body: InvestmentDecisionRequest },
  responses: {
    200: { description: 'The application', schema: InvestmentApplication },
    400: error('VALIDATION_ERROR'),
    403: error(
      'FORBIDDEN — the caller does not hold merchant.investments.approve; SELF_APPROVAL_REFUSED — the caller submitted it',
    ),
    ...applicationNotFound,
    409: error('INVALID_LIFECYCLE_TRANSITION — not waiting, or the customer is not active'),
  },
});

export const cancelInvestmentApplication = defineEndpoint({
  id: 'cancelInvestmentApplication',
  method: 'post',
  path: '/v1/merchant/investment-applications/{investmentApplicationId}/cancellation',
  authorization: permission('merchant.investments.apply', 'branch'),
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'Withdraw a waiting application',
  request: { params: applicationParams, body: InvestmentWithdrawalRequest },
  responses: {
    200: { description: 'The application', schema: InvestmentApplication },
    400: error('VALIDATION_ERROR'),
    ...forbidden('merchant.investments.apply'),
    ...applicationNotFound,
    409: error('INVALID_LIFECYCLE_TRANSITION — not waiting'),
  },
});
