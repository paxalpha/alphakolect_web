import { z } from 'zod';
import { AmountMinor, ErrorResponse, Id, IdempotencyKeyHeader, Money, PageQuery } from '../primitives.js';
import { defineEndpoint } from '../registry.js';
import { Timestamp } from './merchant.js';

// Payments (P9; docs/architecture/P9_IMPLEMENTATION_PLAN.md; the owner's answers of 2026-10-26,
// docs/business/P9_OWNER_PAYMENTS.md). Three audiences:
//   /v1/merchant/wallet — the business: its Live wallet, the money received, and recording what it was for (Q1).
//   /v1/platform/payments, /v1/platform/wallet — AlphaKolect's team: every wallet, money we have no record of (Q4),
//     differences found by reconciliation (Q5), and the Platform Live wallet (Q6). Each page of a platform list is
//     recorded in the activity record.
//   /v1/webhooks/paystack — Paystack's notifications: stored, answered, and acted on only after the worker has
//     confirmed the transaction with Paystack. A notification whose signature does not check is refused and not stored; a genuine one is still only a lead.

const error = (description: string) => ({ description, schema: ErrorResponse });
const rateLimited = {
  ...error('RATE_LIMITED'),
  headers: z.object({ 'retry-after': z.string().meta({ description: 'Seconds to wait' }) }),
};

/** The payments error codes (§17 envelope `error.code`). */
export const PAYMENTS_UNAVAILABLE = 'PAYMENTS_UNAVAILABLE';
export const PAYMENT_ERROR_CODES = [PAYMENTS_UNAVAILABLE] as const;
export type PaymentErrorCode = (typeof PAYMENT_ERROR_CODES)[number];

/** Every payment operation can answer this: payments are switched off on the installation (nothing was done). */
const paymentsUnavailable = error('PAYMENTS_UNAVAILABLE — payments are switched off on this installation');

export const LiveWallet = z
  .object({
    /** 'none' until the business's wallet has been requested, moments after its email is confirmed (BR-2.3). */
    status: z.enum(['none', 'provisioning', 'active', 'failed', 'closed']),
    accountNumber: z.string().nullable(),
    accountName: z.string().nullable(),
    bankName: z.string().nullable(),
    balance: Money,
    /** Money received that the business has not yet recorded the purpose of (Q1). */
    toClassify: Money,
    activatedAt: Timestamp.nullable(),
  })
  .meta({ id: 'LiveWallet', description: 'The business’s Live wallet: its bank virtual account' });
export type LiveWallet = z.infer<typeof LiveWallet>;

export const WalletReceipt = z
  .object({
    receiptId: Id,
    amount: Money,
    receivedAt: Timestamp.nullable(),
    classifiedAccountId: Id.nullable(),
    classifiedNote: z.string().nullable(),
    classifiedAt: Timestamp.nullable(),
    createdAt: Timestamp,
  })
  .meta({ id: 'WalletReceipt', description: 'Money received in the Live wallet' });
export type WalletReceipt = z.infer<typeof WalletReceipt>;

export const WalletReceiptList = z
  .object({ items: z.array(WalletReceipt), nextCursor: z.string().nullable() })
  .meta({ id: 'WalletReceiptList', description: 'Oldest first' });
export type WalletReceiptList = z.infer<typeof WalletReceiptList>;

export const WalletReceiptQuery = PageQuery.extend({
  /** "true" or "false": only those classified, or not yet. */
  classified: z.enum(['true', 'false']).optional(),
});
export type WalletReceiptQuery = z.infer<typeof WalletReceiptQuery>;

export const ClassifyReceiptRequest = z
  .object({
    /** One of the business's own accounts: not a customer's or an agent's. */
    accountId: Id,
    note: z.string().trim().min(1).max(300).optional(),
  })
  .meta({ id: 'ClassifyReceiptRequest' });
export type ClassifyReceiptRequest = z.infer<typeof ClassifyReceiptRequest>;

