'use client';

import { useWaiting } from '../collections/remittance';
import { useCan } from '../session/signed-in';
import { Failure, Loading } from '../ui/states';

const lagosDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Lagos',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/**
 * What needs doing now. Counts only: a total here would tell whoever counts an agent's cash what it should come to.
 */
function AwaitingApproval() {
  const waiting = useWaiting(undefined);
  if (waiting.isPending) return <Loading what="collections awaiting approval" />;
  if (waiting.isError) return <Failure error={waiting.error} retry={() => void waiting.refetch()} />;
  const today = lagosDay.format(new Date());
  const todays = waiting.data.filter((item) => item.collectedOn === today).length;

  return (
    <ul>
      <li>
        <a href="/remittances">Awaiting approval: {waiting.data.length}</a>
      </li>
      <li>
        <a href="/collections">Recorded today and not yet approved: {todays}</a>
      </li>
    </ul>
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
