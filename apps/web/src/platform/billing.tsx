'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { formatMoney, parseAmount } from '../money';
import { More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';
import { useHydrated } from '../ui/use-hydrated';
import { usePlatformPermission } from './platform-session';

// AlphaKolect's team (P10): prices, subscriptions and invoices. Payment happens outside the system.

const statuses = { trial: 'Free trial', active: 'Active', suspended: 'Suspended', cancelled: 'Cancelled' };
const invoiceStatuses = { issued: 'To be paid', paid: 'Paid', void: 'Cancelled' };

/** One change at a time; says what happened, and reloads what it may have changed either way. */
function useChange(keys: readonly string[]) {
  const ready = useHydrated();
  const cache = useQueryClient();
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [issue, setIssue] = useState<string>();

  async function run(change: () => Promise<string>) {
    if (!ready || sending.current) return;
    sending.current = true;
    setBusy(true);
    setNotice(undefined);
    setIssue(undefined);
    try {
      setNotice(await change());
    } catch (error) {
      setIssue(changeFailure(error));
    } finally {
      await Promise.all(keys.map((key) => cache.invalidateQueries({ queryKey: [key] })));
      sending.current = false;
      setBusy(false);
    }
  }

  const outcome = (
    <>
      {notice ? <p role="status">{notice}</p> : null}
      {issue ? <p role="alert">{issue}</p> : null}
    </>
  );
  return { run, disabled: !ready || busy, outcome, setIssue };
}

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
          <Subscriptions />
          <Invoices />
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
          <table aria-label="Platform invoices">
            <thead>
              <tr>
                <th scope="col">Business</th>
                <th scope="col">Billing date</th>
                <th scope="col">Agents</th>
                <th scope="col">Amount</th>
                <th scope="col">Status</th>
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
  const change = useChange(['platform-subscriptions']);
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
      {mayStart ? (
        <button
          type="button"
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
