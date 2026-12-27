import { z } from 'zod';
import { AmountMinor, ErrorResponse, Id, IdempotencyKeyHeader, Money, PageQuery } from '../primitives.js';
import { defineEndpoint } from '../registry.js';
import { LedgerDate } from './ledger.js';
import { Timestamp } from './merchant.js';

// Billing by hand (P10 slice 1; docs/architecture/P10_IMPLEMENTATION_PLAN.md). Payments are made outside the system and
// recorded by people; nothing here charges a card or a wallet, and nothing posts to the ledger.
//   /v1/merchant/subscription — the business: its trial, next billing date, amount owed and invoices.
//   /v1/platform/billing — AlphaKolect's team: prices, subscriptions and invoices. Each page of the subscription and
//     invoice lists is recorded in the activity record.

const error = (description: string) => ({ description, schema: ErrorResponse });

export const SubscriptionStatus = z.enum(['trial', 'active', 'suspended', 'cancelled']);
export const InvoiceStatus = z.enum(['issued', 'paid', 'void']);

export const MerchantSubscription = z
  .object({
    /** null until AlphaKolect has started the business's subscription. */
    subscription: z
      .object({
        status: SubscriptionStatus,
        trialEndsOn: LedgerDate,
        nextInvoiceOn: LedgerDate,
        /** The total of the invoices issued and not paid. */
        owed: Money,
      })
      .nullable(),
  })
  .meta({ id: 'MerchantSubscription', description: 'The business’s subscription' });
export type MerchantSubscription = z.infer<typeof MerchantSubscription>;

const invoiceFields = {
  invoiceId: Id,
  /** One series for the platform, without gaps. */
  number: z.number().int().nullable(),
  billingOn: LedgerDate,
  periodEnd: LedgerDate,
  agentsCounted: z.number().int(),
  amount: Money,
  status: InvoiceStatus,
  issuedAt: Timestamp,
  /** While it is to be paid: the last day to pay it. Null until the notice of it is shown to an owner. */
  lastPayOn: LedgerDate.nullable(),
};

export const Invoice = z.object(invoiceFields).meta({ id: 'Invoice', description: 'A subscription invoice' });
export type Invoice = z.infer<typeof Invoice>;
export const InvoiceList = z
  .object({ items: z.array(Invoice), nextCursor: z.string().nullable() })
  .meta({ id: 'InvoiceList', description: 'Newest first' });
export type InvoiceList = z.infer<typeof InvoiceList>;

export const PlatformInvoice = z
  .object({
    ...invoiceFields,
    merchantId: Id,
    merchantName: z.string(),
    /** While it is to be paid: what became of its notice. Shown means in the owner's app, not read. */
    ownerNotice: z.enum(['waiting', 'shown', 'nobody', 'failed']).nullable(),
  })
  .meta({ id: 'PlatformInvoice' });
export const PlatformInvoiceList = z
  .object({ items: z.array(PlatformInvoice), nextCursor: z.string().nullable() })
  .meta({ id: 'PlatformInvoiceList', description: 'Newest first' });
export type PlatformInvoiceList = z.infer<typeof PlatformInvoiceList>;

export const UnbilledDate = z
  .object({
    periodId: Id,
    merchantId: Id,
    merchantName: z.string(),
    billingOn: LedgerDate,
    reason: z.enum(['deactivated', 'awaiting_price']),
  })
  .meta({ id: 'UnbilledDate', description: 'A billing date that gave no invoice, and why' });
export const UnbilledDateList = z
  .object({ items: z.array(UnbilledDate), nextCursor: z.string().nullable() })
  .meta({ id: 'UnbilledDateList', description: 'Newest first' });
export type UnbilledDateList = z.infer<typeof UnbilledDateList>;

export const PlatformSubscription = z
  .object({
    subscriptionId: Id,
    merchantId: Id,
    merchantName: z.string(),
    status: SubscriptionStatus,
    trialEndsOn: LedgerDate,
    nextInvoiceOn: LedgerDate,
    customPrice: Money.nullable(),
    owed: Money,
    startedAt: Timestamp,
  })
  .meta({ id: 'PlatformSubscription' });
