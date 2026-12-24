'use client';

import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { formatMoney } from '../money';
import { More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';
import { STATUS } from './terms';

type Application = Schemas['LoanApplication'];

/** The business's applications (or one customer's), oldest first. */
export function LoanApplications({ customerId }: { customerId?: string }) {
  const { query, items } = useCursorPages<Application>(['loan-applications', customerId ?? 'all'], (cursor) =>
    unwrap(
      api().GET('/v1/merchant/loan-applications', {
        params: { query: { ...(customerId ? { customerId } : {}), ...(cursor ? { cursor } : {}) } },
      }),
    ),
  );

  if (query.isPending) return <Loading what="loan applications" />;
  if (query.isError) return <Failure error={query.error} retry={() => void query.refetch()} />;
  if (items.length === 0) return <Empty>No loan applications yet.</Empty>;
  return (
    <>
      <div className="table">
        <table>
          <thead>
            <tr>
              <th>Product</th>
              <th>Amount</th>
              <th>To repay (preview)</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {items.map((a) => (
              <tr key={a.applicationId}>
                <td>{a.productName}</td>
                <td>{formatMoney(a.principal)}</td>
                <td>{formatMoney(a.total)}</td>
                <td>{STATUS[a.status]}</td>
                <td>
                  <a href={`/loans/${a.applicationId}`}>Open</a>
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
