'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { useCan } from '../session/signed-in';
import { More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';
import { Announcements, Faqs } from './content';
import { Messages, Reply, stateNames, useRequestKey } from './thread';

// A business's tickets to AlphaKolect. What is offered follows the permission; the API decides each request again.

const NO_ACCESS = 'Your role does not include support tickets. Ask the business owner if you need it.';
const categories: Record<Schemas['SupportTicket']['category'], string> = {
  account: 'Signing in and accounts',
  billing: 'Billing',
  wallet: 'Wallet and money',
  kyc: 'Verification',
  other: 'Something else',
};

export function SupportTickets() {
  const read = useCan('merchant.support.read');
  const create = useCan('merchant.support.create');
  return (
    <>
      <h1>Support</h1>
      {read ? <Announcements /> : null}
      {read ? <Faqs /> : null}
      {create ? <NewTicket /> : null}
      {read ? <TicketList /> : <p role="alert">{NO_ACCESS}</p>}
    </>
  );
}

function NewTicket() {
  const cache = useQueryClient();
  const [error, setError] = useState<unknown>();
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const request = useRequestKey();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setSending(true);
    setError(undefined);
    setSent(false);
    const body = {
      category: String(data.get('category')) as Schemas['SupportTicket']['category'],
      subject: String(data.get('subject')),
      message: String(data.get('message')),
    };
    try {
      await unwrap(
        api().POST('/v1/merchant/support/tickets', {
          params: { header: { 'idempotency-key': request.keyFor(JSON.stringify(body)) } },
          body,
        }),
      );
      request.done();
      form.reset();
      setSent(true);
      await cache.invalidateQueries({ queryKey: ['support'] });
    } catch (problem) {
      setError(problem);
    }
    setSending(false);
  }

  return (
    <section aria-label="New ticket">
      <h2>Ask AlphaKolect</h2>
      <p>
        Do not send passwords, PINs, card details, codes or identity documents. We will never ask for them.
      </p>
      <form method="post" onSubmit={(event) => void submit(event)}>
        <label>
          About
          <select name="category" defaultValue="other">
            {Object.entries(categories).map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Subject
          <input name="subject" maxLength={150} required />
        </label>
        <label>
          Message
          <textarea name="message" maxLength={5000} required />
        </label>
        {error ? <Failure error={error} /> : null}
        {sent ? <p role="status">Your ticket was sent.</p> : null}
        <button type="submit" disabled={sending}>
          Send ticket
        </button>
      </form>
    </section>
  );
}

function TicketList() {
  const { query, items } = useCursorPages(['support', 'tickets'], (cursor) =>
    unwrap(api().GET('/v1/merchant/support/tickets', { params: { query: { cursor, limit: 20 } } })),
  );
  if (query.isPending) return <Loading what="your tickets" />;
  if (query.isError && items.length === 0)
    return <Failure error={query.error} retry={() => void query.refetch()} />;
  if (items.length === 0) return <Empty>No tickets yet.</Empty>;
  return (
    <>
      <ul aria-label="Tickets">
        {items.map((ticket) => (
          <li key={ticket.id}>
            <a href={`/support/${ticket.id}`}>{ticket.subject}</a> · {stateNames[ticket.state]}
          </li>
        ))}
      </ul>
      <More query={query} />
    </>
  );
}

export function SupportTicket({ ticketId }: { ticketId: string }) {
  const read = useCan('merchant.support.read');
  const create = useCan('merchant.support.create');
  const ticket = useQuery({
    queryKey: ['support', 'ticket', ticketId],
    enabled: read,
    queryFn: () =>
      unwrap(api().GET('/v1/merchant/support/tickets/{ticketId}', { params: { path: { ticketId } } })),
  });
  if (!read) return <p role="alert">{NO_ACCESS}</p>;
  if (ticket.isPending) return <Loading what="the ticket" />;
  if (ticket.isError) return <Failure error={ticket.error} retry={() => void ticket.refetch()} />;
  return (
    <>
      <a href="/support">All tickets</a>
      <h1>{ticket.data.subject}</h1>
      <p>State: {stateNames[ticket.data.state]}</p>
      <Messages messages={ticket.data.messages} team="Your business" />
      {ticket.data.state === 'closed' ? (
        <p>This ticket is closed. Open a new one if you need more help.</p>
      ) : create ? (
        <Reply
          send={async (message, key) => {
            await unwrap(
              api().POST('/v1/merchant/support/tickets/{ticketId}/messages', {
                params: { path: { ticketId }, header: { 'idempotency-key': key } },
                body: { message },
              }),
            );
            await ticket.refetch();
          }}
        />
      ) : null}
    </>
  );
}
