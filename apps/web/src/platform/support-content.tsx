'use client';

import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { useRequestKey } from '../support/thread';
import { allPages } from '../ui/pages';
import { Failure, Loading } from '../ui/states';
import { usePlatformPermission } from './platform-session';

// Where the platform team writes announcements and FAQs. Times are typed and shown in West Africa Time, which has
// no summer time.
const WAT_MS = 60 * 60 * 1000;
const instant = (typed: string) => (typed ? new Date(`${typed}:00+01:00`).toISOString() : undefined);
const typedAs = (timestamp: string) => new Date(Date.parse(timestamp) + WAT_MS).toISOString().slice(0, 16);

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
    const only = data
      .getAll('only')
      .join(',')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);
    const body = {
      title: String(data.get('title')),
      body: String(data.get('body')),
      merchantIds: only.length > 0 ? only : undefined,
      publishAt: instant(String(data.get('publishAt'))),
      expiresAt: instant(String(data.get('expiresAt'))),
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
          <Businesses />
          <label>
            Publish at (WAT; empty for now)
            <input name="publishAt" type="datetime-local" />
          </label>
          <label>
            Stop showing at (WAT; empty to keep showing)
            <input name="expiresAt" type="datetime-local" />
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
            {item.expiresAt ? ` · shown until ${typedAs(item.expiresAt).replace('T', ' ')}` : ''}
            {manage ? <EditAnnouncement item={item} saved={() => list.refetch()} /> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Who sees an announcement: ticked by name, none for every business. */
function Businesses() {
  const mayList = usePlatformPermission('platform.merchants.read');
  const businesses = useQuery({
    queryKey: ['platform-merchants', 'every one'],
    enabled: mayList,
    queryFn: () =>
      allPages((cursor) =>
        unwrap(api().GET('/v1/platform/merchants', { params: { query: { cursor, limit: 100 } } })),
      ),
  });
  if (!mayList || businesses.isError)
    return (
      <label>
        Only these businesses (references separated by commas; empty for every business)
        <input name="only" />
      </label>
    );
  return (
    <fieldset>
      <legend>Only these businesses (none ticked: every business)</legend>
      {businesses.isPending ? <Loading what="businesses" /> : null}
      {businesses.data?.map((item) => (
        <label key={item.merchantId}>
          <input type="checkbox" name="only" value={item.merchantId} />
          {item.name}
        </label>
      ))}
    </fieldset>
  );
}

function EditAnnouncement({
  item,
  saved,
}: {
  item: Schemas['PlatformAnnouncement'];
  saved: () => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<unknown>();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setError(undefined);
    try {
      await unwrap(
        api().PUT('/v1/platform/support/announcements/{announcementId}', {
          params: { path: { announcementId: item.id } },
          body: {
            title: String(data.get('title')),
            body: String(data.get('body')),
            expiresAt: instant(String(data.get('expiresAt'))) ?? null,
          },
        }),
      );
      await saved();
      setOpen(false);
    } catch (problem) {
      setError(problem);
    }
  }

  if (!open)
    return (
      <button type="button" aria-label={`Edit ${item.title}`} onClick={() => setOpen(true)}>
        Edit
      </button>
    );
  return (
    <form method="post" aria-label="Edit announcement" onSubmit={(event) => void save(event)}>
      <p>Notices already sent are not changed.</p>
      <label>
        New title
        <input name="title" defaultValue={item.title} maxLength={150} required />
      </label>
      <label>
        New words
        <textarea name="body" defaultValue={item.body} maxLength={5000} required />
      </label>
      <label>
        Stop showing at (WAT; empty to keep showing)
        <input
          name="expiresAt"
          type="datetime-local"
          defaultValue={item.expiresAt ? typedAs(item.expiresAt) : ''}
        />
      </label>
      {error ? <Failure error={error} /> : null}
      <button type="submit">Save announcement</button>{' '}
      <button type="button" onClick={() => setOpen(false)}>
        Cancel
      </button>
    </form>
  );
}

function EditFaq({ faq, saved }: { faq: Schemas['Faq']; saved: () => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<unknown>();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setError(undefined);
    try {
      await unwrap(
        api().PUT('/v1/platform/support/faqs/{faqId}', {
          params: { path: { faqId: faq.id } },
          body: {
            question: String(data.get('question')),
            answer: String(data.get('answer')),
            position: (form.elements.namedItem('position') as HTMLInputElement).valueAsNumber,
            published: faq.published,
          },
        }),
      );
      await saved();
      setOpen(false);
    } catch (problem) {
      setError(problem);
    }
  }

  if (!open)
    return (
      <button type="button" aria-label={`Edit ${faq.question}`} onClick={() => setOpen(true)}>
        Edit
      </button>
    );
  return (
    <form method="post" aria-label="Edit question" onSubmit={(event) => void save(event)}>
      <label>
        New question
        <input name="question" defaultValue={faq.question} maxLength={200} required />
      </label>
      <label>
        New answer
        <textarea name="answer" defaultValue={faq.answer} maxLength={5000} required />
      </label>
      <label>
        Place in the list
        <input name="position" type="number" min={1} step={1} defaultValue={faq.position} required />
      </label>
      {error ? <Failure error={error} /> : null}
      <button type="submit">Save question</button>{' '}
      <button type="button" onClick={() => setOpen(false)}>
        Cancel
      </button>
    </form>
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
              <>
                <button type="button" onClick={() => void show(faq)}>
                  {faq.published ? 'Hide' : 'Show'}
                </button>{' '}
                <EditFaq faq={faq} saved={() => list.refetch()} />
              </>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