export const PlatformWallet = z
  .object({
    walletId: Id,
    ownerKind: z.enum(['merchant', 'platform', 'customer']),
    merchantId: Id.nullable(),
    merchantName: z.string().nullable(),
    status: z.enum(['provisioning', 'active', 'failed', 'closed']),
    accountNumber: z.string().nullable(),
    bankName: z.string().nullable(),
    attempts: z.number().int(),
    lastError: z.string().nullable(),
    /** The balance of the account it mirrors in the books; null for a customer's (OPEN-12). */
    books: Money.nullable(),
    createdAt: Timestamp,
  })
  .meta({ id: 'PlatformWallet', description: 'A Live wallet, as AlphaKolect’s team sees it' });
export type PlatformWallet = z.infer<typeof PlatformWallet>;
export const PlatformWalletList = z
  .object({ items: z.array(PlatformWallet), nextCursor: z.string().nullable() })
  .meta({ id: 'PlatformWalletList', description: 'Newest first' });
export type PlatformWalletList = z.infer<typeof PlatformWalletList>;

export const UnmatchedTransaction = z
  .object({
    transactionId: Id,
    provider: z.string(),
    providerTxId: z.string(),
    accountNumber: z.string().nullable(),
    amount: Money,
    providerStatus: z.enum(['successful', 'failed', 'reversed']),
    /** 'unmatched': nobody's books hold it. 'review': Paystack later said something that contradicts the record. */
    matched: z.enum(['unmatched', 'review']),
    merchantId: Id.nullable(),
    occurredAt: Timestamp.nullable(),
    confirmedAt: Timestamp,
  })
  .meta({ id: 'UnmatchedTransaction', description: 'A provider transaction waiting for a person' });
export type UnmatchedTransaction = z.infer<typeof UnmatchedTransaction>;
export const UnmatchedTransactionList = z
  .object({ items: z.array(UnmatchedTransaction), nextCursor: z.string().nullable() })
  .meta({ id: 'UnmatchedTransactionList', description: 'Newest first' });
export type UnmatchedTransactionList = z.infer<typeof UnmatchedTransactionList>;

export const ResolveUnmatchedRequest = z
  .object({
    resolution: z.enum(['credited', 'returned', 'dismissed']),
    /** The business's wallet to credit: required for 'credited'. */
    walletId: Id.optional(),
    note: z.string().trim().min(1).max(500),
  })
  .refine((v) => (v.resolution === 'credited') === (v.walletId !== undefined), {
    message: 'a wallet exactly when crediting',
    path: ['walletId'],
  })
  .meta({ id: 'ResolveUnmatchedRequest' });
export type ResolveUnmatchedRequest = z.infer<typeof ResolveUnmatchedRequest>;

export const ResolvedTransaction = z
  .object({
    transactionId: Id,
    resolution: z.enum(['credited', 'returned', 'dismissed']),
    merchantId: Id.nullable(),
    resolvedAt: Timestamp,
  })
  .meta({ id: 'ResolvedTransaction' });
export type ResolvedTransaction = z.infer<typeof ResolvedTransaction>;

export const ReconciliationFinding = z
  .object({
    findingId: Id,
    scope: z.enum(['wallet', 'pooled', 'event']),
    walletId: Id.nullable(),
    merchantId: Id.nullable(),
    provider: Money,
    books: Money,
    status: z.enum(['open', 'resolved']),
    foundAt: Timestamp,
    lastSeenAt: Timestamp,
    resolutionNote: z.string().nullable(),
    resolvedAt: Timestamp.nullable(),
  })
  .meta({ id: 'ReconciliationFinding', description: 'A difference between the books and Paystack' });
export type ReconciliationFinding = z.infer<typeof ReconciliationFinding>;
export const ReconciliationFindingList = z
  .object({ items: z.array(ReconciliationFinding), nextCursor: z.string().nullable() })
  .meta({ id: 'ReconciliationFindingList', description: 'Newest first' });
