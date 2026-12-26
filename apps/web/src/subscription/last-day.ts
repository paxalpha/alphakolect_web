// The last day to pay an invoice still owed, as the server gives it: seven days after the later of its billing date and
// the day its notice was shown to the owner in the app. Until it is shown there is none, and no restriction.

type Owed = { status: 'issued' | 'paid' | 'void'; lastPayOn: string | null };

export const myLastDay = ({ status, lastPayOn }: Owed): string =>
  status !== 'issued' ? '—' : (lastPayOn ?? 'Not set yet');

export function teamLastDay(
  invoice: Owed & { ownerNotice: 'waiting' | 'shown' | 'nobody' | 'failed' | null },
): string {
  if (invoice.status !== 'issued') return '—';
  if (invoice.lastPayOn) return invoice.lastPayOn;
  if (invoice.ownerNotice === 'nobody') return 'Needs attention: nobody to tell, so not restricted';
  if (invoice.ownerNotice === 'failed') return 'Needs attention: the notice failed, so not restricted';
  return 'Not set: not yet shown to the owner';
}
