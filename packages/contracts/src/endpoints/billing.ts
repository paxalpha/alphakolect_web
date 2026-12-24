import { z } from 'zod';
import { AmountMinor, ErrorResponse, Id, Money, PageQuery } from '../primitives.js';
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
  billingOn: LedgerDate,
  periodEnd: LedgerDate,
  agentsCounted: z.number().int(),
  amount: Money,
  status: InvoiceStatus,
  issuedAt: Timestamp,
};

export const Invoice = z.object(invoiceFields).meta({ id: 'Invoice', description: 'A subscription invoice' });
export type Invoice = z.infer<typeof Invoice>;
export const InvoiceList = z
  .object({ items: z.array(Invoice), nextCursor: z.string().nullable() })
  .meta({ id: 'InvoiceList', description: 'Newest first' });
export type InvoiceList = z.infer<typeof InvoiceList>;

export const PlatformInvoice = z
  .object({ ...invoiceFields, merchantId: Id, merchantName: z.string() })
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
    | 'platform.billing.manage',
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
