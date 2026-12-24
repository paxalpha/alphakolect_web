'use client';

import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { formatMoney } from '../money';
import { More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';
import { STATUS } from './terms';

type Application = Schemas['InvestmentApplication'];

/** The business's applications (or one customer's), oldest first. */
export function InvestmentApplications({ customerId }: { customerId?: string }) {
  const { query, items } = useCursorPages<Application>(
    ['investment-applications', customerId ?? 'all'],
    (cursor) =>
      unwrap(
        api().GET('/v1/merchant/investment-applications', {
          params: { query: { ...(customerId ? { customerId } : {}), ...(cursor ? { cursor } : {}) } },
        }),
      ),
  );

  if (query.isPending) return <Loading what="investment applications" />;
  if (query.isError) return <Failure error={query.error} retry={() => void query.refetch()} />;
  if (items.length === 0) return <Empty>No investment applications yet.</Empty>;
  return (
    <>
      <div className="table">
        <table>
          <thead>
            <tr>
              <th>Product</th>
              <th>Amount</th>
              <th>With return (preview)</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {items.map((a) => (
              <tr key={a.applicationId}>
                <td>{a.productName}</td>
                <td>{formatMoney(a.principal)}</td>
                <td>{formatMoney(a.totalPreview)}</td>
                <td>{STATUS[a.status]}</td>
                <td>
                  <a href={`/investments/${a.applicationId}`}>Open</a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <More query={query} />
    </>
  );
}
