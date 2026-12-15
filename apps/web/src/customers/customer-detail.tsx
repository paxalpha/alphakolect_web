'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { CollectionList } from '../collections/collection-list';

import { Enrolment } from '../savings/enrolment';
import { SavingsMove } from '../savings/savings-move';
import { Movements, SavingsSummary } from '../savings/savings-view';
import { useCan } from '../session/signed-in';
import { Failure, Loading } from '../ui/states';
import { CustomerProfile } from './customer-profile';
import { CustomerAssignments } from './customer-assignments';
import { CustomerLifecycle } from './customer-lifecycle';

export function CustomerDetail({ customerId }: { customerId: string }) {
  const mayReadCustomer = useCan('merchant.customers.read');
  const customer = useQuery({
    enabled: mayReadCustomer,
    queryKey: ['customer', customerId],
    queryFn: () =>
      unwrap(api().GET('/v1/merchant/customers/{customerId}', { params: { path: { customerId } } })),
  });
  const mayReadSavings = useCan('merchant.savings.read');
  const mayEnrol = useCan('merchant.packages.manage');
  const mayMoveSavings = useCan('merchant.withdrawals.create');

  if (!mayReadCustomer) return <p role="alert">Your account is not allowed to view this customer.</p>;
  if (customer.isPending) return <Loading what="the customer" />;
  if (customer.isError) return <Failure error={customer.error} retry={() => void customer.refetch()} />;
  const { data } = customer;

  return (
    <>
      <p>
        <a href="/customers">All customers</a>
      </p>
      <h1>{data.fullName}</h1>
      <CustomerProfile key={customerId} customer={data} />
      <CustomerAssignments key={customerId} customer={data} />
      <CustomerLifecycle key={`lifecycle-${customerId}`} customer={data} />
      {mayReadSavings ? (
        <>
          <section aria-label="Savings">
            <h2>Savings</h2>
            <SavingsSummary customerId={customerId} mayManage={mayMoveSavings && data.status === 'active'} />
          </section>
          {mayEnrol && data.status === 'active' ? (
            <section aria-label="Enrolment">
              <h2>Enrolment</h2>
              <Enrolment customerId={customerId} />
            </section>
          ) : null}
          <section aria-label="Collections">
            <h2>Collections</h2>
            <CollectionList customerId={customerId} />
          </section>
          <section aria-label="Withdrawals and moves">
            <h2>Withdrawals and moves</h2>
            {mayMoveSavings && data.status === 'active' ? (
              <SavingsMove key={customerId} customerId={customerId} />
            ) : null}
            <Movements customerId={customerId} />
          </section>
        </>
      ) : null}
    </>
  );
}
