'use client';

import type { Schemas } from '../api/client';
import { useState, type FormEvent } from 'react';
import { Failure } from '../ui/states';

// What both sides of a ticket show: its messages, and a box to answer. Text is plain text: React escapes it, and line
// breaks are kept by the style, never by turning it into markup.

const when = new Intl.DateTimeFormat('en-NG', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Africa/Lagos',
});

export const stateNames: Record<Schemas['SupportTicket']['state'], string> = {
  open: 'Open',
  in_progress: 'In progress',
  waiting_on_business: 'Waiting for the business',
  resolved: 'Resolved',
  closed: 'Closed',
};

export function Messages({ messages, team }: { messages: Schemas['SupportMessage'][]; team: string }) {
  return (
    <ol aria-label="Messages">
      {messages.map((message) => (
        <li key={message.id}>
          <p>
            <strong>{message.fromPlatform ? 'AlphaKolect support' : team}</strong> ·{' '}
            {when.format(new Date(message.createdAt))}
          </p>
          <p style={{ whiteSpace: 'pre-wrap' }}>{message.body}</p>
        </li>
      ))}
    </ol>
  );
}

export function Reply({ send }: { send: (message: string) => Promise<unknown> }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<unknown>();

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSending(true);
    setError(undefined);
    try {
      await send(text);
      setText('');
    } catch (problem) {
      setError(problem);
    }
    setSending(false);
  }

  return (
    <form method="post" onSubmit={(event) => void submit(event)}>
      <label>
        Your reply
        <textarea value={text} onChange={(event) => setText(event.target.value)} maxLength={5000} required />
      </label>
      {error ? <Failure error={error} /> : null}
      <button type="submit" disabled={sending}>
        Send reply
      </button>
    </form>
  );
}
