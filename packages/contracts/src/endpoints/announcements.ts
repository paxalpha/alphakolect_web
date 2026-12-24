import { z } from 'zod';
import { ErrorResponse, Id, IdempotencyKeyHeader } from '../primitives.js';
import { defineEndpoint } from '../registry.js';
import { Timestamp } from './merchant.js';

// Announcements and FAQs (P12 §4.6): the platform team writes them, a business's people read them. Plain text with no
// personal data.

const error = (description: string) => ({ description, schema: ErrorResponse });
const merchantRead = {
  audience: 'merchant',
  security: ['cookieSession'],
  authorization: { class: 'permission', permission: 'merchant.support.read', branchScope: 'merchant_wide' },
} as const;
const team = (permission: 'platform.support.read' | 'platform.support.manage') =>
  ({
    audience: 'platform',
    security: ['cookieSession'],
    authorization: { class: 'permission', permission, branchScope: 'merchant_wide' },
  }) as const;
const forbidden = { 403: error('FORBIDDEN — the caller does not hold the permission') };
const invalid = { 400: error('VALIDATION_ERROR') };
const notFound = { 404: error('NOT_FOUND') };

// eslint-disable-next-line no-control-regex -- refusing control characters is the point
const ONE_LINE = /^[^\u0000-\u001f\u007f]*$/;
// eslint-disable-next-line no-control-regex -- refusing control characters is the point
const PLAIN = /^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/;
const line = (max: number) => z.string().trim().min(1).max(max).regex(ONE_LINE, 'must be one line');
const text = z
  .string()
  .max(5000)
  .regex(PLAIN, 'must be plain text')
  .refine((value) => value.trim().length > 0, 'must not be empty');

export const Announcement = z
  .object({
    id: Id,
    title: z.string(),
    body: z.string(),
    publishAt: Timestamp,
    expiresAt: Timestamp.nullable(),
  })
  .meta({ id: 'Announcement' });
export type Announcement = z.infer<typeof Announcement>;
export const AnnouncementList = z.object({ items: z.array(Announcement) }).meta({ id: 'AnnouncementList' });
export type AnnouncementList = z.infer<typeof AnnouncementList>;

export const PlatformAnnouncement = Announcement.extend({
  allBusinesses: z.boolean(),
  /** Set when every targeted business's owner has been told. */
  toldAt: Timestamp.nullable(),
}).meta({ id: 'PlatformAnnouncement' });
export type PlatformAnnouncement = z.infer<typeof PlatformAnnouncement>;
export const PlatformAnnouncementList = z
  .object({ items: z.array(PlatformAnnouncement) })
  .meta({ id: 'PlatformAnnouncementList' });
export type PlatformAnnouncementList = z.infer<typeof PlatformAnnouncementList>;

export const PublishAnnouncementRequest = z.object({
  title: line(150),
  body: text,
  /** Omitted: every business. */
  merchantIds: z.array(Id).min(1).max(100).optional(),
  publishAt: Timestamp.optional(),
  expiresAt: Timestamp.optional(),
});
export type PublishAnnouncementRequest = z.infer<typeof PublishAnnouncementRequest>;
export const UpdateAnnouncementRequest = z.object({
  title: line(150),
  body: text,
  expiresAt: Timestamp.nullable(),
});
export type UpdateAnnouncementRequest = z.infer<typeof UpdateAnnouncementRequest>;

export const Faq = z
  .object({
    id: Id,
    question: z.string(),
    answer: z.string(),
    position: z.number().int(),
    published: z.boolean(),
  })
  .meta({ id: 'Faq' });
export type Faq = z.infer<typeof Faq>;
export const FaqList = z.object({ items: z.array(Faq) }).meta({ id: 'FaqList' });
export type FaqList = z.infer<typeof FaqList>;
export const FaqRequest = z.object({
  question: line(200),
  answer: text,
  position: z.number().int().min(0).max(10000),
  published: z.boolean(),
});
export type FaqRequest = z.infer<typeof FaqRequest>;

export const listAnnouncements = defineEndpoint({
  id: 'listAnnouncements',
  method: 'get',
  path: '/v1/merchant/support/announcements',
  ...merchantRead,
  summary: 'Current announcements for the business, newest first',
  responses: { 200: { description: 'Announcements', schema: AnnouncementList }, ...forbidden },
});
export const listFaqs = defineEndpoint({
  id: 'listFaqs',
  method: 'get',
  path: '/v1/merchant/support/faqs',
  ...merchantRead,
  summary: 'The published FAQs',
  responses: { 200: { description: 'FAQs', schema: FaqList }, ...forbidden },
});
export const listPlatformAnnouncements = defineEndpoint({
  id: 'listPlatformAnnouncements',
  method: 'get',
  path: '/v1/platform/support/announcements',
  ...team('platform.support.read'),
  summary: 'Every announcement, newest first',
  responses: { 200: { description: 'Announcements', schema: PlatformAnnouncementList }, ...forbidden },
});
export const publishAnnouncement = defineEndpoint({
  id: 'publishAnnouncement',
  method: 'post',
  path: '/v1/platform/support/announcements',
  ...team('platform.support.manage'),
  summary: 'Publish an announcement, now or later',
  request: { headers: IdempotencyKeyHeader, body: PublishAnnouncementRequest },
  responses: {
    201: { description: 'Published', schema: z.object({ id: Id }) },
    ...invalid,
    ...forbidden,
    409: error('IDEMPOTENCY_KEY_REUSED'),
  },
});
export const updateAnnouncement = defineEndpoint({
  id: 'updateAnnouncement',
  method: 'put',
  path: '/v1/platform/support/announcements/{announcementId}',
  ...team('platform.support.manage'),
  summary: 'Change an announcement’s words or end; notices already sent are unchanged',
  request: { params: z.object({ announcementId: Id }), body: UpdateAnnouncementRequest },
  responses: { 204: { description: 'Changed' }, ...invalid, ...forbidden, ...notFound },
});
export const listPlatformFaqs = defineEndpoint({
  id: 'listPlatformFaqs',
  method: 'get',
  path: '/v1/platform/support/faqs',
  ...team('platform.support.read'),
  summary: 'Every FAQ, published or not',
  responses: { 200: { description: 'FAQs', schema: FaqList }, ...forbidden },
});
export const createFaq = defineEndpoint({
  id: 'createFaq',
  method: 'post',
  path: '/v1/platform/support/faqs',
  ...team('platform.support.manage'),
  summary: 'Add a FAQ',
  request: { headers: IdempotencyKeyHeader, body: FaqRequest },
  responses: {
    201: { description: 'Added', schema: z.object({ id: Id }) },
    ...invalid,
    ...forbidden,
    409: error('IDEMPOTENCY_KEY_REUSED'),
  },
});
export const updateFaq = defineEndpoint({
  id: 'updateFaq',
  method: 'put',
  path: '/v1/platform/support/faqs/{faqId}',
  ...team('platform.support.manage'),
  summary: 'Change a FAQ, or publish or withdraw it',
  request: { params: z.object({ faqId: Id }), body: FaqRequest },
  responses: { 204: { description: 'Changed' }, ...invalid, ...forbidden, ...notFound },
});
