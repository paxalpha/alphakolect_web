'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { unwrap, passing } from '../api/errors';
import { formatMoney } from '../money';
import { More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading, Stale } from '../ui/states';
import { usePackages } from './enrolment';
import { Undo, UndoRequests } from './reversal';
import { TargetGoal } from './target-goal';

const MOVEMENTS = {
  savings_withdrawal: 'Withdrawal from savings',
  target_withdrawal: 'Withdrawal from target savings',
  to_target: 'Moved to target savings',
} as const;

/** The server's balances, as they are. Cash recorded but not yet approved is shown apart and never added. */
export function SavingsSummary({
  customerId,
  mayManage = false,
}: {
  customerId: string;
  mayManage?: boolean;
}) {
  const savings = useQuery({
    queryKey: ['savings', customerId],
    queryFn: () =>
      unwrap(api().GET('/v1/merchant/customers/{customerId}/savings', { params: { path: { customerId } } })),
  });
  const packages = usePackages();

  if (savings.isPending) return <Loading what="savings" />;
  if (!savings.data || (savings.isError && !passing(savings.error)))
    return <Failure error={savings.error} retry={() => void savings.refetch()} />;
  const { data } = savings;
  const nameOf = (packageId: string) =>
    packages.data?.items.find((item) => item.packageId === packageId)?.name ?? 'A savings package';

  return (
    <>
      {savings.isError ? <Stale retry={() => void savings.refetch()} /> : null}
      <dl>
        <dt>Package</dt>
        <dd>{data.packageId ? nameOf(data.packageId) : 'Not enrolled'}</dd>
        {data.nextPackageId ? (
          <>
            <dt>From the next cycle</dt>
            <dd>{nameOf(data.nextPackageId)}</dd>
          </>
        ) : null}
        {data.cycle ? (
          <>
            <dt>Current cycle</dt>
            <dd>
              {data.cycle.startsOn} to {data.cycle.endsOn}
            </dd>
          </>
        ) : null}
        <dt>Savings balance</dt>
        <dd>{formatMoney(data.savings)}</dd>
        <dt>Target savings balance</dt>
        <dd>{formatMoney(data.targetSavings)}</dd>
        <dt>Recorded, awaiting approval</dt>
        <dd>{formatMoney(data.awaitingConfirmation)}</dd>
      </dl>
      <TargetGoal customerId={customerId} goal={data.goal} mayEdit={mayManage} />
    </>
  );
}

export function Movements({ customerId }: { customerId: string }) {
  const { query, items } = useCursorPages(['movements', customerId], (cursor) =>
    unwrap(
      api().GET('/v1/merchant/customers/{customerId}/savings/movements', {
        params: { path: { customerId }, query: { cursor } },
      }),
    ),
  );

  if (query.isPending) return <Loading what="withdrawals and moves" />;
  if (query.isError && items.length === 0)
    return <Failure error={query.error} retry={() => void query.refetch()} />;
  if (items.length === 0) return <Empty>No withdrawals or moves yet.</Empty>;

  return (
    <>
      {query.isRefetchError ? <Stale retry={() => void query.refetch()} /> : null}
      <UndoRequests customerId={customerId} recordType="movement" stale={query.isRefetchError} />
      <div className="table">
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>What</th>
              <th>Amount</th>
              <th>Undo</th>
            </tr>
          </thead>
          <tbody>
            {items.map((movement) => (
              <tr key={movement.movementId}>
                <td data-label="When">{movement.createdAt.slice(0, 10)}</td>
                <td data-label="What">{MOVEMENTS[movement.kind]}</td>
                <td data-label="Amount">{formatMoney(movement.amount)}</td>
                <td>
                  <Undo
                    recordType="movement"
                    recordId={movement.movementId}
                    customerId={customerId}
                    reversedAt={movement.reversedAt}
                    stale={query.isRefetchError}
                  />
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