export const PlatformSubscriptionList = z
  .object({ items: z.array(PlatformSubscription), nextCursor: z.string().nullable() })
  .meta({ id: 'PlatformSubscriptionList', description: 'Newest first' });
export type PlatformSubscriptionList = z.infer<typeof PlatformSubscriptionList>;

export const BillingPlan = z
  .object({
    planId: Id,
    minAgents: z.number().int(),
    maxAgents: z.number().int(),
    price: Money,
    effectiveFrom: LedgerDate,
  })
  .meta({ id: 'BillingPlan', description: 'The monthly price of a band of agents from a date' });
export const BillingPlanList = z
  .object({ items: z.array(BillingPlan) })
  .meta({ id: 'BillingPlanList', description: 'Latest date first' });
export type BillingPlanList = z.infer<typeof BillingPlanList>;

const PositiveAmount = AmountMinor.refine((v) => v !== '0', 'must be more than zero');

export const CreatePriceRequest = z
  .object({
    minAgents: z.number().int().min(1).max(20),
    maxAgents: z.number().int().min(1).max(20),
    priceMinor: PositiveAmount,
    /** At least 30 days from today (BR-12.2). */
    effectiveFrom: LedgerDate,
  })
  .refine((v) => v.maxAgents >= v.minAgents, { message: 'not below minAgents', path: ['maxAgents'] })
  .meta({ id: 'CreatePriceRequest' });
export type CreatePriceRequest = z.infer<typeof CreatePriceRequest>;
export const CreatedPrice = z.object({ planId: Id }).meta({ id: 'CreatedPrice' });

export const StartSubscriptionRequest = z.object({ merchantId: Id }).meta({ id: 'StartSubscriptionRequest' });
export type StartSubscriptionRequest = z.infer<typeof StartSubscriptionRequest>;
export const StartedSubscription = z.object({ subscriptionId: Id }).meta({ id: 'StartedSubscription' });

export const CustomPriceRequest = z.object({ priceMinor: PositiveAmount }).meta({ id: 'CustomPriceRequest' });
export type CustomPriceRequest = z.infer<typeof CustomPriceRequest>;

export const IssuedInvoices = z
  .object({
    issued: z.number().int(),
    /** Dates that were due and left unbilled, each listed with its reason. */
    unbilled: z.number().int(),
  })
  .meta({ id: 'IssuedInvoices' });

export const PaymentMethod = z.enum(['bank_transfer', 'cash']);
export const PaymentStatus = z.enum(['pending', 'confirmed', 'rejected']);

const paymentFields = {
  paymentId: Id,
  invoiceId: Id,
  billingOn: LedgerDate,
  amount: Money,
  method: PaymentMethod,
  reference: z.string(),
  status: PaymentStatus,
  rejectionReason: z.string().nullable(),
  submittedAt: Timestamp,
};
export const Payment = z
  .object(paymentFields)
  .meta({ id: 'Payment', description: 'A payment made outside the app, claimed against an invoice' });
export type Payment = z.infer<typeof Payment>;
export const PaymentList = z
  .object({ items: z.array(Payment), nextCursor: z.string().nullable() })
  .meta({ id: 'PaymentList', description: 'Newest first' });
export type PaymentList = z.infer<typeof PaymentList>;
export const PlatformPayment = z
  .object({
    ...paymentFields,
    merchantId: Id,
    merchantName: z.string(),
    /** The caller claimed it, so somebody else decides it. */
    submittedByYou: z.boolean(),
  })
  .meta({ id: 'PlatformPayment' });
export const PlatformPaymentList = z
  .object({ items: z.array(PlatformPayment), nextCursor: z.string().nullable() })
  .meta({ id: 'PlatformPaymentList', description: 'Newest first' });
export type PlatformPaymentList = z.infer<typeof PlatformPaymentList>;

