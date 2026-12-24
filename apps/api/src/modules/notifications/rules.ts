import type { Permission } from '@alphakolect/contracts';

// The closed table of what an event becomes (P12 plan §4.2, §19): for each event name and version, the notices and the
// permission whose holders get each. The database picks the people, inside the event's own business; this names none.
// Each producing slice adds its rows with its event type. The words are fixed, with no amount, name or date: a notice
// stays visible after its recipient loses the permission it was sent under.

export type Rule = Readonly<{
  /** Stable within the event: a person gets one notice per event and rule. */
  id: string;
  permission: Permission;
  title: (payload: Record<string, unknown>) => string;
  body: (payload: Record<string, unknown>) => string;
  /** The branch the event is about, when it is about one: members limited to another branch are not told. */
  branchId?: (payload: Record<string, unknown>) => string | undefined;
}>;

/** Keyed `<event name>.v<version>`. */
export type Rules = Readonly<Record<string, readonly Rule[]>>;

// Only the owner holds merchant.members.manage.
const owner = (title: string, body: string): readonly Rule[] => [
  { id: 'owner', permission: 'merchant.members.manage', title: () => title, body: () => body },
];

export const RULES: Rules = {
  // P10: the subscription. Paid by hand, the notice at issue starts the seven days' notice (Q7); the amount is on
  // the Subscription page, not in these words.
  'billing.invoice.issued.v1': owner(
    'A subscription invoice is due',
    'Open Subscription for the amount, the last day to pay it, and whether it is still owed.',
  ),
  'billing.invoice.due_soon.v1': owner(
    'A subscription payment is due soon',
    'Open Subscription to see what is owed and the last day to pay it.',
  ),
  'billing.invoice.cancelled.v1': owner(
    'A subscription invoice was cancelled',
    'It is not to be paid. Open Subscription to see what is owed now.',
  ),
  'billing.subscription.restricted.v1': owner(
    'Your subscription payment is overdue',
    'You can still read your records. Open Subscription to report a payment.',
  ),
  'billing.subscription.restored.v1': owner(
    'Your business is restored',
    'Nothing is owed. You can use the business as before.',
  ),
};
