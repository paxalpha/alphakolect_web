import type { Db } from '../../platform/db.js';
import type { Rules } from './rules.js';

// One pass of the relay (P12 plan §4.1): claim due events, render each by its rules, and let the database write the
// notices and mark the event done in one call. A failure is retried with the database's backoff and ends dead. Only codes
// are kept and logged: never a title, a body or a payload.

export type RelayLogger = {
  info: (obj: object, msg: string) => void;
  warn: (obj: object, msg: string) => void;
  error: (obj: object, msg: string) => void;
};

const BATCH = 50;

/** The database's answer while the relay is held: a state an operator chose, not a failure. */
const isHeld = (err: unknown) => err instanceof Error && err.message === 'JOBS_RELAY_NOT_RUNNING';
const LEASE_SECONDS = 60;

type Claimed = {
  event_id: string;
  lease_token: string;
  event_name: string;
  schema_version: number;
  payload: Record<string, unknown>;
};

/**
 * An event that kills its worker every time is marked dead by the claim, which returns only what it claimed: ask for
 * those not yet reported, and say which they are.
 */
async function logExhausted(db: Db, logger: RelayLogger): Promise<void> {
  const dead = await db.query<{ event_id: string; event_name: string; schema_version: number }>(
    'SELECT event_id, event_name, schema_version FROM jobs.report_dead_events($1)',
    [BATCH],
  );
  for (const event of dead)
    logger.error(
      {
        eventId: event.event_id,
        event: `${event.event_name}.v${event.schema_version}`,
        code: 'attempts_exhausted',
      },
      'An event is dead',
    );
}

/** Returns how many events were claimed. */
export async function runRelayPass(db: Db, rules: Rules, logger: RelayLogger): Promise<number> {
  const claimed = await db.query<Claimed>(
    'SELECT event_id, lease_token, event_name, schema_version, payload FROM jobs.claim_events($1, $2)',
    [BATCH, LEASE_SECONDS],
  );
  // Only a log line depends on this: what was claimed is dispatched even when it fails, or the claim's attempt is lost.
  try {
    await logExhausted(db, logger);
  } catch (err) {
    logger.error({ err }, 'Dead events could not be reported');
  }
  for (const event of claimed) {
    const name = `${event.event_name}.v${event.schema_version}`;
    let code = 'render_failed';
    try {
      const matching = rules[name];
      if (!matching) {
        code = 'no_rule';
        throw new Error('no rule for this event');
      }
      const notices = matching.map((rule) => ({
        ruleId: rule.id,
        permission: rule.permission,
        type: event.event_name,
        title: rule.title(event.payload),
        body: rule.body(event.payload),
        // left out of the JSON when the event is about no branch
        branchId: rule.branchId?.(event.payload),
        allBranchesOnly: rule.allBranchesOnly?.(event.payload),
      }));
      code = 'dispatch_failed';
      const [row] = await db.query<{ n: number }>(
        'SELECT jobs.record_event_dispatched($1, $2, $3::jsonb) AS n',
        [event.event_id, event.lease_token, JSON.stringify(notices)],
      );
      if (row!.n < 0) logger.warn({ event: name }, 'A claim was lost before its event was recorded');
      else if (row!.n === 0) logger.warn({ event: name }, 'An event reached nobody');
      else logger.info({ event: name, notices: row!.n }, 'Event dispatched');
    } catch (err) {
      // A hold that lands in the middle of a pass: the event keeps its lease until the release voids it.
      if (isHeld(err)) throw err;
      // The error itself is not logged: it can quote what was rendered. The code is kept on the event.
      try {
        const [row] = await db.query<{ r: string }>('SELECT jobs.retry_event($1, $2, $3) AS r', [
          event.event_id,
          event.lease_token,
          code,
        ]);
        logger.error(
          { eventId: event.event_id, event: name, code, result: row!.r },
          'An event could not be dispatched',
        );
      } catch (err) {
        logger.error({ err, event: name, code }, 'An event could not be dispatched or returned');
      }
    }
  }
  return claimed.length;
}

/**
 * One turn of the relay's loop. A held relay is said once when it becomes held and once when it runs again; any other
 * failure is an error every time.
 */
export async function relayTick(
  db: Db,
  rules: Rules,
  logger: RelayLogger,
  said: { held: boolean },
): Promise<void> {
  try {
    await runRelayPass(db, rules, logger);
    if (said.held) logger.info({}, 'Relay is running again');
    said.held = false;
  } catch (err) {
    if (!isHeld(err)) return logger.error({ err }, 'A relay pass failed');
    if (!said.held) logger.warn({}, 'Relay is held: nothing is claimed');
    said.held = true;
  }
}
