import { z } from 'zod';
import { AmountMinor, ErrorResponse, Id, IdempotencyKeyHeader, Money } from '../primitives.js';
import { defineEndpoint } from '../registry.js';
import { ConfirmationAccepted, LedgerDate } from './ledger.js';

// Money owed to a removed customer. A restore can bring back money the business had already paid, or still owes, to a
// customer whose details were removed. Only for that customer, and only until nothing is held, owed or waiting: a payout
// is asked by one person and confirmed by another where the business has one, and their recorded collections can be
// approved. Both need merchant.withdrawals.create and merchant.customers.anonymise. No personal details come back.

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
    waiting: z
      .object({
        confirmationId: Id,
        wallet: z.enum(['savings', 'target']),
        amount: Money,
        payment: SettlementPayment,
        paidOn: LedgerDate.nullable(),
        mine: z.boolean().meta({ description: 'The caller asked for it' }),
        mayConfirm: z.boolean(),
        wouldBeAlone: z
          .boolean()
          .meta({ description: 'The caller may confirm their own request: nobody else can be found' }),
      })
      .nullable(),
  })
  .meta({
    id: 'CustomerSettlement',
    description: 'Money owed to a removed customer, and the payout waiting',
  });
export type CustomerSettlement = z.infer<typeof CustomerSettlement>;

const settlement = {
  class: 'permission',
  permission: 'merchant.withdrawals.create',
  branchScope: 'branch',
} as const;
const forbidden = {
  403: error(
    'FORBIDDEN — the caller does not hold merchant.withdrawals.create and merchant.customers.anonymise',
  ),
};
const notFound = {
  404: error('NOT_FOUND — no such customer or request in this business (or in your branch)'),
};
const common = { audience: 'merchant', security: ['cookieSession'] } as const;
const customer = z.object({ customerId: Id });
const request = z.object({ customerId: Id, confirmationId: Id });
const BASE = '/v1/merchant/customers/{customerId}/settlement';

export const getCustomerSettlement = defineEndpoint({
  id: 'getCustomerSettlement',
  method: 'get',
  path: BASE,
  authorization: settlement,
  ...common,
  summary: 'Whether a removed customer is still owed money, and the payout waiting to be confirmed',
  request: { params: customer },
  responses: {
    200: { description: 'The state', schema: CustomerSettlement },
    ...forbidden,
    ...notFound,
  },
});

export const requestSettlementPayout = defineEndpoint({
  id: 'requestSettlementPayout',
  method: 'post',
  path: `${BASE}/requests`,
  authorization: settlement,
  ...common,
  summary: 'Ask to pay a removed customer what they are still owed. Posts nothing until it is confirmed',
  request: { params: customer, headers: IdempotencyKeyHeader, body: SettlementPayoutRequest },
  responses: {
    201: { description: 'Asked (or, for a retry, the first answer)', schema: ConfirmationAccepted },
    400: error('VALIDATION_ERROR'),
    ...forbidden,
    ...notFound,
    409: error(
      'SETTLEMENT_NOT_OPEN — nothing is owed to this customer; CONFIRMATION_WAITING — one waits already; IDEMPOTENCY_KEY_REUSED; IDEMPOTENCY_IN_PROGRESS',
    ),
    422: error('INSUFFICIENT_BALANCE — more than the wallet holds'),
  },
});

export const confirmSettlementPayout = defineEndpoint({
  id: 'confirmSettlementPayout',
  method: 'post',
  path: `${BASE}/requests/{confirmationId}/confirmation`,
  authorization: settlement,
  ...common,
  summary: 'Confirm a payout someone else asked for: it is recorded as a cash withdrawal',
  request: { params: request, headers: IdempotencyKeyHeader },
  responses: {
    200: { description: 'Recorded (or, for a retry, the first answer)', schema: ConfirmationAccepted },
    403: error(
      'FORBIDDEN — the caller does not hold both permissions; SECOND_PERSON_NEEDED — someone else must confirm',
    ),
    ...notFound,
    409: error(
      'CONFIRMATION_DECIDED; CONFIRMATION_EXPIRED; CONFIRMATION_CHANGED — no longer as asked, ask again; IDEMPOTENCY_KEY_REUSED; IDEMPOTENCY_IN_PROGRESS',
    ),
  },
});

export const withdrawSettlementPayout = defineEndpoint({
  id: 'withdrawSettlementPayout',
  method: 'post',
  path: `${BASE}/requests/{confirmationId}/withdrawal`,
  authorization: settlement,
  ...common,
  summary: 'Withdraw a waiting request',
  request: { params: request },
  responses: {
    200: { description: 'Withdrawn (or already withdrawn)', schema: ConfirmationAccepted },
    ...forbidden,
    ...notFound,
    409: error('CONFIRMATION_DECIDED — it is no longer waiting'),
  },
});