export type ReconciliationFindingList = z.infer<typeof ReconciliationFindingList>;

export const FindingListQuery = PageQuery.extend({
  /** "open" (the default) or "all". */
  status: z.enum(['open', 'all']).default('open'),
});
export type FindingListQuery = z.infer<typeof FindingListQuery>;

export const ResolveFindingRequest = z
  .object({ note: z.string().trim().min(1).max(500) })
  .meta({ id: 'ResolveFindingRequest' });
export type ResolveFindingRequest = z.infer<typeof ResolveFindingRequest>;

export const ResolvedFinding = z
  .object({ findingId: Id, resolutionNote: z.string(), resolvedAt: Timestamp })
  .meta({ id: 'ResolvedFinding' });
export type ResolvedFinding = z.infer<typeof ResolvedFinding>;

export const PlatformWalletRequested = z
  .object({
    walletId: Id,
    status: z.enum(['provisioning', 'active', 'failed', 'closed']),
    createdAt: Timestamp,
  })
  .meta({ id: 'PlatformWalletRequested', description: 'The worker creates the account at Paystack' });
export type PlatformWalletRequested = z.infer<typeof PlatformWalletRequested>;

const merchantPermission = (permission: 'merchant.wallet.read' | 'merchant.wallet.classify') =>
  ({ class: 'permission', permission, branchScope: 'merchant_wide' }) as const;
const platformPermission = (
  permission: 'platform.payments.read' | 'platform.payments.resolve' | 'platform.wallet.create',
) => ({ class: 'permission', permission, branchScope: 'merchant_wide' }) as const;
const forbidden = (permission: string) => ({
  403: error(`FORBIDDEN — the caller does not hold ${permission}`),
});
const pageRefused = {
  400: error('VALIDATION_ERROR; INVALID_CURSOR — not a cursor of this list'),
  ...forbidden('platform.payments.read'),
};

export const TestCheckoutRequest = z.strictObject({
  amountMinor: AmountMinor.refine(
    (value) => /^[1-9][0-9]{0,13}$/.test(value) && BigInt(value) <= 10_000_000_000_000n,
    'must be a positive amount within the supported range',
  ),
});
export type TestCheckoutRequest = z.infer<typeof TestCheckoutRequest>;

export const TestCheckoutIntent = z.object({
  id: Id,
  reference: Id,
  amount: Money,
  status: z.enum(['unconfirmed', 'pending', 'successful', 'abandoned', 'failed', 'reversed']),
  authorizationUrl: z.url().nullable(),
  feeMinor: AmountMinor.nullable(),
});
export type TestCheckoutIntent = z.infer<typeof TestCheckoutIntent>;

export const runTestCheckout = defineEndpoint({
  id: 'runTestCheckout',
  method: 'post',
  path: '/v1/merchant/payments/test-checkout',
  authorization: { class: 'permission', permission: 'merchant.checkout.test', branchScope: 'merchant_wide' },
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'Start a sandbox checkout or verify the same intent by retrying with the original key and amount',
  request: { headers: IdempotencyKeyHeader, body: TestCheckoutRequest },
  responses: {
    200: {
      description: 'Current test checkout evidence, including an unconfirmed outcome',
      schema: TestCheckoutIntent,
    },
    400: error('VALIDATION_ERROR'),
    ...forbidden('merchant.checkout.test'),
    404: error('NOT_FOUND'),
    409: error('IDEMPOTENCY_KEY_REUSED'),
    503: paymentsUnavailable,
  },
});

export const TestRefundRequest = TestCheckoutRequest.extend({ reason: z.string().trim().min(1).max(500) });
export type TestRefundRequest = z.infer<typeof TestRefundRequest>;

export const TestRefund = z.object({
  id: Id,
  checkoutId: Id,
  reference: z.string(),
  amount: Money,
  reason: z.string(),
  status: z.enum([
    'requested',
    'dispatching',
    'submitted',
    'pending',
    'processing',
    'needs-attention',
    'failed',
    'processed',
  ]),
  accountingStatus: z.enum(['none', 'pending', 'posted']),
  reconciliation: z.enum(['pending', 'needs-review', 'complete']),
});
export type TestRefund = z.infer<typeof TestRefund>;

