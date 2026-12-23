import type { NotificationList, NotificationListQuery, UnreadCount } from '@alphakolect/contracts';
import type { RequestHandler } from 'express';
import type { Db } from '../../platform/db.js';
import { notFound } from '../../platform/errors.js';
import { decodeCursor, pageOf, POSITION_AT, type Positioned } from '../../platform/pagination.js';

// /v1/notifications (contracts: packages/contracts/src/endpoints/notifications.ts). The session is authenticated and
// re-validated by the router; the database answers for that session's person, audience and business, and for no other,
// so nothing here names a person or a business.

type Row = Positioned & {
  type: string;
  title: string;
  body: string;
  read_at: Date | null;
  created_at: Date;
};

export function notificationHandlers({ db }: { db: Db }) {
  const listNotifications: RequestHandler = async (req, res) => {
    const query = req.query as unknown as NotificationListQuery;
    const unread = query.unread === 'true';
    // a cursor is this person's list's, with this filter
    const scope = `listNotifications|${req.auth!.identityId}|${unread}`;
    const after = decodeCursor(query.cursor, scope);
    const rows = await db.query<Row>(
      `SELECT id, type, title, body, read_at, created_at, ${POSITION_AT}
         FROM notifications.list_notifications($1, $2, $3, $4, $5)`,
      [req.auth!.sessionId, unread, after?.at ?? null, after?.id ?? null, query.limit],
    );
    const body: NotificationList = pageOf(rows, query.limit, scope, (r) => ({
      id: r.id,
      type: r.type,
      title: r.title,
      body: r.body,
      createdAt: r.created_at.toISOString(),
      readAt: r.read_at?.toISOString() ?? null,
    }));
    res.json(body);
  };

  const getUnreadNotificationCount: RequestHandler = async (req, res) => {
    const [row] = await db.query<{ n: number }>('SELECT notifications.unread_count($1) AS n', [
      req.auth!.sessionId,
    ]);
    const body: UnreadCount = { unread: row!.n };
    res.json(body);
  };

  const markNotificationRead: RequestHandler = async (req, res) => {
    const [row] = await db.query<{ r: string }>('SELECT notifications.mark_read($1, $2) AS r', [
      req.auth!.sessionId,
      String(req.params.notificationId),
    ]);
    if (row!.r !== 'read') throw notFound('No such notice');
    res.status(204).end();
  };

  const markAllNotificationsRead: RequestHandler = async (req, res) => {
    await db.query('SELECT notifications.mark_all_read($1)', [req.auth!.sessionId]);
    res.status(204).end();
  };

  return { listNotifications, getUnreadNotificationCount, markNotificationRead, markAllNotificationsRead };
}
