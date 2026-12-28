'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import type { ApiSchemas } from '@alphakolect/contracts/client';
import { ApiError, unwrap } from '../api/errors';
import { refusalMessage } from '../api/messages';
import { formatMoney, parseAmount } from '../money';
import { More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';
import { useHydrated } from '../ui/use-hydrated';
import { SESSION_ENDED, useAgentClient, useEndedBy } from './agent-session';

type Customer = ApiSchemas['AgentCustomer'];
type Entry = { customer: Customer; amountMinor: string; key: string };

export function RecordCollection({ token, onEnded }: { token: string; onEnded: (why: string) => void }) {
  const ready = useHydrated();
  const cache = useQueryClient();
  const client = useAgentClient(token);
  const submitting = useRef(false);
  const [search, setSearch] = useState<string>();
  const [amount, setAmount] = useState('');
  const [customer, setCustomer] = useState<Customer>();
  const [entry, setEntry] = useState<Entry>();
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [message, setMessage] = useState<string>();
  const [done, setDone] = useState<string>();
  const found = useCursorPages(
    ['agent-customers', 'search', search],
    (cursor) =>
      unwrap(
        client.GET('/v1/agent/customers', {
          params: { query: { search: search || undefined, limit: 20, cursor } },
        }),
      ),
    search !== undefined,
  );
  useEndedBy(found.query.error, onEnded);

  function find(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (entry) return;
    const value = String(new FormData(event.currentTarget).get('search')).trim();
    setCustomer(undefined);
    setMessage(undefined);
    setSearch(value);
  }

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (entry) return;
    const amountMinor = parseAmount(amount);
    const selected = found.items.find(
      (item) => item.customerId === customer?.customerId && item.status === 'active',
    );
    if (!selected) return setMessage('Choose an active customer.');
    if (!amountMinor || amountMinor === '0')
      return setMessage('Enter the cash collected, for example 1500 or 1,500.50.');
    setDone(undefined);
    setMessage(undefined);
    setEntry({ customer: selected, amountMinor, key: crypto.randomUUID() });
  }

  async function record(intent: Entry) {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setMessage(undefined);
    try {
      const result = await unwrap(
        client.POST('/v1/agent/collections', {
          params: { header: { 'idempotency-key': intent.key } },
          body: { customerId: intent.customer.customerId, amountMinor: intent.amountMinor },
        }),
      );
      setDone(
        `Recorded ${formatMoney(result.amount)} from ${intent.customer.fullName}. It now waits for your manager to approve it.`,
      );
      setEntry(undefined);
      setCustomer(undefined);
      setAmount('');
      setUncertain(false);
      await cache.invalidateQueries({ queryKey: ['agent-collections'] });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        onEnded(
          uncertain
            ? 'Sign in again and check Your collections before recording that collection again.'
            : SESSION_ENDED,
        );
        return;
      }
      const unresolved =
        !(error instanceof ApiError) ||
        error.status === 0 ||
        error.status >= 500 ||
        error.code === 'IDEMPOTENCY_IN_PROGRESS' ||
        (uncertain && error.status === 429);
      setUncertain(unresolved);
      setMessage(
        unresolved
          ? 'The outcome is still unknown. Keep this page open and retry this entry to check its result.'
          : error instanceof ApiError && error.code === 'INVALID_AMOUNT'
            ? 'This customer’s package does not take that amount. It takes its set amount or a multiple of it, and nothing below its minimum: ask your manager what it is.'
            : refusalMessage(error),
      );
      if (!unresolved) setEntry(undefined);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      <form method="post" role="search" onSubmit={find}>
        <label>
          Find a customer
          <input name="search" type="search" maxLength={100} autoComplete="off" disabled={!!entry} />
        </label>
        <button type="submit" disabled={!ready || !!entry}>
          Find
        </button>
      </form>
      {search === undefined ? null : found.query.isPending ? (
        <Loading what="customers" />
      ) : found.query.isError && found.items.length === 0 ? (
        <Failure error={found.query.error} retry={() => void found.query.refetch()} />
      ) : found.items.length === 0 ? (
        <Empty>No customer of yours matches.</Empty>
      ) : (
        <>
          <form method="post" onSubmit={review} noValidate>
            <fieldset disabled={!!entry}>
              <legend>Customer</legend>
              {found.items.map((item) => (
                <label key={item.customerId}>
                  <input
                    type="radio"
                    name="customer"
                    checked={customer?.customerId === item.customerId}
                    disabled={item.status !== 'active'}
                    onChange={() => setCustomer(item)}
                  />
                  {item.fullName} — {item.phone ?? 'no phone'}
                  {item.status === 'active' ? '' : ' (inactive)'}
                </label>
              ))}
              <label>
                Cash collected (NGN)
                <input
                  name="amount"
                  inputMode="decimal"
                  autoComplete="off"
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                />
              </label>
              {message ? (
                <p className="state-error" role="alert">
                  {message}
                </p>
              ) : null}
              {entry ? null : (
                <button type="submit" disabled={!ready}>
                  Review
                </button>
              )}
            </fieldset>
          </form>
          {entry ? null : <More query={found.query} />}
        </>
      )}
      {done ? <p role="status">{done}</p> : null}
      {entry ? (
        <div role="group" aria-label="Confirm the entry">
          <p>
            Record {formatMoney({ amountMinor: entry.amountMinor, currency: 'NGN' })} collected from{' '}
            {entry.customer.fullName}?
          </p>
          <button type="button" className="primary" disabled={busy} onClick={() => void record(entry)}>
            {busy ? 'Recording…' : uncertain ? 'Retry this entry' : 'Confirm and record'}
          </button>{' '}
          {uncertain ? null : (
            <button type="button" disabled={busy} onClick={() => setEntry(undefined)}>
              Back to entry
            </button>
          )}
        </div>
      ) : null}
    </>
  );
}