const TestRefundPageQuery = z.object({
  before: Id.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type TestRefundPageQuery = z.infer<typeof TestRefundPageQuery>;
const TestRefundPage = z.object({ items: z.array(TestRefund), nextBefore: Id.nullable() });
const testRefundAccess = {
  authorization: { class: 'permission', permission: 'merchant.checkout.test', branchScope: 'merchant_wide' },
  audience: 'merchant',
  security: ['cookieSession'],
} as const;
const checkoutRefundsPath = '/v1/merchant/payments/test-checkouts/{checkoutId}/refunds';
const checkoutRefundsParams = z.object({ checkoutId: Id });
const testRefundResponses = {
  200: { description: 'Current sandbox refund', schema: TestRefund },
  400: error('VALIDATION_ERROR; INVALID_REQUEST'),
  ...forbidden('merchant.checkout.test'),
  404: error('NOT_FOUND'),
  503: paymentsUnavailable,
};

export const requestTestRefund = defineEndpoint({
  ...testRefundAccess,
  id: 'requestTestRefund',
  method: 'post',
  path: checkoutRefundsPath,
  summary: 'Request a sandbox refund or recover the existing request with its original key',
  request: { params: checkoutRefundsParams, headers: IdempotencyKeyHeader, body: TestRefundRequest },
  responses: { ...testRefundResponses, 409: error('CONFLICT; IDEMPOTENCY_KEY_REUSED') },
});

export const listTestRefunds = defineEndpoint({
  ...testRefundAccess,
  id: 'listTestRefunds',
  method: 'get',
  path: checkoutRefundsPath,
  summary: 'List sandbox refunds for the owner’s checkout',
  request: { params: checkoutRefundsParams, query: TestRefundPageQuery },
  responses: { ...testRefundResponses, 200: { description: 'Refund page', schema: TestRefundPage } },
});

export const getTestRefund = defineEndpoint({
  ...testRefundAccess,
  id: 'getTestRefund',
  method: 'get',
  path: '/v1/merchant/payments/test-refunds/{refundId}',
  summary: 'Read the stored outcome of a sandbox refund',
  request: { params: z.object({ refundId: Id }) },
  responses: testRefundResponses,
});

export const getMerchantWallet = defineEndpoint({
  id: 'getMerchantWallet',
  method: 'get',
  path: '/v1/merchant/wallet',
  authorization: merchantPermission('merchant.wallet.read'),
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'The business’s Live wallet: its account number, balance and the money still to classify',
  responses: {
    503: paymentsUnavailable,
    200: { description: 'The wallet', schema: LiveWallet },
    ...forbidden('merchant.wallet.read'),
  },
});

export const listWalletReceipts = defineEndpoint({
  id: 'listWalletReceipts',
  method: 'get',
  path: '/v1/merchant/wallet/receipts',
  authorization: merchantPermission('merchant.wallet.read'),
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'The money received in the Live wallet',
  request: { query: WalletReceiptQuery },
  responses: {
    503: paymentsUnavailable,
    200: { description: 'One page of receipts', schema: WalletReceiptList },
    400: error('VALIDATION_ERROR; INVALID_CURSOR'),
    ...forbidden('merchant.wallet.read'),
  },
});

export const classifyWalletReceipt = defineEndpoint({
  id: 'classifyWalletReceipt',
  method: 'post',
  path: '/v1/merchant/wallet/receipts/{receiptId}/classification',
  authorization: merchantPermission('merchant.wallet.classify'),
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'Record what money received was for (moved from "to classify" to the account chosen)',
  request: { params: z.object({ receiptId: Id }), body: ClassifyReceiptRequest },
  responses: {
    503: paymentsUnavailable,
    200: { description: 'The receipt', schema: WalletReceipt },
    400: error('VALIDATION_ERROR'),
    ...forbidden('merchant.wallet.classify'),
    404: error('NOT_FOUND — no such receipt in this business'),
    409: error('ALREADY_CLASSIFIED'),
    422: error('INVALID_ACCOUNT — not one of the business’s own active accounts'),
  },
});

export const listPlatformWallets = defineEndpoint({
  id: 'listPlatformWallets',
  method: 'get',
  path: '/v1/platform/payments/wallets',
  authorization: platformPermission('platform.payments.read'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Every Live wallet, newest first (each page is recorded in the activity record)',
  request: { query: PageQuery },
  responses: {
    503: paymentsUnavailable,
    200: { description: 'One page of wallets', schema: PlatformWalletList },
    ...pageRefused,
  },
});

export const listPlatformUnmatched = defineEndpoint({
  id: 'listPlatformUnmatched',
  method: 'get',
  path: '/v1/platform/payments/unmatched',
  authorization: platformPermission('platform.payments.read'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Money we have no record of, and transactions under review (each page is recorded)',
  request: { query: PageQuery },
  responses: {
    503: paymentsUnavailable,
    200: { description: 'One page', schema: UnmatchedTransactionList },
    ...pageRefused,
  },
});

export const listPlatformFindings = defineEndpoint({
  id: 'listPlatformFindings',
  method: 'get',
  path: '/v1/platform/payments/findings',
  authorization: platformPermission('platform.payments.read'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Differences between the books and Paystack (each page is recorded)',
  request: { query: FindingListQuery },
  responses: {
    503: paymentsUnavailable,
    200: { description: 'One page', schema: ReconciliationFindingList },
    ...pageRefused,
  },
});

export const resolveUnmatchedTransaction = defineEndpoint({
  id: 'resolveUnmatchedTransaction',
  method: 'post',
  path: '/v1/platform/payments/unmatched/{transactionId}/resolution',
  authorization: platformPermission('platform.payments.resolve'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Credit money we had no record of to a business, or note that it was returned or dismissed',
  request: { params: z.object({ transactionId: Id }), body: ResolveUnmatchedRequest },
  responses: {
    503: paymentsUnavailable,
    200: { description: 'Resolved', schema: ResolvedTransaction },
    400: error('VALIDATION_ERROR'),
    ...forbidden('platform.payments.resolve'),
    404: error('NOT_FOUND'),
    409: error('INVALID_LIFECYCLE_TRANSITION — already resolved, or it cannot be credited'),
    422: error('INVALID_WALLET — not an active business wallet'),
  },
});

export const resolveReconciliationFinding = defineEndpoint({
  id: 'resolveReconciliationFinding',
  method: 'post',
  path: '/v1/platform/payments/findings/{findingId}/resolution',
  authorization: platformPermission('platform.payments.resolve'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Close a difference that has been understood, with a note',
  request: { params: z.object({ findingId: Id }), body: ResolveFindingRequest },
  responses: {
    503: paymentsUnavailable,
    200: { description: 'Resolved', schema: ResolvedFinding },
    400: error('VALIDATION_ERROR'),
    ...forbidden('platform.payments.resolve'),
    404: error('NOT_FOUND'),
    409: error('INVALID_LIFECYCLE_TRANSITION — already resolved'),
  },
});

export const createPlatformWallet = defineEndpoint({
  id: 'createPlatformWallet',
  method: 'post',
  path: '/v1/platform/wallet',
  authorization: platformPermission('platform.wallet.create'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Request AlphaKolect’s Platform Live wallet, once (the super admin only)',
  responses: {
    503: paymentsUnavailable,
    201: { description: 'Requested', schema: PlatformWalletRequested },
    ...forbidden('platform.wallet.create'),
    409: error('ALREADY_EXISTS'),
  },
});

const PlatformRefundTime = z.iso.datetime({ offset: true });
const PlatformTestRefund = TestRefund.extend({
  merchantId: Id,
  actorIdentityId: Id,
  captureAmount: Money,
  captureStatus: TestCheckoutIntent.shape.status,
  createdAt: PlatformRefundTime,
  providerRefundId: z.string().nullable(),
  providerUpdatedAt: PlatformRefundTime.nullable(),
  lookupAttempts: z.number().int().min(0).max(12),
  reservationStatus: z.enum(['held', 'released', 'release-conflict']),
  lastLookupResult: z.string().nullable(),
  nextLookupAt: PlatformRefundTime.nullable(),
});
const refundEvent = z.object({ id: Id, at: PlatformRefundTime });
const PlatformRefundEvent = z.discriminatedUnion('kind', [
  refundEvent.extend({
    kind: z.literal('state'),
    status: TestRefund.shape.status,
    version: z.number().int(),
    providerUpdatedAt: PlatformRefundTime.nullable(),
    actorIdentityId: Id.nullable(),
  }),
  refundEvent.extend({
    kind: z.literal('notification'),
    eventType: z.string(),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    scheduledLookup: z.boolean(),
  }),
  refundEvent.extend({ kind: z.literal('requeue'), actorIdentityId: Id, note: z.string() }),
  refundEvent.extend({
    kind: z.literal('release-proposal'),
    caseReference: z.string(),
    evidenceDigest: z.string(),
    providerRefundId: z.string(),
    providerUpdatedAt: PlatformRefundTime,
    actorIdentityId: Id,
    reason: z.string(),
  }),
  refundEvent.extend({
    kind: z.literal('release-approved'),
    confirmationId: Id,
    actorIdentityId: Id,
    reason: z.string(),
  }),
  refundEvent.extend({
    kind: z.literal('release-conflict'),
    status: TestRefund.shape.status,
    providerRefundId: z.string(),
    providerUpdatedAt: PlatformRefundTime,
  }),
]);
export const PlatformTestRefundPage = z.object({
  items: z.array(PlatformTestRefund),
  nextBefore: Id.nullable(),
});
export const PlatformTestRefundDetail = z.object({
  refund: PlatformTestRefund,
  events: z.array(PlatformRefundEvent),
  nextBefore: Id.nullable(),
});
const platformRefundRead = {
  authorization: platformPermission('platform.payments.read'),
  audience: 'platform',
  security: ['cookieSession'],
  method: 'get',
} as const;
const platformRefundReadErrors = {
  400: error('VALIDATION_ERROR'),
  ...forbidden('platform.payments.read'),
  503: paymentsUnavailable,
};
export const listPlatformTestRefunds = defineEndpoint({
  ...platformRefundRead,
  id: 'listPlatformTestRefunds',
  path: '/v1/platform/payments/test-refunds',
  summary: 'List stored sandbox refunds across businesses for investigation',
  request: { query: TestRefundPageQuery },
  responses: {
    ...platformRefundReadErrors,
    200: { description: 'One page', schema: PlatformTestRefundPage },
  },
});
export const getPlatformTestRefund = defineEndpoint({
  ...platformRefundRead,
  id: 'getPlatformTestRefund',
  path: '/v1/platform/payments/test-refunds/{refundId}',
  summary: 'Inspect a sandbox refund and one page of its investigation timeline',
  request: { params: z.object({ refundId: Id }), query: TestRefundPageQuery },
  responses: {
    ...platformRefundReadErrors,
    404: error('NOT_FOUND'),
    200: { description: 'Refund and timeline page', schema: PlatformTestRefundDetail },
  },
});

const refundFinalityReview = ResolveFindingRequest.extend({
  evidenceDigest: z.string().regex(/^[a-f0-9]{64}$/),
});
const refundFinalityProposal = refundFinalityReview.extend({
  caseReference: z.string().regex(/^[a-zA-Z0-9_-]{6,80}$/),
  providerRefundId: z
    .string()
    .regex(/^[1-9][0-9]{0,18}$/)
    .refine((value) => value.length < 19 || value <= '9223372036854775807'),
});
export type RefundFinalityReview = z.infer<typeof refundFinalityReview>;
export type RefundFinalityProposal = z.infer<typeof refundFinalityProposal>;
const refundFinalityAccess = {
  method: 'post',
  authorization: platformPermission('platform.payments.resolve'),
  audience: 'platform',
  security: ['cookieSession'],
  responses: {
    200: { description: 'Finality receipt', schema: z.object({ confirmationId: Id, released: z.boolean() }) },
    400: error('VALIDATION_ERROR'),
    ...forbidden('platform.payments.resolve'),
    404: error('NOT_FOUND'),
    409: error('CONFLICT; IDEMPOTENCY_KEY_REUSED'),
    503: paymentsUnavailable,
  },
} as const;
export const proposeTestRefundFinality = defineEndpoint({
  ...refundFinalityAccess,
  id: 'proposeTestRefundFinality',
  path: '/v1/platform/payments/test-refunds/{refundId}/finality',
  summary: 'Record a written Paystack finality confirmation for independent verification',
  request: {
    params: z.object({ refundId: Id }),
    headers: IdempotencyKeyHeader,
    body: refundFinalityProposal,
  },
});
export const verifyTestRefundFinality = defineEndpoint({
  ...refundFinalityAccess,
  id: 'verifyTestRefundFinality',
  path: '/v1/platform/payments/test-refunds/{refundId}/finality/{confirmationId}/verify',
  summary: 'Independently attest to the same evidence and release the failed sandbox reservation',
  request: {
    params: z.object({ refundId: Id, confirmationId: Id }),
    headers: IdempotencyKeyHeader,
    body: refundFinalityReview,
  },
});

export const requeueTestRefund = defineEndpoint({
  id: 'requeueTestRefund',
  method: 'post',
  path: '/v1/platform/payments/test-refunds/{refundId}/requeue',
  authorization: platformPermission('platform.payments.resolve'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Requeue an exhausted sandbox refund lookup',
  request: { params: z.object({ refundId: Id }), headers: IdempotencyKeyHeader, body: ResolveFindingRequest },
  responses: {
    200: { description: 'Lookup requeued', schema: z.object({ refundId: Id, requeued: z.literal(true) }) },
    400: error('VALIDATION_ERROR'),
    ...forbidden('platform.payments.resolve'),
    404: error('NOT_FOUND'),
    409: error('INVALID_LIFECYCLE_TRANSITION; IDEMPOTENCY_KEY_REUSED'),
    503: paymentsUnavailable,
  },
});

export const receiveTestRefundWebhook = defineEndpoint({
  id: 'receiveTestRefundWebhook',
  method: 'post',
  path: '/v1/webhooks/paystack/test-refunds',
  authorization: { class: 'public' },
  audience: 'public',
  summary: 'Record a signed sandbox refund notification and schedule a provider lookup',
  request: { body: z.looseObject({}) },
  responses: {
    200: { description: 'Received', schema: z.object({ received: z.literal(true) }) },
    400: error('VALIDATION_ERROR'),
    401: error('UNAUTHENTICATED'),
    413: error('PAYLOAD_TOO_LARGE'),
    429: rateLimited,
    503: paymentsUnavailable,
  },
});

export const receivePaystackEvent = defineEndpoint({
  id: 'receivePaystackEvent',
  method: 'post',
  path: '/v1/webhooks/paystack',
  authorization: { class: 'public' },
  audience: 'public',
  summary: 'Paystack’s notifications: stored, then confirmed with Paystack before anything is done',
  request: { body: z.looseObject({}).meta({ id: 'ProviderEventBody' }) },
  responses: {
    503: paymentsUnavailable,
    200: { description: 'Stored', schema: z.object({ received: z.literal(true) }) },
    400: error('VALIDATION_ERROR'),
    401: error('UNAUTHENTICATED'),
    413: error('PAYLOAD_TOO_LARGE'),
    429: rateLimited,
  },
});
