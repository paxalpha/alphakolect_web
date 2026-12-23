import { z } from 'zod';
import { cursorPage, ErrorResponse, Id, PageQuery } from '../primitives.js';
import { defineEndpoint } from '../registry.js';
import { Timestamp } from './merchant.js';

// In-app notices (P12): the caller's own, whoever they are. Every operation answers only for the session's person,
// audience and business; another person's or business's notice is not found. A notice carries words, never a link with
// a credential.

const error = (description: string) => ({ description, schema: ErrorResponse });
const ownSession = { audience: 'authenticated', security: ['cookieSession'] } as const;

export const Notification = z
  .object({
    id: Id,
    type: z.string(),
    title: z.string(),
    body: z.string(),
    createdAt: Timestamp,
    readAt: Timestamp.nullable(),
  })
  .meta({ id: 'Notification' });
export type Notification = z.infer<typeof Notification>;

export const NotificationListQuery = PageQuery.extend({
  unread: z.enum(['true', 'false']).optional().meta({ description: 'Only unread notices when "true"' }),
});
export type NotificationListQuery = z.infer<typeof NotificationListQuery>;

export const NotificationList = cursorPage(Notification).meta({ id: 'NotificationList' });
export type NotificationList = z.infer<typeof NotificationList>;

export const UnreadCount = z.object({ unread: z.number().int().min(0) }).meta({ id: 'UnreadCount' });
export type UnreadCount = z.infer<typeof UnreadCount>;

export const listNotifications = defineEndpoint({
  id: 'listNotifications',
  method: 'get',
  path: '/v1/notifications',
  authorization: { class: 'self' },
  ...ownSession,
  summary: 'The caller’s own notices, newest first',
  request: { query: NotificationListQuery },
  responses: {
    200: { description: 'One page of notices', schema: NotificationList },
    400: error('VALIDATION_ERROR or INVALID_CURSOR'),
  },
});

export const getUnreadNotificationCount = defineEndpoint({
  id: 'getUnreadNotificationCount',
  method: 'get',
  path: '/v1/notifications/unread-count',
  authorization: { class: 'self' },
  ...ownSession,
  summary: 'How many of the caller’s notices are unread',
  responses: { 200: { description: 'The count', schema: UnreadCount } },
});

export const markNotificationRead = defineEndpoint({
  id: 'markNotificationRead',
  method: 'post',
  path: '/v1/notifications/{notificationId}/read',
  authorization: { class: 'self' },
  ...ownSession,
  summary: 'Mark one of the caller’s notices read',
  request: { params: z.object({ notificationId: Id }) },
  responses: {
    204: { description: 'Read' },
    404: error('NOT_FOUND — also another person’s or another business’s notice'),
  },
});

export const markAllNotificationsRead = defineEndpoint({
  id: 'markAllNotificationsRead',
  method: 'post',
  path: '/v1/notifications/read-all',
  authorization: { class: 'self' },
  ...ownSession,
  summary: 'Mark all of the caller’s notices read',
  responses: { 204: { description: 'Read' } },
});
