import { z } from 'zod';
import { AmountMinor, ErrorResponse, Id, IdempotencyKeyHeader } from '../primitives.js';
import { defineEndpoint } from '../registry.js';
import { LedgerDate } from './ledger.js';
import { SavingsMovement } from './savings.js';

// Money owed to a removed customer. A restore can bring back money the business had already paid, or still owes, to a
// customer whose details were removed. Only for that customer, and only until nothing is held, owed or waiting: the
// owner records a payout, and approves their recorded collections. No personal details come back.

const error = (description: string) => ({ description, schema: ErrorResponse });

export const SettlementPayment = z.enum(['paid_now', 'already_paid']).meta({
  id: 'SettlementPayment',
  description:
    'already_paid: the business’s own records show it was handed over before the restore, so no cash is paid now; paid_now: it was not, and cash is paid',
});

export const SettlementPayoutRequest = z
  .object({
    wallet: z.enum(['savings', 'target']),
    amountMinor: AmountMinor.refine((v) => v !== '0', 'must be more than zero'),
    payment: SettlementPayment,
    /** The day it was handed over; given for already_paid, and only then. */
    paidOn: LedgerDate.optional(),
  })
  .refine((v) => (v.payment === 'already_paid') === (v.paidOn !== undefined), {
    message: 'paidOn is given for already_paid, and only then',
    path: ['paidOn'],
  })
  .meta({ id: 'SettlementPayoutRequest', description: 'No words are typed: only these choices are kept' });
export type SettlementPayoutRequest = z.infer<typeof SettlementPayoutRequest>;

export const CustomerSettlement = z
  .object({
    /** True while the removed customer is still owed money. */
    open: z.boolean(),
  })
  .meta({ id: 'CustomerSettlement', description: 'Whether a removed customer is still owed money' });
export type CustomerSettlement = z.infer<typeof CustomerSettlement>;

const settlement = {
  class: 'permission',
  permission: 'merchant.withdrawals.create',
  branchScope: 'branch',
} as const;
const forbidden = 'FORBIDDEN — the caller does not hold merchant.withdrawals.create';
const notFound = {
  404: error('NOT_FOUND — no such customer in this business (or in your branch)'),
};
const common = { audience: 'merchant', security: ['cookieSession'] } as const;
const customer = z.object({ customerId: Id });
const BASE = '/v1/merchant/customers/{customerId}/settlement';

export const getCustomerSettlement = defineEndpoint({
  id: 'getCustomerSettlement',
  method: 'get',
  path: BASE,
  authorization: settlement,
  ...common,
  summary: 'Whether a removed customer is still owed money',
  request: { params: customer },
  responses: {
    200: { description: 'The state', schema: CustomerSettlement },
    403: error(forbidden),
    ...notFound,
  },
});

export const createSettlementPayout = defineEndpoint({
  id: 'createSettlementPayout',
  method: 'post',
  path: `${BASE}/payouts`,
  authorization: settlement,
  ...common,
  summary: 'Record what a removed customer is paid of what they are still owed: the owner only',
  request: { params: customer, headers: IdempotencyKeyHeader, body: SettlementPayoutRequest },
  responses: {
    201: { description: 'Recorded (or, for a retry, the first answer)', schema: SavingsMovement },
    400: error('VALIDATION_ERROR'),
    403: error(`${forbidden}; OWNER_ONLY — only the business owner may pay a removed customer`),
    ...notFound,
    409: error('SETTLEMENT_NOT_OPEN — nothing is owed to this customer; IDEMPOTENCY_KEY_REUSED'),
    422: error('INSUFFICIENT_BALANCE — more than the wallet holds'),
  },
});
