'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { ApiError, unwrap } from '../api/errors';
import { refusalMessage } from '../api/messages';
import { formatMoney, parseAmount } from '../money';
import { More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';
import { useHydrated } from '../ui/use-hydrated';
import { visit } from '../ui/visit';
import { agentApi } from './agent-client';

const ENDED = 'Your session has ended. Sign in again.';

type Customer = { customerId: string; fullName: string; phone: string | null };
/** One thing the agent has chosen to record. Its key makes a repeat of it the same entry, never a second one. */
type Entry = { customer: Customer; amountMinor: string; key: string };

/** A 401 from any read means the session is over, and the page's session ends with it. */
function useEndedBy(error: unknown, onEnded: (why: string) => void) {
  useEffect(() => {
    if (error instanceof ApiError && error.status === 401) onEnded(ENDED);
  }, [error, onEnded]);
}

function useAgent(token: string, onEnded: (why: string) => void) {
  const client = useMemo(() => agentApi(token), [token]);
  /** A failed call: a 401 means the session is over, which ends the page's session too. */
  const failed = (error: unknown): string => {
    if (error instanceof ApiError && error.status === 401) {
      onEnded(ENDED);
      return ENDED;
    }
    return refusalMessage(error);
  };
  return { client, failed };
}

function RecordCollection({ token, onEnded }: { token: string; onEnded: (why: string) => void }) {
  const ready = useHydrated();
  const cache = useQueryClient();
  const { client, failed } = useAgent(token, onEnded);
  const [search, setSearch] = useState<string>();
  const [customer, setCustomer] = useState<Customer>();
  const [entry, setEntry] = useState<Entry>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const [done, setDone] = useState<string>();

  const found = useQuery({
    queryKey: ['agent-customers', search],
    enabled: search !== undefined,
    queryFn: () =>
      unwrap(
        client.GET('/v1/agent/customers', { params: { query: { search: search || undefined, limit: 20 } } }),
      ),
  });

  useEndedBy(found.error, onEnded);

  function review(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setDone(undefined);
    const amountMinor = parseAmount(String(new FormData(event.currentTarget).get('amount')));
    if (!customer) return setMessage('Choose the customer.');
    if (amountMinor === undefined || amountMinor === '0')
      return setMessage('Enter the cash collected, for example 1500 or 1,500.50.');
    setMessage(undefined);
    setEntry({ customer, amountMinor, key: crypto.randomUUID() });
  }

  async function record({ customer: who, amountMinor, key }: Entry) {
    setBusy(true);
    setMessage(undefined);
    try {
      await unwrap(
        client.POST('/v1/agent/collections', {
          params: { header: { 'idempotency-key': key } },
          body: { customerId: who.customerId, amountMinor },
        }),
      );
      setDone(
        `Recorded ${formatMoney({ amountMinor, currency: 'NGN' })} from ${who.fullName}. It now waits for your manager to approve it.`,
      );
      setEntry(undefined);
      setCustomer(undefined);
      await cache.invalidateQueries({ queryKey: ['agent-collections'] });
    } catch (error) {
      const unknown = error instanceof ApiError ? error.status === 0 || error.status >= 500 : true;
      // The entry and its key stay: pressing again repeats the same entry, which the server never records twice.
      setMessage(
        `${failed(error)}${unknown ? ' It may or may not have been recorded. Press Confirm again: the same entry is never recorded twice.' : ''}`,
      );
      if (!unknown) setEntry(undefined);
    }
    setBusy(false);
  }

  return (
    <>
      <form
        method="post"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          setEntry(undefined);
          setCustomer(undefined);
          setSearch(String(new FormData(event.currentTarget).get('search')).trim());
        }}
      >
        <label>
          Find a customer
          <input name="search" type="search" maxLength={100} autoComplete="off" />
        </label>
        <button type="submit" disabled={!ready}>
          Find
        </button>
      </form>
      {search === undefined ? null : found.isPending ? (
        <Loading what="customers" />
      ) : found.isError ? (
        <Failure error={found.error} retry={() => void found.refetch()} />
      ) : found.data.items.length === 0 ? (
        <Empty>No customer of yours matches.</Empty>
      ) : (
        <form method="post" onSubmit={review} noValidate>
          <fieldset disabled={busy}>
            <legend>Customer</legend>
            {found.data.items.map((item) => (
              <label key={item.customerId}>
                <input
                  type="radio"
                  name="customer"
                  checked={customer?.customerId === item.customerId}
                  onChange={() => {
                    setCustomer(item);
                    setEntry(undefined);
                  }}
                />
                {item.fullName} — {item.phone ?? 'no phone'}
              </label>
            ))}
          </fieldset>
          <label>
            Cash collected (NGN)
            <input
              name="amount"
              inputMode="decimal"
              autoComplete="off"
              disabled={busy}
              onChange={() => setEntry(undefined)}
            />
          </label>
          {entry ? null : (
            <button type="submit" disabled={!ready || busy}>
              Review
            </button>
          )}
        </form>
      )}
      {message ? (
        <p className="state-error" role="alert">
          {message}
        </p>
      ) : null}
      {done ? <p role="status">{done}</p> : null}
      {entry ? (
        <div role="group" aria-label="Confirm the entry">
          <p>
            Record {formatMoney({ amountMinor: entry.amountMinor, currency: 'NGN' })} collected from{' '}
            {entry.customer.fullName}?
          </p>
          <button type="button" disabled={busy} onClick={() => void record(entry)}>
            {busy ? 'Recording…' : 'Confirm and record'}
          </button>
        </div>
      ) : null}
    </>
  );
}

