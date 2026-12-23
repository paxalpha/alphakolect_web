'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { More, useCursorPages } from './pages';
import { Empty, Failure, Loading } from './states';

// A person's own notices (P12): the same view for a business's people and the platform team. The server decides whose
// they are from the session.

const KEY = 'notifications';

/** The navigation link, with how many are unread. A count that cannot be read is simply not shown. */
export function NotificationsLink({ href }: { href: string }) {
  const count = useQuery({
    queryKey: [KEY, 'unread'],
    queryFn: () => unwrap(api().GET('/v1/notifications/unread-count')),
    refetchInterval: 60_000,
    retry: false,
  });
  const unread = count.data?.unread ?? 0;
  return <a href={href}>{unread > 0 ? `Notifications (${unread} unread)` : 'Notifications'}</a>;
}

const when = new Intl.DateTimeFormat('en-NG', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Africa/Lagos',
});

export function Notifications() {
  const [onlyUnread, setOnlyUnread] = useState(false);
  const cache = useQueryClient();
  const { query, items } = useCursorPages([KEY, 'list', onlyUnread], (cursor) =>
    unwrap(
      api().GET('/v1/notifications', {
        params: { query: { cursor, limit: 20, unread: onlyUnread ? 'true' : undefined } },
      }),
    ),
  );
  const refresh = () => cache.invalidateQueries({ queryKey: [KEY] });
  const markOne = useMutation({
    mutationFn: (notificationId: string) =>
      unwrap(api().POST('/v1/notifications/{notificationId}/read', { params: { path: { notificationId } } })),
    onSuccess: refresh,
  });
  const markAll = useMutation({
    mutationFn: () => unwrap(api().POST('/v1/notifications/read-all')),
    onSuccess: refresh,
  });

  return (
    <>
      <h1>Notifications</h1>
      <label>
        <input
          type="checkbox"
          checked={onlyUnread}
          onChange={(event) => setOnlyUnread(event.target.checked)}
        />
        Unread only
      </label>
      <button type="button" disabled={markAll.isPending} onClick={() => markAll.mutate()}>
        Mark all as read
      </button>
      {markOne.isError ? <Failure error={markOne.error} /> : null}
      {markAll.isError ? <Failure error={markAll.error} /> : null}
      {query.isPending ? <Loading what="your notifications" /> : null}
      {query.isError && items.length === 0 ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : null}
      {query.isSuccess && items.length === 0 ? <Empty>No notifications.</Empty> : null}
      <ul aria-label="Notifications">
        {items.map((item) => (
          <li key={item.id}>
            <h2>{item.title}</h2>
            <p>{item.body}</p>
            <p className="reference">
              {when.format(new Date(item.createdAt))} · {item.readAt ? 'Read' : 'Unread'}
            </p>
            {item.readAt ? null : (
              <button type="button" disabled={markOne.isPending} onClick={() => markOne.mutate(item.id)}>
                Mark as read
              </button>
            )}
          </li>
        ))}
      </ul>
      <More query={query} />
    </>
  );
}
