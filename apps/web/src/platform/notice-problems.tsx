'use client';

import { api } from '../api/client';
import { ApiError, unwrap } from '../api/errors';
import { formatMoney } from '../money';
import { More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';
import { useChange } from '../ui/use-change';
import { usePlatformPermission } from './platform-session';

// Unpaid invoices whose notice failed or had nobody to go to (P10). Until the owner is shown one, the business is not
// restricted for that invoice; sending it again starts its seven days.

const reasons = { failed: 'The notice failed', nobody: 'Nobody could be told' };
const changed = 'This notice cannot be sent now. Reload to see where it stands.';
const keys = ['platform-notice-problems', 'platform-invoices'];

export function NoticeProblems() {
  const maySend = usePlatformPermission('platform.billing.manage');
  const change = useChange(keys);
  const { query, items } = useCursorPages(['platform-notice-problems'], (cursor) =>
    unwrap(api().GET('/v1/platform/billing/notice-problems', { params: { query: { cursor } } })),
  );

  const send = (invoiceId: string) =>
    change.run(async () => {
      try {
        await unwrap(
          api().POST('/v1/platform/billing/invoices/{invoiceId}/notice-resends', {
            params: { path: { invoiceId } },
          }),
        );
      } catch (error) {
        if (!(error instanceof ApiError && error.code === 'INVALID_LIFECYCLE_TRANSITION')) throw error;
        change.setIssue(changed);
        return '';
      }
      return 'The notice is on its way again.';
    });

  return (
    <section aria-label="Notices needing attention">
      <h2>Notices needing attention</h2>
      {change.outcome}
      {query.isPending ? (
        <Loading what="notices" />
      ) : query.isError && !items.length ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : !items.length ? (
        <Empty>No billing notice needs attention.</Empty>
      ) : (
        <div className="table">
          <table aria-label="Platform notice problems">
            <thead>
              <tr>
                <th scope="col">Business</th>
                <th scope="col">Billing date</th>
                <th scope="col">Amount</th>
                <th scope="col">Why</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.invoiceId}>
                  <th scope="row">{item.merchantName}</th>
                  <td>{item.billingOn}</td>
                  <td>{formatMoney(item.amount)}</td>
                  <td>{reasons[item.problem]}</td>
                  <td>
                    {!item.hasOwner ? (
                      'No active owner to tell'
                    ) : !maySend ? (
                      '—'
                    ) : (
                      <button
                        type="button"
                        disabled={change.disabled}
                        onClick={() => void send(item.invoiceId)}
                      >
                        Send again
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <More query={query} />
    </section>
  );
}
