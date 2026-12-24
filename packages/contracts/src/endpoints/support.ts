import { z } from 'zod';
import { cursorPage, ErrorResponse, Id, IdempotencyKeyHeader, PageQuery } from '../primitives.js';
import { defineEndpoint } from '../registry.js';
import { Timestamp } from './merchant.js';

// Support tickets (P12 §4.6): a business asks AlphaKolect, and the platform team answers. Text is plain text, shown
// escaped, and never copied into the activity record or a notice.

const error = (description: string) => ({ description, schema: ErrorResponse });
const merchantSession = { audience: 'merchant', security: ['cookieSession'] } as const;
const platformSession = { audience: 'platform', security: ['cookieSession'] } as const;
const merchant = (permission: 'merchant.support.read' | 'merchant.support.create') =>
  ({ class: 'permission', permission, branchScope: 'merchant_wide' }) as const;
const platform = (permission: 'platform.support.read' | 'platform.support.manage') =>
  ({ class: 'permission', permission, branchScope: 'merchant_wide' }) as const;

const forbidden = { 403: error('FORBIDDEN — the caller does not hold the permission') };
const invalid = { 400: error('VALIDATION_ERROR') };
const notFound = { 404: error('NOT_FOUND — also another business’s ticket') };

export const SupportCategory = z.enum(['billing', 'wallet', 'account', 'kyc', 'other']);
export type SupportCategory = z.infer<typeof SupportCategory>;
export const SupportTicketState = z.enum([
  'open',
  'in_progress',
  'waiting_on_business',
  'resolved',
  'closed',
]);
export type SupportTicketState = z.infer<typeof SupportTicketState>;

const Subject = z
  .string()
  .trim()
  .min(1)
  .max(150)
  // eslint-disable-next-line no-control-regex -- refusing control characters is the point
  .regex(/^[^\u0000-\u001f\u007f]*$/, 'must be one line of plain text');
const Body = z
  .string()
  .max(5000)
  // eslint-disable-next-line no-control-regex -- refusing control characters is the point
  .regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/, 'must be plain text')
  .refine((text) => text.trim().length > 0, 'must not be empty');

export const SupportTicket = z
  .object({
    id: Id,
    category: SupportCategory,
    subject: z.string(),
    state: SupportTicketState,
    createdAt: Timestamp,
    updatedAt: Timestamp,
  })
  .meta({ id: 'SupportTicket' });
export type SupportTicket = z.infer<typeof SupportTicket>;

export const SupportMessage = z
  .object({ id: Id, fromPlatform: z.boolean(), body: z.string(), createdAt: Timestamp })
  .meta({ id: 'SupportMessage' });
export type SupportMessage = z.infer<typeof SupportMessage>;

export const SupportTicketDetail = SupportTicket.extend({ messages: z.array(SupportMessage) }).meta({
  id: 'SupportTicketDetail',
});
export type SupportTicketDetail = z.infer<typeof SupportTicketDetail>;

export const PlatformSupportTicket = SupportTicket.extend({
  merchantId: Id,
  merchantName: z.string(),
}).meta({ id: 'PlatformSupportTicket' });
export type PlatformSupportTicket = z.infer<typeof PlatformSupportTicket>;

export const PlatformSupportTicketDetail = PlatformSupportTicket.extend({
  messages: z.array(SupportMessage),
}).meta({ id: 'PlatformSupportTicketDetail' });
export type PlatformSupportTicketDetail = z.infer<typeof PlatformSupportTicketDetail>;

export const SupportTicketList = cursorPage(SupportTicket).meta({ id: 'SupportTicketList' });
export type SupportTicketList = z.infer<typeof SupportTicketList>;
export const PlatformSupportTicketList = cursorPage(PlatformSupportTicket).meta({
  id: 'PlatformSupportTicketList',
});
export type PlatformSupportTicketList = z.infer<typeof PlatformSupportTicketList>;

export const OpenSupportTicketRequest = z.object({
  category: SupportCategory,
  subject: Subject,
  message: Body,
});
export type OpenSupportTicketRequest = z.infer<typeof OpenSupportTicketRequest>;
export const SupportReplyRequest = z.object({ message: Body });
export type SupportReplyRequest = z.infer<typeof SupportReplyRequest>;
export const SupportStatusRequest = z.object({
  status: z.enum(['in_progress', 'waiting_on_business', 'resolved', 'closed']),
});
export type SupportStatusRequest = z.infer<typeof SupportStatusRequest>;
export const SupportHoldRequest = z.object({
  held: z.boolean(),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(300)
    // eslint-disable-next-line no-control-regex -- refusing control characters is the point
    .regex(/^[^\u0000-\u001f\u007f]*$/, 'must be one line of plain text'),
});
export type SupportHoldRequest = z.infer<typeof SupportHoldRequest>;
export const PlatformSupportQuery = PageQuery.extend({ state: SupportTicketState.optional() });
export type PlatformSupportQuery = z.infer<typeof PlatformSupportQuery>;

const ticketParams = z.object({ ticketId: Id });

export const listSupportTickets = defineEndpoint({
  id: 'listSupportTickets',
  method: 'get',
  path: '/v1/merchant/support/tickets',
  authorization: merchant('merchant.support.read'),
  ...merchantSession,
  summary: 'The business’s support tickets, newest change first',
  request: { query: PageQuery },
  responses: {
    200: { description: 'One page of tickets', schema: SupportTicketList },
    400: error('VALIDATION_ERROR or INVALID_CURSOR'),
    ...forbidden,
  },
});