export const InvoiceDocument = z
  .object({
    number: z.number().int().nullable(),
    businessName: z.string(),
    billingOn: LedgerDate,
    periodEnd: LedgerDate,
    agentsCounted: z.number().int(),
    amount: Money,
    status: InvoiceStatus,
    issuedAt: Timestamp,
    lastPayOn: LedgerDate.nullable(),
    /** The confirmed payment, and when it was confirmed (the day it was paid is not recorded); null until there is one. */
    receipt: z
      .object({ confirmedAt: Timestamp, method: z.enum(['bank_transfer', 'cash']), reference: z.string() })
      .nullable(),
  })
  .meta({ id: 'InvoiceDocument', description: 'An invoice as a business prints it' });
export type InvoiceDocument = z.infer<typeof InvoiceDocument>;

export const PriceOutlook = z
  .object({
    /** If the next invoice were made with today's agents; null without a subscription. */
    nextCharge: z
      .object({
        billingOn: LedgerDate,
        agents: z.number().int(),
        /** null while a price has still to be agreed. */
        expected: Money.nullable(),
      })
      .nullable(),
    prices: z.array(
      z.object({
        minAgents: z.number().int(),
        maxAgents: z.number().int(),
        price: Money,
        effectiveFrom: LedgerDate,
      }),
    ),
  })
  .meta({ id: 'PriceOutlook', description: 'What a business will be charged' });
export type PriceOutlook = z.infer<typeof PriceOutlook>;

export const AutomaticIssuing = z
  .object({ enabled: z.boolean() })
  .meta({ id: 'AutomaticIssuing', description: 'Whether invoices are issued as they fall due' });
export type AutomaticIssuing = z.infer<typeof AutomaticIssuing>;

export const PaymentAccount = z
  .object({
    accountName: z.string(),
    bankName: z.string(),
    accountNumber: z.string(),
    instructions: z.string(),
  })
  .meta({ id: 'PaymentAccount', description: 'Where a business pays AlphaKolect by transfer' });
export const CurrentPaymentAccount = z
  .object({
    /** null until a second person has confirmed one, and while it is hidden. */
    account: PaymentAccount.nullable(),
    /** Hidden by AlphaKolect's team: payment details are being updated. */
    updating: z.boolean(),
  })
  .meta({ id: 'CurrentPaymentAccount' });
export type CurrentPaymentAccount = z.infer<typeof CurrentPaymentAccount>;
export const PlatformPaymentAccount = z
  .object({
    account: PaymentAccount.nullable(),
    updating: z.boolean(),
    /** Waiting for a second person. */
    proposal: z
      .object({ changeId: Id, account: PaymentAccount, proposedAt: Timestamp, proposedByYou: z.boolean() })
      .nullable(),
  })
  .meta({ id: 'PlatformPaymentAccount' });
export type PlatformPaymentAccount = z.infer<typeof PlatformPaymentAccount>;
export const ProposedPaymentAccount = z.object({ changeId: Id }).meta({ id: 'ProposedPaymentAccount' });
export const ProposePaymentAccountRequest = z
  .object({
    accountName: z.string().trim().min(1).max(100),
    bankName: z.string().trim().min(1).max(100),
    accountNumber: z
      .string()
      .trim()
      .regex(/^[0-9]{10}$/, 'a ten-digit account number'),
    instructions: z.string().trim().max(500),
  })
  .meta({ id: 'ProposePaymentAccountRequest' });
export type ProposePaymentAccountRequest = z.infer<typeof ProposePaymentAccountRequest>;

export const BillingNoticeProblem = z
  .object({
    invoiceId: Id,
    merchantId: Id,
    merchantName: z.string(),
    billingOn: LedgerDate,
    amount: Money,
    problem: z.enum(['failed', 'nobody']),
    /** How many times the notice has been sent. */
    attempts: z.number().int(),
    /** It cannot be sent again until the business has an active owner. */
    hasOwner: z.boolean(),
  })
  .meta({ id: 'BillingNoticeProblem', description: 'An unpaid invoice whose owner has not been told of it' });
