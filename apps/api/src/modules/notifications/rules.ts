import type { Permission } from '@alphakolect/contracts';

// The closed table of what an event becomes (P12 plan §4.2, §19): for each event name and version, the notices and the
// permission whose holders get each. The database picks the people, inside the event's own business; this names none.
// Each producing slice adds its rows with its event type. Words are fixed: they say that something happened and where to
// look, and carry no message, name, amount or other detail, because a notice stays visible to its recipient after they
// lose the permission it was sent under.

export type Rule = Readonly<{
  /** Stable within the event: a person gets one notice per event and rule. */
  id: string;
  permission: Permission;
  title: (payload: Record<string, unknown>) => string;
  body: (payload: Record<string, unknown>) => string;
  /** The branch the event is about, when it is about one: members limited to another branch are not told. */
  branchId?: (payload: Record<string, unknown>) => string | undefined;
  /** True when the thing is visible to members of all branches only: nobody limited to a branch is told. */
  allBranchesOnly?: (payload: Record<string, unknown>) => boolean;
}>;

/** Keyed `<event name>.v<version>`. */
export type Rules = Readonly<Record<string, readonly Rule[]>>;

const fixed = (id: string, permission: Permission, title: string, body: string): readonly Rule[] => [
  { id, permission, title: () => title, body: () => body },
];

// A ticket is its opener's branch's, or no branch's: then only members of all branches can open it.
const ofTicket = (rules: readonly Rule[]): readonly Rule[] =>
  rules.map((rule) => ({
    ...rule,
    branchId: (payload) => payload.branchId as string | undefined,
    allBranchesOnly: (payload) => payload.branchId === undefined,
  }));

// Everyone who holds any billing permission, once each: the rules share an id, and a person gets one notice per id.
const ofBilling = (title: string, body: string): readonly Rule[] =>
  (
    [
      'platform.billing.account',
      'platform.billing.read',
      'platform.billing.manage',
      'platform.billing.verify',
      'platform.billing.record',
      'platform.billing.prices',
      'platform.billing.custom_price',
    ] as const
  ).flatMap((permission) => fixed('billing-team', permission, title, body));

export const RULES: Rules = {
  'support.ticket.opened.v1': fixed(
    'team',
    'platform.support.manage',
    'A new support ticket',
    'A business has opened a ticket. Open Support to read it.',
  ),
  'support.request.replied.v1': fixed(
    'team',
    'platform.support.manage',
    'A reply on a support ticket',
    'A business has replied. Open Support to read it.',
  ),
  'support.message.added.v1': ofTicket(
    fixed(
      'business',
      'merchant.support.read',
      'A support reply is waiting',
      'AlphaKolect support has replied. Open Support to read it.',
    ),
  ),
  'support.ticket.status_changed.v1': ofTicket(
    fixed(
      'business',
      'merchant.support.read',
      'A support ticket has changed',
      'Open Support to see where it stands.',
    ),
  ),
  // Only the owner holds merchant.members.manage.
  // P10: the subscription. Paid by hand, the notice at issue starts the seven days' notice (Q7); the amount is on
  // the Subscription page, not in these words.
  'billing.invoice.issued.v1': fixed(
    'owner',
    'merchant.members.manage',
    'A subscription invoice is due',
    'Open Subscription for the amount, the last day to pay it, and whether it is still owed.',
  ),
  'billing.invoice.due_soon.v1': fixed(
    'owner',
    'merchant.members.manage',
    'A subscription payment is due soon',
    'Open Subscription to see what is owed and the last day to pay it.',
  ),
  'billing.invoice.cancelled.v1': fixed(
    'owner',
    'merchant.members.manage',
    'A subscription invoice was cancelled',
    'It is not to be paid. Open Subscription to see what is owed now.',
  ),
  'billing.subscription.restricted.v1': fixed(
    'owner',
    'merchant.members.manage',
    'Your subscription payment is overdue',
    'You can still read your records. Open Subscription to report a payment.',
  ),
  'billing.subscription.restored.v1': fixed(
    'owner',
    'merchant.members.manage',
    'Your business is restored',
    'Nothing is owed. You can use the business as before.',
  ),
  // the words are fixed, so a rejection's reason is read on the Subscription page
  'billing.payment.confirmed.v1': fixed(
    'owner',
    'merchant.members.manage',
    'Your payment was confirmed',
    'Open Subscription to see your invoices and what is still owed.',
  ),
  'billing.payment.rejected.v1': fixed(
    'owner',
    'merchant.members.manage',
    'A payment was not accepted',
    'Open Subscription to read why, and to report it again.',
  ),
  'billing.charge.coming.v1': fixed(
    'owner',
    'merchant.members.manage',
    'Your next subscription charge is coming',
    'It will be billed within seven days. Open Subscription to see the date and the expected amount.',
  ),
  'billing.price.changed.v1': fixed(
    'owner',
    'merchant.members.manage',
    'Subscription prices have changed',
    'Open Subscription to see the prices and when they start.',
  ),
  'billing.payment.submitted.v1': fixed(
    'team',
    'platform.billing.verify',
    'A payment is waiting',
    'Open Billing to confirm or reject it.',
  ),
  'billing.account.proposed.v1': ofBilling(
    'A change to the payment account is waiting',
    'Open Billing to check it. Somebody other than who proposed it confirms it.',
  ),
  'billing.account.confirmed.v1': ofBilling(
    'The payment account changed',
    'Businesses now see the new details. Open Billing to check them.',
  ),
  'billing.account.hidden.v1': ofBilling(
    'The payment account was hidden',
    'Businesses are told payment details are being updated. Open Billing to see why.',
  ),
};
