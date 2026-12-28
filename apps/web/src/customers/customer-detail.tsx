'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { ApiError, unwrap, passing } from '../api/errors';
import { CollectionList } from '../collections/collection-list';

import { InvestmentApplications } from '../investments/applications';
import { NewInvestmentApplication } from '../investments/new-application';
import { LoanApplications } from '../loans/applications';
import { NewLoanApplication } from '../loans/new-application';
import { Enrolment } from '../savings/enrolment';
import { OpeningBalances } from '../savings/opening-balances';
import { SavingsHistory } from '../savings/savings-history';
import { SavingsMove } from '../savings/savings-move';
import { Settlement } from '../savings/settlement';
import { Movements, SavingsSummary } from '../savings/savings-view';
import { useCan } from '../session/signed-in';
import { Failure, Loading, Stale } from '../ui/states';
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
  const mayReadLoans = useCan('merchant.loans.read');
  const mayApply = useCan('merchant.loans.apply');
  const mayReadInvestments = useCan('merchant.investments.read');
  const mayInvest = useCan('merchant.investments.apply');
  const mayEnrol = useCan('merchant.packages.manage');
  const mayMoveSavings = useCan('merchant.withdrawals.create');
  const mayReadLedger = useCan('merchant.ledger.read');
  const mayOpenSavings = useCan('merchant.savings.opening');
  const mayRemove = useCan('merchant.customers.anonymise');

  if (!mayReadCustomer) return <p role="alert">Your account is not allowed to view this customer.</p>;
  if (customer.isPending) return <Loading what="the customer" />;
  // Nothing to try again: no such address, or a customer of a branch this person is not in.
  if (
    customer.error instanceof ApiError &&
    (customer.error.status === 404 || customer.error.code === 'VALIDATION_ERROR')
  )
    return (
      <>
        <h1>Customer not found</h1>
        <p>
          <a href="/customers">All customers</a>
        </p>
      </>
    );
  if (!customer.data || (customer.isError && !passing(customer.error)))
    return <Failure error={customer.error} retry={() => void customer.refetch()} />;
  const { data } = customer;

  return (
    <>
      <p>
        <a href="/customers">All customers</a>
      </p>
      <h1>{data.fullName}</h1>
      {customer.isError ? <Stale retry={() => void customer.refetch()} /> : null}
      {mayReadSavings ? (
        <section aria-label="Savings">
          <h2>Savings</h2>
          <SavingsSummary customerId={customerId} mayManage={mayMoveSavings && data.status === 'active'} />
          {mayReadLedger ? <SavingsHistory customerId={customerId} since={data.createdAt} /> : null}
        </section>
      ) : null}
      <CustomerProfile key={`profile-${customerId}`} customer={data} />
      {data.status === 'anonymised' && mayMoveSavings ? (
        <Settlement key={`settlement-${customerId}`} customerId={customerId} owner={mayRemove} />
      ) : null}
      <CustomerAssignments key={`assignments-${customerId}`} customer={data} />
      <CustomerLifecycle key={`lifecycle-${customerId}`} customer={data} />
      {mayReadSavings ? (
        <>
          {mayEnrol && data.status === 'active' ? (
            <section aria-label="Enrolment">
              <h2>Enrolment</h2>
              <Enrolment customerId={customerId} />
            </section>
          ) : null}
          {mayOpenSavings ? (
            <section aria-label="Opening balances">
              <h2>Opening balances</h2>
              <OpeningBalances key={customerId} customerId={customerId} active={data.status === 'active'} />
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
      {mayReadLoans ? (
        <section aria-label="Loans">
          <h2>Loans</h2>
          {mayApply && data.status === 'active' ? (
            <NewLoanApplication key={customerId} customerId={customerId} />
          ) : null}
          <LoanApplications customerId={customerId} />
        </section>
      ) : null}
      {mayReadInvestments ? (
        <section aria-label="Investments">
          <h2>Investments</h2>
          {mayInvest && data.status === 'active' ? (
            <NewInvestmentApplication key={customerId} customerId={customerId} />
          ) : null}
          <InvestmentApplications customerId={customerId} />
        </section>
      ) : null}
    </>
  );
}
