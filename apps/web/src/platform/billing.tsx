'use client';

import { useQuery } from '@tanstack/react-query';
import { type FormEvent, Fragment } from 'react';
import { api } from '../api/client';
import { ApiError, unwrap } from '../api/errors';
import { formatMoney, parseAmount } from '../money';
import { allPages, More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';
import { useChange } from '../ui/use-change';
import { teamLastDay } from '../subscription/last-day';
import { PaymentForm, paymentMethods, paymentStatuses } from '../subscription/payment-form';
import { Cancellations, CancelInvoiceForm } from './cancellations';
import { NoticeProblems } from './notice-problems';
import { PaymentAccountSettings } from './payment-account';
import { usePlatformPermission } from './platform-session';

// AlphaKolect's team (P10): prices, subscriptions, invoices and payments. Money moves outside the system; here a
// payment is recorded by one person and decided by another.

const statuses = { trial: 'Free trial', active: 'Active', suspended: 'Suspended', cancelled: 'Cancelled' };
const invoiceStatuses = { issued: 'To be paid', paid: 'Paid', void: 'Cancelled' };
// A confirmed reference pays one invoice only, and two businesses can honestly write the same one for cash.
const referenceUsed =
  'That reference already paid another invoice, so this payment cannot be confirmed. Reject it with a reason, and have it reported again with a distinct reference.';

export function PlatformBilling() {
  const mayRead = usePlatformPermission('platform.billing.read');
  const mayIssue = usePlatformPermission('platform.billing.manage');
  const mayPrice = usePlatformPermission('platform.billing.prices');
  return (
    <>
      <h1>Billing</h1>
      {mayRead ? (
        <>
          {mayIssue ? <IssueInvoices /> : null}
          <PaymentAccountSettings />
          <NoticeProblems />
          <Subscriptions />
          <Invoices />
          <Payments />
          <Cancellations />
          <Unbilled />
          <Prices mayPrice={mayPrice} />
        </>
      ) : (
        <p role="alert">Your role cannot view billing.</p>
      )}
    </>
  );
}

function IssueInvoices() {
  const change = useChange(['platform-subscriptions', 'platform-invoices']);
  return (
    <section aria-label="Issue invoices">
      <h2>Issue invoices</h2>
      <p>Issues every invoice due today or earlier. Pressing it again issues nothing more.</p>
      <button
        type="button"
        className="primary"
        disabled={change.disabled}
        onClick={() =>
          void change.run(async () => {
            const { issued, unbilled } = await unwrap(api().POST('/v1/platform/billing/invoices/issue'));
            return `Invoices issued: ${issued}. Dates left unbilled: ${unbilled}.`;
          })
        }
      >
        Issue invoices due
      </button>
      {change.outcome}
    </section>
  );
}

function Subscriptions() {
  const { query, items } = useCursorPages(['platform-subscriptions'], (cursor) =>
    unwrap(api().GET('/v1/platform/billing/subscriptions', { params: { query: { cursor } } })),
  );
  return (
    <section aria-label="Subscriptions">
      <h2>Subscriptions</h2>
      {query.isPending ? (
        <Loading what="subscriptions" />
      ) : query.isError && !items.length ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : !items.length ? (
        <Empty>No subscriptions yet. Start one from a business.</Empty>
      ) : (
        <div className="table">
          <table aria-label="Business subscriptions">
            <thead>
              <tr>
                <th scope="col">Business</th>
                <th scope="col">Status</th>
                <th scope="col">Next billing date</th>
                <th scope="col">Custom price</th>
                <th scope="col">Owed</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.subscriptionId}>
                  <th scope="row">{item.merchantName}</th>
                  <td>{statuses[item.status]}</td>
                  <td>{item.nextInvoiceOn}</td>
                  <td>{item.customPrice ? formatMoney(item.customPrice) : '—'}</td>
                  <td>{formatMoney(item.owed)}</td>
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

function Invoices() {
  const mayRecord = usePlatformPermission('platform.billing.record');
  const { query, items } = useCursorPages(['platform-invoices'], (cursor) =>
    unwrap(api().GET('/v1/platform/billing/invoices', { params: { query: { cursor } } })),
  );
  return (
    <section aria-label="All invoices">
      <h2>Invoices</h2>
      {query.isPending ? (
        <Loading what="invoices" />
      ) : query.isError && !items.length ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : !items.length ? (
        <Empty>No invoices yet.</Empty>
      ) : (
        <div className="table">
          <p>
            A last day to pay is set once the notice is shown in the owner’s app, which does not mean they
            have read it.
          </p>
          <table aria-label="Platform invoices">
            <thead>
              <tr>
                <th scope="col">Business</th>
                <th scope="col">Billing date</th>
                <th scope="col">Agents</th>
                <th scope="col">Amount</th>
                <th scope="col">Status</th>
                <th scope="col">Last day to pay</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.invoiceId}>
                  <th scope="row">{item.merchantName}</th>
                  <td>{item.billingOn}</td>
                  <td>{item.agentsCounted}</td>
                  <td>{formatMoney(item.amount)}</td>
                  <td>{invoiceStatuses[item.status]}</td>
                  <td>{teamLastDay(item)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <More query={query} />
      {mayRecord
        ? items
            .filter((item) => item.status === 'issued')
            .map((item) => (
              <Fragment key={item.invoiceId}>
                <PaymentForm
                  label={`Record a payment from ${item.merchantName} for ${item.billingOn}`}
                  invoiceId={item.invoiceId}
                  amount={item.amount}
                  action="Record this payment"
                  saved="Saved. The invoice is paid once somebody else confirms this."
                  send={(params, body) =>
                    unwrap(api().POST('/v1/platform/billing/payments', { params, body }))
                  }
                  keys={['platform-payments']}
                />
                <CancelInvoiceForm
                  invoiceId={item.invoiceId}
                  label={`Cancel the invoice of ${item.merchantName} for ${item.billingOn}`}
                />
              </Fragment>
            ))
        : null}
    </section>
  );
}

function Payments() {
  const mayVerify = usePlatformPermission('platform.billing.verify');
  const change = useChange(['platform-payments', 'platform-invoices', 'platform-subscriptions']);
  const { query, items } = useCursorPages(['platform-payments'], (cursor) =>
    unwrap(api().GET('/v1/platform/billing/payments', { params: { query: { cursor } } })),
  );

  const confirm = (paymentId: string) =>
    change.run(async () => {
      try {
        await unwrap(
          api().POST('/v1/platform/billing/payments/{paymentId}/confirm', {
            params: { path: { paymentId } },
          }),
        );
      } catch (error) {
        // The only thing that can already exist at confirmation is the reference.
        if (!(error instanceof ApiError && error.code === 'ALREADY_EXISTS')) throw error;
        change.setIssue(referenceUsed);
        return '';
      }
      return 'The payment was confirmed.';
    });

  function reject(event: FormEvent<HTMLFormElement>, paymentId: string) {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get('reason')).trim();
    void change.run(async () => {
      await unwrap(
        api().POST('/v1/platform/billing/payments/{paymentId}/reject', {
          params: { path: { paymentId } },
          body: { reason },
        }),
      );
      return 'The payment was rejected.';
    });
  }

  return (
    <section aria-label="All payments">
      <h2>Payments</h2>
      {change.outcome}
      {query.isPending ? (
        <Loading what="payments" />
      ) : query.isError && !items.length ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : !items.length ? (
        <Empty>No payments yet.</Empty>
      ) : (
        <div className="table">
          <table aria-label="Platform payments">
            <thead>
              <tr>
                <th scope="col">Business</th>
                <th scope="col">Invoice of</th>
                <th scope="col">Amount</th>
                <th scope="col">Paid by</th>
                <th scope="col">Reference</th>
                <th scope="col">Status</th>
                <th scope="col">Decision</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.paymentId}>
                  <th scope="row">{item.merchantName}</th>
                  <td>{item.billingOn}</td>
                  <td>{formatMoney(item.amount)}</td>
                  <td>{paymentMethods[item.method]}</td>
                  <td>{item.reference}</td>
                  <td>
                    {paymentStatuses[item.status]}
                    {item.rejectionReason ? `: ${item.rejectionReason}` : ''}
                  </td>
                  <td>
                    {item.status !== 'pending' || !mayVerify ? (
                      '—'
                    ) : item.submittedByYou ? (
                      'Somebody else must decide'
                    ) : (
                      <>
                        <button
                          type="button"
                          className="primary"
                          disabled={change.disabled}
                          onClick={() => void confirm(item.paymentId)}
                        >
                          Confirm
                        </button>
                        <form
                          method="post"
                          aria-label="Reject"
                          onSubmit={(event) => reject(event, item.paymentId)}
                        >
                          <label>
                            Why not
                            <input name="reason" required maxLength={200} autoComplete="off" />
                          </label>
                          <button type="submit" disabled={change.disabled}>
                            Reject
                          </button>
                        </form>
                      </>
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

const unbilledReasons = {
  awaiting_price: 'No price set for 21 or more agents',
  deactivated: 'Business was deactivated',
};

function Unbilled() {
  const { query, items } = useCursorPages(['platform-unbilled'], (cursor) =>
    unwrap(api().GET('/v1/platform/billing/unbilled', { params: { query: { cursor } } })),
  );
  return (
    <section aria-label="Unbilled dates">
      <h2>Unbilled dates</h2>
      {query.isPending ? (
        <Loading what="unbilled dates" />
      ) : query.isError && !items.length ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : !items.length ? (
        <Empty>No billing date has been left unbilled.</Empty>
      ) : (
        <div className="table">
          <table aria-label="Unbilled billing dates">
            <thead>
              <tr>
                <th scope="col">Business</th>
                <th scope="col">Billing date</th>
                <th scope="col">Reason</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.periodId}>
                  <th scope="row">{item.merchantName}</th>
                  <td>{item.billingOn}</td>
                  <td>{unbilledReasons[item.reason]}</td>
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

function Prices({ mayPrice }: { mayPrice: boolean }) {
  const query = useQuery({
    queryKey: ['platform-prices'],
    queryFn: () => unwrap(api().GET('/v1/platform/billing/plans')),
  });
  return (
    <section aria-label="Prices">
      <h2>Monthly prices</h2>
      {query.isPending ? (
        <Loading what="prices" />
      ) : query.isError ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : (
        <div className="table">
          <table aria-label="Monthly prices">
            <thead>
              <tr>
                <th scope="col">Agents</th>
                <th scope="col">Price</th>
                <th scope="col">From</th>
              </tr>
            </thead>
            <tbody>
              {query.data.items.map((plan) => (
                <tr key={plan.planId}>
                  <th scope="row">
                    {plan.minAgents} to {plan.maxAgents}
                  </th>
                  <td>{formatMoney(plan.price)}</td>
                  <td>{plan.effectiveFrom}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {mayPrice ? <NewPrice /> : null}
    </section>
  );
}

/** A count typed into a number field (not money, which this app never reads as a number). */
const countOf = (form: HTMLFormElement, name: string) =>
  (form.elements.namedItem(name) as HTMLInputElement).valueAsNumber;

function NewPrice() {
  const change = useChange(['platform-prices']);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const priceMinor = parseAmount(String(fields.get('price') ?? ''));
    if (!priceMinor || priceMinor === '0') {
      change.setIssue('Enter the price in naira, for example 5,000.');
      return;
    }
    void change.run(async () => {
      await unwrap(
        api().POST('/v1/platform/billing/plans', {
          body: {
            minAgents: countOf(form, 'minAgents'),
            maxAgents: countOf(form, 'maxAgents'),
            priceMinor,
            effectiveFrom: String(fields.get('effectiveFrom')),
          },
        }),
      );
      form.reset();
      return 'The new price was set.';
    });
  }

  return (
    <form method="post" aria-label="Set a new price" onSubmit={submit}>
      <label>
        Fewest agents
        <input name="minAgents" type="number" min="1" max="20" required />
      </label>
      <label>
        Most agents
        <input name="maxAgents" type="number" min="1" max="20" required />
      </label>
      <label>
        Monthly price (NGN)
        <input name="price" inputMode="decimal" required autoComplete="off" />
      </label>
      <label>
        Starts on (at least 30 days from today)
        <input name="effectiveFrom" type="date" required />
      </label>
      <button type="submit" disabled={change.disabled}>
        Set new price
      </button>
      {change.outcome}
    </form>
  );
}

/** On a business's details: start its subscription, or set its price for 21 or more agents. */
export function BusinessBilling({ merchantId }: { merchantId: string }) {
  const mayStart = usePlatformPermission('platform.billing.manage');
  const mayPrice = usePlatformPermission('platform.billing.custom_price');
  const mayRead = usePlatformPermission('platform.billing.read');
  const change = useChange(['platform-subscriptions']);
  const subscriptions = useQuery({
    queryKey: ['platform-subscriptions', 'every one'],
    enabled: mayStart && mayRead,
    queryFn: () =>
      allPages((cursor) =>
        unwrap(
          api().GET('/v1/platform/billing/subscriptions', { params: { query: { cursor, limit: 100 } } }),
        ),
      ),
  });
  const held = subscriptions.data?.find((item) => item.merchantId === merchantId);
  if (!mayStart && !mayPrice) return null;

  function setPrice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const priceMinor = parseAmount(String(new FormData(form).get('price') ?? ''));
    if (!priceMinor || priceMinor === '0') {
      change.setIssue('Enter the price in naira, for example 90,000.');
      return;
    }
    void change.run(async () => {
      await unwrap(
        api().PUT('/v1/platform/billing/subscriptions/{merchantId}/custom-price', {
          params: { path: { merchantId } },
          body: { priceMinor },
        }),
      );
      form.reset();
      return 'The custom price was set.';
    });
  }

  return (
    <section aria-label="Business billing">
      <h3>Billing</h3>
      {held ? (
        <p>Subscribed: {statuses[held.status]}.</p>
      ) : mayStart && !(mayRead && subscriptions.isPending) ? (
        <button
          type="button"
          className="primary"
          disabled={change.disabled}
          onClick={() =>
            void change.run(async () => {
              await unwrap(api().POST('/v1/platform/billing/subscriptions', { body: { merchantId } }));
              return 'The subscription was started.';
            })
          }
        >
          Start subscription
        </button>
      ) : null}
      {mayPrice ? (
        <form method="post" aria-label="Custom price" onSubmit={setPrice}>
          <label>
            Monthly price for 21 or more agents (NGN)
            <input name="price" inputMode="decimal" required autoComplete="off" />
          </label>
          <button type="submit" disabled={change.disabled}>
            Set custom price
          </button>
        </form>
      ) : null}
      {change.outcome}
    </section>
  );
}
