'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { Failure, Loading } from '../ui/states';

// What AlphaKolect tells a business: current announcements and the published FAQs. Plain text, shown escaped.

export function Announcements() {
  const list = useQuery({
    queryKey: ['support', 'announcements'],
    queryFn: () => unwrap(api().GET('/v1/merchant/support/announcements')),
  });
  if (list.isPending) return <Loading what="announcements" />;
  if (list.isError) return <Failure error={list.error} retry={() => void list.refetch()} />;
  if (list.data.items.length === 0) return null;
  return (
    <section aria-label="Announcements">
      <h2>Announcements</h2>
      {list.data.items.map((item) => (
        <article key={item.id}>
          <h3>{item.title}</h3>
          <p style={{ whiteSpace: 'pre-wrap' }}>{item.body}</p>
        </article>
      ))}
    </section>
  );
}

export function Faqs() {
  const list = useQuery({
    queryKey: ['support', 'faqs'],
    queryFn: () => unwrap(api().GET('/v1/merchant/support/faqs')),
  });
  if (list.isPending) return <Loading what="common questions" />;
  if (list.isError) return <Failure error={list.error} retry={() => void list.refetch()} />;
  if (list.data.items.length === 0) return null;
  return (
    <section aria-label="Common questions">
      <h2>Common questions</h2>
      {list.data.items.map((item) => (
        <details key={item.id}>
          <summary>{item.question}</summary>
          <p style={{ whiteSpace: 'pre-wrap' }}>{item.answer}</p>
        </details>
      ))}
    </section>
  );
}
