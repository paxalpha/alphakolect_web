'use client';

import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { useRequestKey } from '../support/thread';
import { Failure, Loading } from '../ui/states';
import { usePlatformPermission } from './platform-session';

// Where the platform team writes announcements and FAQs.

export function SupportContent() {
  const read = usePlatformPermission('platform.support.read');
  const manage = usePlatformPermission('platform.support.manage');
  return (
    <>
      <h1>Announcements and FAQs</h1>
      {read ? (
        <>
          <Announcements manage={manage} />
          <Faqs manage={manage} />
        </>
      ) : (
        <p role="alert">Your role cannot read support content.</p>
      )}
    </>
  );
}

function Announcements({ manage }: { manage: boolean }) {
  const [error, setError] = useState<unknown>();
  const request = useRequestKey();
  const list = useQuery({
    queryKey: ['platform-support', 'announcements'],
    queryFn: () => unwrap(api().GET('/v1/platform/support/announcements')),
  });

  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const only = String(data.get('only'))
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);
    const body = {
      title: String(data.get('title')),
      body: String(data.get('body')),
      merchantIds: only.length > 0 ? only : undefined,
    };
    setError(undefined);
    try {
      await unwrap(
        api().POST('/v1/platform/support/announcements', {
          params: { header: { 'idempotency-key': request.keyFor(JSON.stringify(body)) } },
          body,
        }),
      );
      request.done();
      form.reset();
      await list.refetch();
    } catch (problem) {
      setError(problem);
    }
  }

  return (
    <section aria-label="Announcements">
      <h2>Announcements</h2>
      {manage ? (
        <form method="post" onSubmit={(event) => void publish(event)}>
          <p>Do not put anything about a person, a customer or money in an announcement.</p>
          <label>
            Title
            <input name="title" maxLength={150} required />
          </label>
          <label>
            Words
            <textarea name="body" maxLength={5000} required />
          </label>
          <label>
            Only these businesses (references separated by commas; empty for every business)
            <input name="only" />
          </label>
          {error ? <Failure error={error} /> : null}
          <button type="submit">Publish announcement</button>
        </form>
      ) : null}
      {list.isPending ? <Loading what="announcements" /> : null}
      {list.isError ? <Failure error={list.error} retry={() => void list.refetch()} /> : null}
      <ul aria-label="Published announcements">
        {list.data?.items.map((item) => (
          <li key={item.id}>
            {item.title} · {item.allBusinesses ? 'every business' : 'chosen businesses'} ·{' '}
            {item.toldAt ? 'owners told' : 'owners not yet told'}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Faqs({ manage }: { manage: boolean }) {
  const [error, setError] = useState<unknown>();
  const request = useRequestKey();
  const list = useQuery({
    queryKey: ['platform-support', 'faqs'],
    queryFn: () => unwrap(api().GET('/v1/platform/support/faqs')),
  });

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const body = {
      question: String(data.get('question')),
      answer: String(data.get('answer')),
      position: (list.data?.items.length ?? 0) + 1,
      published: true,
    };
    setError(undefined);
    try {
      await unwrap(
        api().POST('/v1/platform/support/faqs', {
          params: { header: { 'idempotency-key': request.keyFor(JSON.stringify(body)) } },
          body,
        }),
      );
      request.done();
      form.reset();
      await list.refetch();
    } catch (problem) {
      setError(problem);
    }
  }

  async function show(faq: {
    id: string;
    question: string;
    answer: string;
    position: number;
    published: boolean;
  }) {
    setError(undefined);
    try {
      await unwrap(
        api().PUT('/v1/platform/support/faqs/{faqId}', {
          params: { path: { faqId: faq.id } },
          body: {
            question: faq.question,
            answer: faq.answer,
            position: faq.position,
            published: !faq.published,
          },
        }),
      );
      await list.refetch();
    } catch (problem) {
      setError(problem);
    }
  }

  return (
    <section aria-label="FAQs">
      <h2>FAQs</h2>
      {manage ? (
        <form method="post" onSubmit={(event) => void add(event)}>
          <label>
            Question
            <input name="question" maxLength={200} required />
          </label>
          <label>
            Answer
            <textarea name="answer" maxLength={5000} required />
          </label>
          <button type="submit">Add question</button>
        </form>
      ) : null}
      {error ? <Failure error={error} /> : null}
      {list.isPending ? <Loading what="FAQs" /> : null}
      {list.isError ? <Failure error={list.error} retry={() => void list.refetch()} /> : null}
      <ul aria-label="Questions">
        {list.data?.items.map((faq) => (
          <li key={faq.id}>
            {faq.question} · {faq.published ? 'shown' : 'hidden'}
            {manage ? (
              <button type="button" onClick={() => void show(faq)}>
                {faq.published ? 'Hide' : 'Show'}
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
