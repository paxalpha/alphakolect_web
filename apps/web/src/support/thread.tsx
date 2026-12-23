'use client';

import type { Schemas } from '../api/client';
import { useRef, useState, type FormEvent } from 'react';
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

/**
 * One idempotency key for one thing said: the same words sent again after a lost answer keep their key, so the server
 * keeps one; changed words, or a send that succeeded, get a new one.
 */
export function useRequestKey() {
  const attempt = useRef<{ of: string; key: string }>(undefined);
  return {
    keyFor: (content: string) => {
      if (attempt.current?.of !== content) attempt.current = { of: content, key: crypto.randomUUID() };
      return attempt.current.key;
    },
    done: () => {
      attempt.current = undefined;
    },
  };
}

export function Reply({ send }: { send: (message: string, key: string) => Promise<unknown> }) {
  const request = useRequestKey();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<unknown>();

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSending(true);
    setError(undefined);
    try {
      await send(text, request.keyFor(text));
      request.done();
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
