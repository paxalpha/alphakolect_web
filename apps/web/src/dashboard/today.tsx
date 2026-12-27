'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { useCan } from '../session/signed-in';
import { Failure, Loading } from '../ui/states';

/**
 * What needs doing now. A count only: a total here would tell whoever counts an agent's cash what it should come to.
 * One page is asked for, never the whole list; the list has no date filter, so nothing is said about today.
 */
function AwaitingApproval() {
  const waiting = useQuery({
    queryKey: ['collections', 'waiting', 'first page'],
    queryFn: () =>
      unwrap(
        api().GET('/v1/merchant/collections', { params: { query: { status: 'recorded', limit: 100 } } }),
      ),
  });
  if (waiting.isPending) return <Loading what="collections awaiting approval" />;
  if (waiting.isError) return <Failure error={waiting.error} retry={() => void waiting.refetch()} />;

  return (
    <p>
      <a href="/remittances">
        Awaiting approval: {waiting.data.nextCursor ? '100 or more' : waiting.data.items.length}
      </a>
    </p>
  );
}

/** What this role can do from here, for whoever has no figures to look at. */
export function Today() {
  const maySavings = useCan('merchant.savings.read');
  const mayApprove = useCan('merchant.remittances.approve');
  const mayCustomers = useCan('merchant.customers.read');

  return (
    <>
      {maySavings ? (
        <section aria-label="Today">
          <h2>Today</h2>
          <AwaitingApproval />
        </section>
      ) : null}
      {mayCustomers || (maySavings && mayApprove) ? (
        <section aria-label="Start here">
          <h2>Start here</h2>
          <ul>
            {mayCustomers ? (
              <li>
                <a href="/customers">Find a customer</a>
              </li>
            ) : null}
            {maySavings && mayApprove ? (
              <li>
                <a href="/remittances">Approve an agent’s hand-in</a>
              </li>
            ) : null}
          </ul>
        </section>
      ) : null}
    </>
  );
}
