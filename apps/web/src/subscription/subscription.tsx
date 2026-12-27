'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { formatMoney } from '../money';
import { useCan } from '../session/signed-in';
import { More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';
import { invoiceNumber } from './invoice-number';
import { myLastDay } from './last-day';
import { PaymentForm, paymentMethods, paymentStatuses } from './payment-form';
import { PriceOutlook } from './price-outlook';
import { PayTo, WhereToPay } from './where-to-pay';

// The business's own billing page (P10): its trial, next billing date, amount owed and invoices. Payment is made
// outside this app, reported here or recorded by AlphaKolect's team, and counts once somebody else confirms it.

const statuses = { trial: 'Free trial', active: 'Active', suspended: 'Suspended', cancelled: 'Cancelled' };
const invoiceStatuses = { issued: 'To be paid', paid: 'Paid', void: 'Cancelled' };
// The business is told who has still to act: reporting a payment pays nothing.
const myPaymentStatuses = { ...paymentStatuses, pending: 'Waiting for AlphaKolect’s team to confirm' };

export function Subscription() {
  const mayRead = useCan('merchant.subscription.read');
  return (
    <>
      <h1>Subscription</h1>
      {mayRead ? (
        <>
          <Summary />
          <WhereToPay />
          <PriceOutlook />
          <Invoices />
          <Payments />
        </>
      ) : (
        <p role="alert">Your role cannot view the subscription.</p>
      )}
    </>
  );
}

function Summary() {
  const query = useQuery({
    queryKey: ['subscription'],
    queryFn: () => unwrap(api().GET('/v1/merchant/subscription')),
  });
  if (query.isPending) return <Loading what="your subscription" />;
  if (query.isError) return <Failure error={query.error} retry={() => void query.refetch()} />;
  const subscription = query.data.subscription;
  if (!subscription) return <Empty>Your subscription has not been started yet.</Empty>;
  return (
    <section aria-label="Subscription summary">
      <dl>
        <dt>Status</dt>
        <dd>{statuses[subscription.status]}</dd>
        <dt>Free trial ends</dt>
        <dd>{subscription.trialEndsOn}</dd>
        <dt>Next billing date</dt>
        <dd>{subscription.nextInvoiceOn}</dd>
        <dt>Amount owed</dt>
        <dd>{formatMoney(subscription.owed)}</dd>
      </dl>
    </section>
  );
}

function Invoices() {
  const mayPay = useCan('merchant.subscription.pay');
  const { query, items } = useCursorPages(['subscription-invoices'], (cursor) =>
    unwrap(api().GET('/v1/merchant/subscription/invoices', { params: { query: { cursor } } })),
  );
  return (
    <section aria-label="Invoices">
      <h2>Invoices</h2>
      {query.isPending ? (
        <Loading what="your invoices" />
      ) : query.isError && !items.length ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : !items.length ? (
        <Empty>No invoices yet.</Empty>
      ) : (
        <div className="table">
          <table aria-label="Your invoices">
            <thead>
              <tr>
                <th scope="col">Invoice</th>
                <th scope="col">Billing date</th>
                <th scope="col">Covers until</th>
                <th scope="col">Agents</th>
                <th scope="col">Amount</th>
                <th scope="col">Status</th>
                <th scope="col">Last day to pay</th>
              </tr>
            </thead>
            <tbody>
              {items.map((invoice) => (
                <tr key={invoice.invoiceId}>
                  <td>
                    <a href={`/subscription/invoices/${invoice.invoiceId}`}>
                      {invoiceNumber(invoice.number)}
                    </a>
                  </td>
                  <th scope="row">{invoice.billingOn}</th>
                  <td>{invoice.periodEnd}</td>
                  <td>{invoice.agentsCounted}</td>
                  <td>{formatMoney(invoice.amount)}</td>
                  <td>{invoiceStatuses[invoice.status]}</td>
                  <td>{myLastDay(invoice)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <More query={query} />
      {mayPay
        ? items
            .filter((invoice) => invoice.status === 'issued')
            .map((invoice) => (
              <PaymentForm
                key={invoice.invoiceId}
                label={`Payment for ${invoice.billingOn}`}
                invoiceId={invoice.invoiceId}
                amount={invoice.amount}
                payTo={<PayTo />}
                action="Report this payment"
                saved="Reported. The invoice is not paid until AlphaKolect’s team confirms this payment."
                send={(params, body) =>
                  unwrap(api().POST('/v1/merchant/subscription/payments', { params, body }))
                }
                keys={['subscription-payments']}
              />
            ))
        : null}
    </section>
  );
}

function Payments() {
  const { query, items } = useCursorPages(['subscription-payments'], (cursor) =>
    unwrap(api().GET('/v1/merchant/subscription/payments', { params: { query: { cursor } } })),
  );
  return (
    <section aria-label="Payments">
      <h2>Payments</h2>
      {query.isPending ? (
        <Loading what="your payments" />
      ) : query.isError && !items.length ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : !items.length ? (
        <Empty>No payments yet.</Empty>
      ) : (
        <div className="table">
          <table aria-label="Your payments">
            <thead>
              <tr>
                <th scope="col">Invoice of</th>
                <th scope="col">Amount</th>
                <th scope="col">Paid by</th>
                <th scope="col">Reference</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {items.map((payment) => (
                <tr key={payment.paymentId}>
                  <th scope="row">{payment.billingOn}</th>
                  <td>{formatMoney(payment.amount)}</td>
                  <td>{paymentMethods[payment.method]}</td>
                  <td>{payment.reference}</td>
                  <td>
                    {myPaymentStatuses[payment.status]}
                    {payment.rejectionReason ? `: ${payment.rejectionReason}` : ''}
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
