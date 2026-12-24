// The last day to pay an invoice still owed, as the server gives it: seven days after the later of its billing date and
// the day its notice reached the owner. Until a notice arrives there is none, and no restriction.

type Owed = { status: 'issued' | 'paid' | 'void'; lastPayOn: string | null };

export const myLastDay = ({ status, lastPayOn }: Owed): string =>
  status !== 'issued' ? '—' : (lastPayOn ?? 'Not set yet');

export function teamLastDay(
  invoice: Owed & { ownerNotice: 'waiting' | 'delivered' | 'nobody' | null },
): string {
  if (invoice.status !== 'issued') return '—';
  if (invoice.lastPayOn) return invoice.lastPayOn;
  return invoice.ownerNotice === 'nobody'
    ? 'Nobody could be told: not restricted'
    : 'Not set: notice not delivered yet';
}