export const BillingNoticeProblemList = z
  .object({ items: z.array(BillingNoticeProblem), nextCursor: z.string().nullable() })
  .meta({ id: 'BillingNoticeProblemList', description: 'Newest first' });
export type BillingNoticeProblemList = z.infer<typeof BillingNoticeProblemList>;

export const InvoiceCancellationStatus = z.enum(['requested', 'confirmed', 'declined']);
export const InvoiceCancellation = z
  .object({
    cancellationId: Id,
    invoiceId: Id,
    merchantId: Id,
    merchantName: z.string(),
    billingOn: LedgerDate,
    amount: Money,
    reason: z.string(),
    status: InvoiceCancellationStatus,
    /** Where the invoice stands now: one paid since the request was made can only be declined. */
    invoiceStatus: InvoiceStatus,
    /** The caller asked, so somebody else confirms; the caller may still withdraw it. */
    requestedByYou: z.boolean(),
    requestedAt: Timestamp,
  })
  .meta({ id: 'InvoiceCancellation' });
export const InvoiceCancellationList = z
  .object({ items: z.array(InvoiceCancellation), nextCursor: z.string().nullable() })
  .meta({ id: 'InvoiceCancellationList', description: 'Newest first' });
export type InvoiceCancellationList = z.infer<typeof InvoiceCancellationList>;
export const CancelInvoiceRequest = z
  .object({ reason: z.string().trim().min(1).max(200) })
  .meta({ id: 'CancelInvoiceRequest' });
export type CancelInvoiceRequest = z.infer<typeof CancelInvoiceRequest>;
export const RequestedCancellation = z.object({ cancellationId: Id }).meta({ id: 'RequestedCancellation' });

export const PaymentClaimRequest = z
  .object({
    invoiceId: Id,
    /** The invoice's whole amount: there are no part payments. */
    amountMinor: PositiveAmount,
    method: PaymentMethod,
    /** The bank's reference or the receipt number. */
    reference: z.string().trim().min(1).max(64),
  })
  .meta({ id: 'PaymentClaimRequest' });
export type PaymentClaimRequest = z.infer<typeof PaymentClaimRequest>;
export const ClaimedPayment = z.object({ paymentId: Id }).meta({ id: 'ClaimedPayment' });
export const RejectPaymentRequest = z
  .object({ reason: z.string().trim().min(1).max(200) })
  .meta({ id: 'RejectPaymentRequest' });
export type RejectPaymentRequest = z.infer<typeof RejectPaymentRequest>;

const merchantRead = {
  class: 'permission',
  permission: 'merchant.subscription.read',
  branchScope: 'merchant_wide',
} as const;
const platform = (
  permission:
    | 'platform.billing.read'
    | 'platform.billing.prices'
    | 'platform.billing.custom_price'
    | 'platform.billing.manage'
    | 'platform.billing.record'
    | 'platform.billing.verify'
    | 'platform.billing.account',
) => ({ class: 'permission', permission, branchScope: 'merchant_wide' }) as const;
const forbidden = (permission: string) => ({
  403: error(`FORBIDDEN — the caller does not hold ${permission}`),
});
const pageRefused = (permission: string) => ({
  400: error('VALIDATION_ERROR; INVALID_CURSOR — not a cursor of this list'),
  ...forbidden(permission),
});

export const getMerchantSubscription = defineEndpoint({
  id: 'getMerchantSubscription',
  method: 'get',
  path: '/v1/merchant/subscription',
  authorization: merchantRead,
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'The business’s subscription: its trial, next billing date and amount owed',
  responses: {
    200: { description: 'The subscription', schema: MerchantSubscription },
    ...forbidden('merchant.subscription.read'),
  },
});

export const listMerchantInvoices = defineEndpoint({
  id: 'listMerchantInvoices',
  method: 'get',
  path: '/v1/merchant/subscription/invoices',
  authorization: merchantRead,
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'The business’s subscription invoices',
  request: { query: PageQuery },
  responses: {
    200: { description: 'One page of invoices', schema: InvoiceList },
    ...pageRefused('merchant.subscription.read'),
  },
});

