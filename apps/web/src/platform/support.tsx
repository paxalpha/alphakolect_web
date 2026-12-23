'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { usePlatformPermission } from './platform-session';
import { More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';
import { Messages, Reply, stateNames } from '../support/thread';

// The platform team's queue and one ticket. Each look is recorded by the server.

const NO_ACCESS = 'Your role cannot read support tickets.';
type State = Schemas['SupportTicket']['state'];
const moves: Record<State, Exclude<State, 'open'>[]> = {
  open: ['in_progress', 'waiting_on_business', 'resolved'],
  in_progress: ['waiting_on_business', 'resolved'],
  waiting_on_business: ['in_progress', 'resolved'],
  resolved: ['in_progress', 'closed'],
  closed: [],
};

export function SupportQueue() {
  const allowed = usePlatformPermission('platform.support.read');
  return (
    <>
      <h1>Support</h1>
      <a href="/platform/support/content">Announcements and FAQs</a>
      {allowed ? <Queue /> : <p role="alert">{NO_ACCESS}</p>}
    </>
  );
}

function Queue() {
  const [state, setState] = useState<State | ''>('');
  const { query, items } = useCursorPages(['platform-support', 'queue', state], (cursor) =>
    unwrap(
      api().GET('/v1/platform/support/tickets', {
        params: { query: { cursor, limit: 20, state: state || undefined } },
      }),
    ),
  );
  return (
    <>
      <label>
        Show
        <select value={state} onChange={(event) => setState(event.target.value as State | '')}>
          <option value="">Every state</option>
          {Object.entries(stateNames).map(([value, name]) => (
            <option key={value} value={value}>
              {name}
            </option>
          ))}
        </select>
      </label>
      {query.isPending ? <Loading what="the queue" /> : null}
      {query.isError && items.length === 0 ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : null}
      {query.isSuccess && items.length === 0 ? <Empty>No tickets.</Empty> : null}
      <ul aria-label="Tickets">
        {items.map((ticket) => (
          <li key={ticket.id}>
            <a href={`/platform/support/${ticket.id}`}>{ticket.subject}</a> · {ticket.merchantName} ·{' '}
            {stateNames[ticket.state]}
          </li>
        ))}
      </ul>
      <More query={query} />
    </>
  );
}

export function PlatformTicket({ ticketId }: { ticketId: string }) {
  const read = usePlatformPermission('platform.support.read');
  const manage = usePlatformPermission('platform.support.manage');
  const [error, setError] = useState<unknown>();
  const ticket = useQuery({
    queryKey: ['platform-support', 'ticket', ticketId],
    enabled: read,
    refetchOnWindowFocus: false,
    queryFn: () =>
      unwrap(api().GET('/v1/platform/support/tickets/{ticketId}', { params: { path: { ticketId } } })),
  });
  if (!read) return <p role="alert">{NO_ACCESS}</p>;
  if (ticket.isPending) return <Loading what="the ticket" />;
  if (ticket.isError) return <Failure error={ticket.error} retry={() => void ticket.refetch()} />;

  async function move(status: Exclude<State, 'open'>) {
    setError(undefined);
    try {
      await unwrap(
        api().POST('/v1/platform/support/tickets/{ticketId}/status', {
          params: { path: { ticketId } },
          body: { status },
        }),
      );
      await ticket.refetch();
    } catch (problem) {
      setError(problem);
    }
  }

  return (
    <>
      <a href="/platform/support">The queue</a>
      <h1>{ticket.data.subject}</h1>
      <p>
        {ticket.data.merchantName} · State: {stateNames[ticket.data.state]}
      </p>
      <Messages messages={ticket.data.messages} team={ticket.data.merchantName} />
      {manage ? (
        <>
          {moves[ticket.data.state].map((status) => (
            <button key={status} type="button" onClick={() => void move(status)}>
              Mark as {stateNames[status].toLowerCase()}
            </button>
          ))}
          {error ? <Failure error={error} /> : null}
          {ticket.data.state === 'closed' ? null : (
            <Reply
              send={async (message, key) => {
                await unwrap(
                  api().POST('/v1/platform/support/tickets/{ticketId}/messages', {
                    params: { path: { ticketId }, header: { 'idempotency-key': key } },
                    body: { message },
                  }),
                );
                await ticket.refetch();
              }}
            />
          )}
        </>
      ) : null}
    </>
  );
}