export const openSupportTicket = defineEndpoint({
  id: 'openSupportTicket',
  method: 'post',
  path: '/v1/merchant/support/tickets',
  authorization: merchant('merchant.support.create'),
  ...merchantSession,
  summary: 'Open a ticket to AlphaKolect support',
  request: { headers: IdempotencyKeyHeader, body: OpenSupportTicketRequest },
  responses: {
    201: { description: 'The ticket; to a repeated request, as it is now', schema: SupportTicket },
    ...invalid,
    ...forbidden,
    404: error('NOT_FOUND — the Idempotency-Key made a ticket the caller can no longer open'),
    409: error(
      'SUPPORT_TOO_MANY_OPEN — five tickets are already open; SUPPORT_BRANCH_CLOSED — the caller’s branch is archived; or IDEMPOTENCY_KEY_REUSED',
    ),
    429: error('SUPPORT_DAILY_LIMIT — no more today'),
  },
});

export const getSupportTicket = defineEndpoint({
  id: 'getSupportTicket',
  method: 'get',
  path: '/v1/merchant/support/tickets/{ticketId}',
  authorization: merchant('merchant.support.read'),
  ...merchantSession,
  summary: 'One ticket of the business, with its messages',
  request: { params: ticketParams },
  responses: {
    200: { description: 'The ticket', schema: SupportTicketDetail },
    ...forbidden,
    ...notFound,
  },
});

export const replySupportTicket = defineEndpoint({
  id: 'replySupportTicket',
  method: 'post',
  path: '/v1/merchant/support/tickets/{ticketId}/messages',
  authorization: merchant('merchant.support.create'),
  ...merchantSession,
  summary: 'Reply on a ticket of the business',
  request: { params: ticketParams, headers: IdempotencyKeyHeader, body: SupportReplyRequest },
  responses: {
    204: { description: 'Sent' },
    ...invalid,
    ...forbidden,
    ...notFound,
    409: error('SUPPORT_TICKET_CLOSED — open a new ticket; or IDEMPOTENCY_KEY_REUSED'),
    429: error('SUPPORT_DAILY_LIMIT — no more today'),
  },
});

const Count = z.number().int().min(0);
export const SupportPurgePreview = z
  .object({ tickets: Count, messages: Count, held: Count, awaitingDelivery: Count })
  .meta({ id: 'SupportPurgePreview' });
export type SupportPurgePreview = z.infer<typeof SupportPurgePreview>;

export const setPlatformSupportTicketHold = defineEndpoint({
  id: 'setPlatformSupportTicketHold',
  method: 'post',
  path: '/v1/platform/support/tickets/{ticketId}/hold',
  authorization: platform('platform.support.manage'),
  ...platformSession,
  summary: 'Hold a ticket from the automatic close and the retention purge, or lift the hold, saying why',
  request: { params: ticketParams, body: SupportHoldRequest },
  responses: {
    204: { description: 'Held or lifted' },
    ...invalid,
    ...forbidden,
    ...notFound,
    409: error('SUPPORT_STATE_NOT_ALLOWED — already held, or not held'),
  },
});

export const getSupportPurgePreview = defineEndpoint({
  id: 'getSupportPurgePreview',
  method: 'get',
  path: '/v1/platform/support/retention',
  authorization: platform('platform.support.read'),
  ...platformSession,
  summary: 'How many closed tickets and messages the retention purge would delete now',
  responses: { 200: { description: 'Counts only', schema: SupportPurgePreview }, ...forbidden },
});

export const listPlatformSupportTickets = defineEndpoint({
  id: 'listPlatformSupportTickets',
  method: 'get',
  path: '/v1/platform/support/tickets',
  authorization: platform('platform.support.read'),
  ...platformSession,
  summary: 'Every business’s tickets; each page is recorded',
  request: { query: PlatformSupportQuery },
  responses: {
    200: { description: 'One page of tickets', schema: PlatformSupportTicketList },
    400: error('VALIDATION_ERROR or INVALID_CURSOR'),
    ...forbidden,
  },
});

export const getPlatformSupportTicket = defineEndpoint({
  id: 'getPlatformSupportTicket',
  method: 'get',
  path: '/v1/platform/support/tickets/{ticketId}',
  authorization: platform('platform.support.read'),
  ...platformSession,
  summary: 'One ticket with its messages; the look is recorded',
  request: { params: ticketParams },
  responses: {
    200: { description: 'The ticket', schema: PlatformSupportTicketDetail },
    ...forbidden,
    ...notFound,
  },
});

export const replyPlatformSupportTicket = defineEndpoint({
  id: 'replyPlatformSupportTicket',
  method: 'post',
  path: '/v1/platform/support/tickets/{ticketId}/messages',
  authorization: platform('platform.support.manage'),
  ...platformSession,
  summary: 'Answer a ticket',
  request: { params: ticketParams, headers: IdempotencyKeyHeader, body: SupportReplyRequest },
  responses: {
    204: { description: 'Sent' },
    ...invalid,
    ...forbidden,
    ...notFound,
    409: error('SUPPORT_TICKET_CLOSED or IDEMPOTENCY_KEY_REUSED'),
  },
});

export const setPlatformSupportTicketStatus = defineEndpoint({
  id: 'setPlatformSupportTicketStatus',
  method: 'post',
  path: '/v1/platform/support/tickets/{ticketId}/status',
  authorization: platform('platform.support.manage'),
  ...platformSession,
  summary: 'Change a ticket’s state',
  request: { params: ticketParams, body: SupportStatusRequest },
  responses: {
    204: { description: 'Changed' },
    ...invalid,
    ...forbidden,
    ...notFound,
    409: error('SUPPORT_STATE_NOT_ALLOWED'),
  },
});
