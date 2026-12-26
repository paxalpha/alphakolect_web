import { z } from 'zod';
import { cursorPage, ErrorResponse, Id, PageQuery } from '../primitives.js';
import { defineEndpoint } from '../registry.js';
import { Timestamp } from './merchant.js';

// Background work that failed (P12 §4.1, §4.7), for the platform team. Each look is recorded, and so is putting a dead
// event back. Nothing of an event's content is returned: not its payload, subject or key.

const error = (description: string) => ({ description, schema: ErrorResponse });
const platformRead = {
  audience: 'platform',
  security: ['cookieSession'],
  authorization: { class: 'permission', permission: 'platform.jobs.read', branchScope: 'merchant_wide' },
} as const;
const forbidden = { 403: error('FORBIDDEN — the caller does not hold the permission') };

export const DeadEvent = z
  .object({
    id: Id,
    eventName: z.string(),
    schemaVersion: z.int(),
    /** null for a platform event */
    merchantId: Id.nullable(),
    merchantName: z.string().nullable(),
    errorCode: z.string(),
    attempts: z.int(),
    createdAt: Timestamp,
    failedAt: Timestamp,
  })
  .meta({ id: 'DeadEvent' });
export type DeadEvent = z.infer<typeof DeadEvent>;
export const DeadEventList = cursorPage(DeadEvent).meta({ id: 'DeadEventList' });
export type DeadEventList = z.infer<typeof DeadEventList>;

export const ScheduledTask = z
  .object({
    task: z.string(),
    enabled: z.boolean(),
    everySeconds: z.int(),
    nextRunAt: Timestamp,
    lastSuccessAt: Timestamp.nullable(),
    lastOutcome: z.string().nullable(),
    lastFailureAt: Timestamp.nullable(),
    lastErrorCode: z.string().nullable(),
    consecutiveFailures: z.int(),
    /** enabled, and due for more than 15 minutes */
    overdue: z.boolean(),
  })
  .meta({ id: 'ScheduledTask' });
export type ScheduledTask = z.infer<typeof ScheduledTask>;
export const ScheduledTaskList = z
  .object({ items: z.array(ScheduledTask) })
  .meta({ id: 'ScheduledTaskList' });
export type ScheduledTaskList = z.infer<typeof ScheduledTaskList>;

export const listDeadEvents = defineEndpoint({
  id: 'listDeadEvents',
  method: 'get',
  path: '/v1/platform/jobs/dead-events',
  ...platformRead,
  summary: 'Events that failed for good, newest first; each page is recorded',
  request: { query: PageQuery },
  responses: {
    200: { description: 'One page of dead events', schema: DeadEventList },
    400: error('VALIDATION_ERROR or INVALID_CURSOR'),
    ...forbidden,
  },
});

export const listScheduledTasks = defineEndpoint({
  id: 'listScheduledTasks',
  method: 'get',
  path: '/v1/platform/jobs/scheduled-tasks',
  ...platformRead,
  summary: 'The scheduled tasks, their last success and failure; the look is recorded',
  responses: {
    200: { description: 'Every scheduled task', schema: ScheduledTaskList },
    ...forbidden,
  },
});

export const RequeueDeadEventRequest = z
  .object({ reason: z.string().trim().min(1).max(200) })
  .meta({ id: 'RequeueDeadEventRequest' });
export type RequeueDeadEventRequest = z.infer<typeof RequeueDeadEventRequest>;

export const requeueDeadEvent = defineEndpoint({
  id: 'requeueDeadEvent',
  method: 'post',
  path: '/v1/platform/jobs/dead-events/{eventId}/requeue',
  ...platformRead,
  authorization: { class: 'permission', permission: 'platform.jobs.requeue', branchScope: 'merchant_wide' },
  summary: 'Put a dead event back in the queue, with the reason; the business’s activity record shows both',
  request: { params: z.object({ eventId: Id }), body: RequeueDeadEventRequest },
  responses: {
    204: { description: 'Waiting to be delivered again' },
    400: error('VALIDATION_ERROR'),
    ...forbidden,
    404: error('NOT_FOUND'),
    409: error('INVALID_LIFECYCLE_TRANSITION — not dead, or it cannot go back now'),
  },
});