const STATUS = { recorded: 'Awaiting approval', approved: 'Approved', cancelled: 'Cancelled' } as const;

function Collections({ token, onEnded }: { token: string; onEnded: (why: string) => void }) {
  const { client } = useAgent(token, onEnded);
  const names = useQuery({
    queryKey: ['agent-names'],
    queryFn: () => unwrap(client.GET('/v1/agent/customers', { params: { query: { limit: 100 } } })),
  });
  const { query, items } = useCursorPages(['agent-collections'], (cursor) =>
    unwrap(client.GET('/v1/agent/collections', { params: { query: { cursor } } })),
  );
  useEndedBy(query.error, onEnded);
  const nameOf = (customerId: string) =>
    names.data?.items.find((item) => item.customerId === customerId)?.fullName ??
    `Customer …${customerId.slice(-6)}`;

  if (query.isPending) return <Loading what="your collections" />;
  if (query.isError && items.length === 0)
    return <Failure error={query.error} retry={() => void query.refetch()} />;
  if (items.length === 0) return <Empty>You have recorded nothing yet.</Empty>;
  return (
    <>
      <div className="table">
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Customer</th>
              <th>Amount</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.collectionId}>
                <td>{item.collectedOn}</td>
                <td>{nameOf(item.customerId)}</td>
                <td>{formatMoney(item.amount)}</td>
                <td>{STATUS[item.status]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <More query={query} />
    </>
  );
}

export function Desk({ token, onEnded }: { token: string; onEnded: (why: string) => void }) {
  const { client } = useAgent(token, onEnded);
  const [leaving, setLeaving] = useState(false);
  const [stillIn, setStillIn] = useState(false);
  const membership = useQuery({
    queryKey: ['agent-membership'],
    queryFn: () => unwrap(client.GET('/v1/agent/membership')),
  });
  useEndedBy(membership.error, onEnded);

  async function signOut() {
    setLeaving(true);
    try {
      await unwrap(client.POST('/v1/auth/logout'));
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 401)) {
        setLeaving(false);
        setStillIn(true);
        return;
      }
    }
    // A full page load: nothing of this session stays in memory.
    visit('/agent');
  }

  if (membership.isPending) return <Loading what="your account" />;
  if (membership.isError) return <Failure error={membership.error} retry={() => void membership.refetch()} />;
  return (
    <>
      <header className="bar">
        <strong>{membership.data.merchant.name}</strong>
        <button type="button" onClick={() => void signOut()} disabled={leaving}>
          Sign out
        </button>
      </header>
      {stillIn ? (
        <p className="state state-error" role="alert">
          Sign-out did not complete: you may still be signed in on this device. Press Sign out again.
        </p>
      ) : null}
      <p>You are signed out if you reload or close this page.</p>
      <section aria-label="Record a collection">
        <h2>Record a collection</h2>
        <RecordCollection token={token} onEnded={onEnded} />
      </section>
      <section aria-label="Your collections">
        <h2>Your collections</h2>
        <Collections token={token} onEnded={onEnded} />
      </section>
    </>
  );
}
