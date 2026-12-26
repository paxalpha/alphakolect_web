import type {
  DeadEventList,
  PageQuery,
  RequeueDeadEventRequest,
  ScheduledTaskList,
} from '@alphakolect/contracts';
import type { Request, RequestHandler } from 'express';
import { refusalMessage } from '../../platform/authorization.js';
import type { AuditLog } from '../audit/audit-log.js';
import type { Db } from '../../platform/db.js';
import { AppError } from '../../platform/errors.js';
import { decodeCursor, pageOf, type Positioned } from '../../platform/pagination.js';

// /v1/platform/jobs (contracts: packages/contracts/src/endpoints/jobs.ts). The policy middleware checks the session's
// permission; the database checks it again under its lock, and records the look or the act in the same transaction.

const FAILED_AT = `to_char(failed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS position_at`;

type EventRow = Positioned & {
  outcome: string;
  event_name: string;
  schema_version: number;
  merchant_id: string | null;
  merchant_name: string | null;
  error_code: string;
  attempts: number;
  created_at: Date;
  failed_at: Date;
};
type TaskRow = {
  outcome: string;
  task: string;
  enabled: boolean;
  every_seconds: number;
  next_run_at: Date;
  last_success_at: Date | null;
  last_outcome: string | null;
  last_failure_at: Date | null;
  last_error_code: string | null;
  consecutive_failures: number;
  overdue: boolean;
};

const context = (req: Request) => [req.ip ?? null, req.get('user-agent') ?? null, String(req.id)];
const refuse = (outcome: string | undefined) => {
  if (outcome === 'forbidden') throw new AppError(403, 'FORBIDDEN', "You don't have permission to do this.");
};

/** What the database answers when a dead event cannot go back. */
const NOT_REQUEUED: Readonly<Record<string, string>> = {
  not_dead: 'This event is not dead: it was already put back, or delivered',
  relay_held: 'Delivery is on hold: put it back once it has been released',
  quarantined: 'This event was set aside by a recovery and cannot be put back',
  delivered: 'This event was already delivered',
  send_again: 'This is an invoice notice: send it again from the Billing screen',
};

export function jobsHandlers({ db, audit }: { db: Db; audit: Pick<AuditLog, 'recordBestEffort'> }) {
  const listDeadEvents: RequestHandler = async (req, res) => {
    const query = req.query as unknown as PageQuery;
    const after = decodeCursor(query.cursor, 'listDeadEvents');
    const rows = await db.query<EventRow>(
      `SELECT *, ${FAILED_AT} FROM jobs.list_dead_events($1, $2, $3, $4, $5, $6, $7)`,
      [req.auth!.sessionId, after?.at ?? null, after?.id ?? null, query.limit, ...context(req)],
    );
    refuse(rows[0]?.outcome);
    const body: DeadEventList = pageOf(rows, query.limit, 'listDeadEvents', (r) => ({
      id: r.id,
      eventName: r.event_name,
      schemaVersion: r.schema_version,
      merchantId: r.merchant_id,
      merchantName: r.merchant_name,
      errorCode: r.error_code,
      attempts: r.attempts,
      createdAt: r.created_at.toISOString(),
      failedAt: r.failed_at.toISOString(),
    }));
    res.json(body);
  };

  const listScheduledTasks: RequestHandler = async (req, res) => {
    const rows = await db.query<TaskRow>('SELECT * FROM jobs.list_scheduled_tasks($1, $2, $3, $4)', [
      req.auth!.sessionId,
      ...context(req),
    ]);
    refuse(rows[0]?.outcome);
    // Fail closed: there is always at least one task, so no rows is not an empty list.
    if (!rows.length || rows.some((r) => r.outcome !== 'ok'))
      throw new Error('the database gave no scheduled tasks');
    const body: ScheduledTaskList = {
      items: rows.map((r) => ({
        task: r.task,
        enabled: r.enabled,
        everySeconds: r.every_seconds,
        nextRunAt: r.next_run_at.toISOString(),
        lastSuccessAt: r.last_success_at?.toISOString() ?? null,
        lastOutcome: r.last_outcome,
        lastFailureAt: r.last_failure_at?.toISOString() ?? null,
        lastErrorCode: r.last_error_code,
        consecutiveFailures: r.consecutive_failures,
        overdue: r.overdue,
      })),
    };
    res.json(body);
  };

  const requeueDeadEvent: RequestHandler = async (req, res) => {
    const eventId = String(req.params.eventId);
    const { reason } = req.body as RequeueDeadEventRequest;
    const [row] = await db.query<{ outcome: string }>(
      'SELECT outcome FROM jobs.requeue_dead_event($1, $2, $3, $4, $5, $6)',
      [req.auth!.sessionId, eventId, reason, ...context(req)],
    );
    const outcome = row!.outcome;
    if (outcome === 'ok') {
      res.status(204).end();
      return;
    }
    if (outcome === 'forbidden') {
      await audit.recordBestEffort({
        action: 'platform.dead_event_requeued',
        outcome: 'denied',
        merchantId: null,
        actorIdentityId: req.auth!.identityId,
        actorAudience: req.auth!.audience,
        actorMembershipId: req.auth!.membershipId,
        targetType: 'outbox_event',
        targetId: eventId,
        ip: req.ip ?? 'unknown',
        userAgent: req.get('user-agent') ?? null,
        requestId: String(req.id),
        summary: { reason: 'forbidden' },
      });
      throw new AppError(403, 'FORBIDDEN', refusalMessage('platform.jobs.requeue'));
    }
    if (outcome === 'not_found') throw new AppError(404, 'NOT_FOUND', 'Event not found');
    const refusal = NOT_REQUEUED[outcome];
    if (refusal) throw new AppError(409, 'INVALID_LIFECYCLE_TRANSITION', refusal);
    throw new AppError(400, 'VALIDATION_ERROR', 'Putting an event back needs a reason');
  };

  return { listDeadEvents, listScheduledTasks, requeueDeadEvent };
}