export const listBillingPlans = defineEndpoint({
  id: 'listBillingPlans',
  method: 'get',
  path: '/v1/platform/billing/plans',
  authorization: platform('platform.billing.read'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Every price, latest date first',
  responses: {
    200: { description: 'The prices', schema: BillingPlanList },
    ...forbidden('platform.billing.read'),
  },
});

export const createBillingPrice = defineEndpoint({
  id: 'createBillingPrice',
  method: 'post',
  path: '/v1/platform/billing/plans',
  authorization: platform('platform.billing.prices'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Set a new price for a band of agents and the date it starts',
  request: { body: CreatePriceRequest },
  responses: {
    201: { description: 'Set', schema: CreatedPrice },
    400: error('VALIDATION_ERROR — including a date less than 30 days ahead'),
    ...forbidden('platform.billing.prices'),
    409: error('ALREADY_EXISTS — that band already has a price from that date'),
  },
});

export const startBillingSubscription = defineEndpoint({
  id: 'startBillingSubscription',
  method: 'post',
  path: '/v1/platform/billing/subscriptions',
  authorization: platform('platform.billing.manage'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Start a business’s subscription; its trial is counted from the day it confirmed its email',
  request: { body: StartSubscriptionRequest },
  responses: {
    201: { description: 'Started', schema: StartedSubscription },
    400: error('VALIDATION_ERROR'),
    ...forbidden('platform.billing.manage'),
    404: error('NOT_FOUND'),
    409: error(
      'ALREADY_EXISTS; INVALID_LIFECYCLE_TRANSITION — the business is deactivated or has not confirmed its email',
    ),
  },
});

export const setBillingCustomPrice = defineEndpoint({
  id: 'setBillingCustomPrice',
  method: 'put',
  path: '/v1/platform/billing/subscriptions/{merchantId}/custom-price',
  authorization: platform('platform.billing.custom_price'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Set the monthly price of a business with 21 or more agents',
  request: { params: z.object({ merchantId: Id }), body: CustomPriceRequest },
  responses: {
    204: { description: 'Set' },
    400: error('VALIDATION_ERROR'),
    ...forbidden('platform.billing.custom_price'),
    404: error('NOT_FOUND — the business has no subscription'),
  },
});

export const issueBillingInvoices = defineEndpoint({
  id: 'issueBillingInvoices',
  method: 'post',
  path: '/v1/platform/billing/invoices/issue',
  authorization: platform('platform.billing.manage'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Issue every invoice due today or earlier; repeating it issues nothing more',
  responses: {
    200: { description: 'How many dates were invoiced and how many left unbilled', schema: IssuedInvoices },
    ...forbidden('platform.billing.manage'),
  },
});

export const listBillingSubscriptions = defineEndpoint({
  id: 'listBillingSubscriptions',
  method: 'get',
  path: '/v1/platform/billing/subscriptions',
  authorization: platform('platform.billing.read'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Every subscription, newest first (each page is recorded in the activity record)',
  request: { query: PageQuery },
  responses: {
    200: { description: 'One page', schema: PlatformSubscriptionList },
    ...pageRefused('platform.billing.read'),
  },
});

export const listBillingInvoices = defineEndpoint({
  id: 'listBillingInvoices',
  method: 'get',
  path: '/v1/platform/billing/invoices',
  authorization: platform('platform.billing.read'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Every invoice, newest first (each page is recorded in the activity record)',
  request: { query: PageQuery },
  responses: {
    200: { description: 'One page', schema: PlatformInvoiceList },
    ...pageRefused('platform.billing.read'),
  },
});

export const listUnbilledDates = defineEndpoint({
  id: 'listUnbilledDates',
  method: 'get',
  path: '/v1/platform/billing/unbilled',
  authorization: platform('platform.billing.read'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Every billing date left unbilled, newest first (each page is recorded in the activity record)',
  request: { query: PageQuery },
  responses: {
    200: { description: 'One page', schema: UnbilledDateList },
    ...pageRefused('platform.billing.read'),
  },
});

const claimRefused = {
  400: error('VALIDATION_ERROR — including an amount that is not the invoice’s'),
  404: error('NOT_FOUND — no such invoice'),
  409: error(
    'ALREADY_EXISTS — a payment is already waiting; INVALID_LIFECYCLE_TRANSITION — the invoice is not to be paid; ' +
      'IDEMPOTENCY_KEY_REUSED — the key was used with another request',
  ),
};

export const submitSubscriptionPayment = defineEndpoint({
  id: 'submitSubscriptionPayment',
  method: 'post',
  path: '/v1/merchant/subscription/payments',
  authorization: {
    class: 'permission',
    permission: 'merchant.subscription.pay',
    branchScope: 'merchant_wide',
  },
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'Report a payment made for an invoice; it pays nothing until AlphaKolect confirms it',
  request: { headers: IdempotencyKeyHeader, body: PaymentClaimRequest },
  responses: {
    201: { description: 'Reported (or, for a retry, the first answer)', schema: ClaimedPayment },
    ...forbidden('merchant.subscription.pay'),
    ...claimRefused,
  },
});

export const listMerchantPayments = defineEndpoint({
  id: 'listMerchantPayments',
  method: 'get',
  path: '/v1/merchant/subscription/payments',
  authorization: merchantRead,
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'The payments reported or recorded for the business, and what was decided',
  request: { query: PageQuery },
  responses: {
    200: { description: 'One page', schema: PaymentList },
    ...pageRefused('merchant.subscription.read'),
  },
});

export const recordBillingPayment = defineEndpoint({
  id: 'recordBillingPayment',
  method: 'post',
  path: '/v1/platform/billing/payments',
  authorization: platform('platform.billing.record'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Record a payment a business made; somebody else confirms it',
  request: { headers: IdempotencyKeyHeader, body: PaymentClaimRequest },
  responses: {
    201: { description: 'Recorded (or, for a retry, the first answer)', schema: ClaimedPayment },
    ...forbidden('platform.billing.record'),
    ...claimRefused,
  },
});

export const listBillingPayments = defineEndpoint({
  id: 'listBillingPayments',
  method: 'get',
  path: '/v1/platform/billing/payments',
  authorization: platform('platform.billing.read'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Every payment, newest first (each page is recorded in the activity record)',
  request: { query: PageQuery },
  responses: {
    200: { description: 'One page', schema: PlatformPaymentList },
    ...pageRefused('platform.billing.read'),
  },
});

const paymentParams = z.object({ paymentId: Id });
const decisionRefused = {
  ...forbidden('platform.billing.verify, or the caller claimed this payment'),
  404: error('NOT_FOUND'),
  409: error(
    'INVALID_LIFECYCLE_TRANSITION — already decided; ALREADY_EXISTS — the reference paid another invoice',
  ),
};

export const confirmBillingPayment = defineEndpoint({
  id: 'confirmBillingPayment',
  method: 'post',
  path: '/v1/platform/billing/payments/{paymentId}/confirm',
  authorization: platform('platform.billing.verify'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Confirm a payment somebody else claimed: the invoice is paid',
  request: { params: paymentParams },
  responses: { 204: { description: 'Confirmed' }, ...decisionRefused },
});

export const rejectBillingPayment = defineEndpoint({
  id: 'rejectBillingPayment',
  method: 'post',
  path: '/v1/platform/billing/payments/{paymentId}/reject',
  authorization: platform('platform.billing.verify'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Reject a payment somebody else claimed, with the reason; the invoice stays owed',
  request: { params: paymentParams, body: RejectPaymentRequest },
  responses: {
    204: { description: 'Rejected' },
    400: error('VALIDATION_ERROR'),
    ...decisionRefused,
  },
});

export const requestInvoiceCancellation = defineEndpoint({
  id: 'requestInvoiceCancellation',
  method: 'post',
  path: '/v1/platform/billing/invoices/{invoiceId}/cancellations',
  authorization: platform('platform.billing.record'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Ask for an invoice issued by mistake to be cancelled; somebody else confirms it',
  request: { params: z.object({ invoiceId: Id }), body: CancelInvoiceRequest },
  responses: {
    201: { description: 'Asked (or, for a retry, the open request)', schema: RequestedCancellation },
    400: error('VALIDATION_ERROR — a reason is required'),
    ...forbidden('platform.billing.record'),
    404: error('NOT_FOUND — no such invoice'),
    409: error(
      'ALREADY_EXISTS — a cancellation is already waiting; INVALID_LIFECYCLE_TRANSITION — the invoice is paid or ' +
        'cancelled, or a payment for it is waiting',
    ),
  },
});

export const listInvoiceCancellations = defineEndpoint({
  id: 'listInvoiceCancellations',
  method: 'get',
  path: '/v1/platform/billing/cancellations',
  authorization: platform('platform.billing.read'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Every cancellation request, newest first (each page is recorded in the activity record)',
  request: { query: PageQuery },
  responses: {
    200: { description: 'One page', schema: InvoiceCancellationList },
    ...pageRefused('platform.billing.read'),
  },
});

const cancellationParams = z.object({ cancellationId: Id });
const cancellationRefused = {
  ...forbidden('platform.billing.verify, or the caller asked for this cancellation'),
  404: error('NOT_FOUND'),
  409: error('INVALID_LIFECYCLE_TRANSITION — already decided, the invoice is paid, or a payment is waiting'),
};

export const confirmInvoiceCancellation = defineEndpoint({
  id: 'confirmInvoiceCancellation',
  method: 'post',
  path: '/v1/platform/billing/cancellations/{cancellationId}/confirm',
  authorization: platform('platform.billing.verify'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Confirm a cancellation somebody else asked for: the invoice is void',
  request: { params: cancellationParams },
  responses: { 204: { description: 'Confirmed' }, ...cancellationRefused },
});

export const declineInvoiceCancellation = defineEndpoint({
  id: 'declineInvoiceCancellation',
  method: 'post',
  path: '/v1/platform/billing/cancellations/{cancellationId}/decline',
  authorization: platform('platform.billing.verify'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Decline a cancellation: the invoice stays owed',
  request: { params: cancellationParams },
  responses: { 204: { description: 'Declined' }, ...cancellationRefused },
});

export const listBillingNoticeProblems = defineEndpoint({
  id: 'listBillingNoticeProblems',
  method: 'get',
  path: '/v1/platform/billing/notice-problems',
  authorization: platform('platform.billing.read'),
  audience: 'platform',
  security: ['cookieSession'],
  summary:
    'Unpaid invoices whose notice failed or had nobody to go to, newest first (each page is recorded in the activity record)',
  request: { query: PageQuery },
  responses: {
    200: { description: 'One page', schema: BillingNoticeProblemList },
    ...pageRefused('platform.billing.read'),
  },
});

export const resendBillingNotice = defineEndpoint({
  id: 'resendBillingNotice',
  method: 'post',
  path: '/v1/platform/billing/invoices/{invoiceId}/notice-resends',
  authorization: platform('platform.billing.manage'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Send an invoice’s notice again after it failed; the seven days run from the new one',
  request: { params: z.object({ invoiceId: Id }) },
  responses: {
    204: { description: 'Sent again' },
    ...forbidden('platform.billing.manage'),
    404: error('NOT_FOUND — no such invoice'),
    409: error(
      'INVALID_LIFECYCLE_TRANSITION — the notice has not failed, the invoice is not to be paid, or there is no ' +
        'active owner',
    ),
  },
});

export const getSubscriptionPaymentAccount = defineEndpoint({
  id: 'getSubscriptionPaymentAccount',
  method: 'get',
  path: '/v1/merchant/subscription/payment-account',
  authorization: merchantRead,
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'Where to pay AlphaKolect',
  responses: {
    200: { description: 'The account, if one is set', schema: CurrentPaymentAccount },
    ...forbidden('merchant.subscription.read'),
  },
});

export const getBillingPaymentAccount = defineEndpoint({
  id: 'getBillingPaymentAccount',
  method: 'get',
  path: '/v1/platform/billing/payment-account',
  authorization: platform('platform.billing.read'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'The account businesses are told to pay, and any change waiting',
  responses: {
    200: { description: 'The account and the proposal', schema: PlatformPaymentAccount },
    ...forbidden('platform.billing.read'),
  },
});

export const proposeBillingPaymentAccount = defineEndpoint({
  id: 'proposeBillingPaymentAccount',
  method: 'post',
  path: '/v1/platform/billing/payment-account/proposals',
  authorization: platform('platform.billing.account'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Propose where businesses pay; a second person confirms it before anyone sees it',
  request: { body: ProposePaymentAccountRequest },
  responses: {
    201: { description: 'Waiting for a second person', schema: ProposedPaymentAccount },
    400: error('VALIDATION_ERROR'),
    ...forbidden('platform.billing.account'),
    409: error('INVALID_LIFECYCLE_TRANSITION — it is what is shown already'),
  },
});

export const confirmBillingPaymentAccount = defineEndpoint({
  id: 'confirmBillingPaymentAccount',
  method: 'post',
  path: '/v1/platform/billing/payment-account/proposals/{changeId}/confirm',
  authorization: platform('platform.billing.account'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Confirm an account somebody else proposed: businesses see it from now',
  request: { params: z.object({ changeId: Id }) },
  responses: {
    204: { description: 'Shown to businesses' },
    ...forbidden('platform.billing.account, or the caller proposed it'),
    409: error('INVALID_LIFECYCLE_TRANSITION — no longer waiting'),
  },
});

export const hideBillingPaymentAccount = defineEndpoint({
  id: 'hideBillingPaymentAccount',
  method: 'post',
  path: '/v1/platform/billing/payment-account/hide',
  authorization: platform('platform.billing.account'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Hide the account at once; one person is enough',
  responses: { 204: { description: 'Hidden' }, ...forbidden('platform.billing.account') },
});

export const getAutomaticIssuing = defineEndpoint({
  id: 'getAutomaticIssuing',
  method: 'get',
  path: '/v1/platform/billing/automatic-issuing',
  authorization: platform('platform.billing.read'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Whether invoices are issued as they fall due',
  responses: {
    200: { description: 'The switch', schema: AutomaticIssuing },
    ...forbidden('platform.billing.read'),
  },
});

export const setAutomaticIssuing = defineEndpoint({
  id: 'setAutomaticIssuing',
  method: 'put',
  path: '/v1/platform/billing/automatic-issuing',
  authorization: platform('platform.billing.manage'),
  audience: 'platform',
  security: ['cookieSession'],
  summary: 'Switch automatic issuing on or off; off until it is switched on',
  request: { body: AutomaticIssuing },
  responses: {
    204: { description: 'Saved' },
    400: error('VALIDATION_ERROR'),
    ...forbidden('platform.billing.manage'),
  },
});

export const getPriceOutlook = defineEndpoint({
  id: 'getPriceOutlook',
  method: 'get',
  path: '/v1/merchant/subscription/price-outlook',
  authorization: merchantRead,
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'The expected next charge and the prices by number of agents',
  responses: {
    200: { description: 'The outlook', schema: PriceOutlook },
    ...forbidden('merchant.subscription.read'),
  },
});

export const getMerchantInvoice = defineEndpoint({
  id: 'getMerchantInvoice',
  method: 'get',
  path: '/v1/merchant/subscription/invoices/{invoiceId}',
  authorization: merchantRead,
  audience: 'merchant',
  security: ['cookieSession'],
  summary: 'One invoice with its receipt, to read or print',
  request: { params: z.object({ invoiceId: Id }) },
  responses: {
    200: { description: 'The invoice', schema: InvoiceDocument },
    ...forbidden('merchant.subscription.read'),
    404: error('NOT_FOUND'),
  },
});
