'use client';

import { useQuery } from '@tanstack/react-query';
import type { FormEvent } from 'react';
import { inWords } from '../ui/words';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { auditTimestamp } from '../audit/window';
import { More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';
import { useChange } from '../ui/use-change';
import { usePlatformPermission } from './platform-session';

// Background work that failed: the scheduled tasks and the events that are dead for good. A dead event can be put back
// in the queue, with a reason. The server records each look and each act.

export function BackgroundWork() {
  const allowed = usePlatformPermission('platform.jobs.read');
  return (
    <>
      <h1>Background work</h1>
      {allowed ? (
        <>
          <Tasks />
          <DeadEvents />
        </>
      ) : (
        <p role="alert">Your role cannot read background work.</p>
      )}
    </>
  );
}

function When({ at }: { at: string | null }) {
  return at ? <time dateTime={at}>{auditTimestamp.format(new Date(at))}</time> : <>Never</>;
}

const stateOf = (task: Schemas['ScheduledTask']) => {
  if (!task.enabled) return 'Disabled';
  if (task.consecutiveFailures > 0) return task.overdue ? 'Failing, overdue' : 'Failing';
  if (task.overdue) return 'Overdue';
  return task.lastSuccessAt ? 'On time' : 'Not run yet';
};

function Tasks() {
  const query = useQuery({
    queryKey: ['platform-jobs', 'tasks'],
    queryFn: () => unwrap(api().GET('/v1/platform/jobs/scheduled-tasks')),
  });
  return (
    <section aria-labelledby="scheduled-tasks">
      <h2 id="scheduled-tasks">Scheduled tasks</h2>
      {query.isPending ? <Loading what="the scheduled tasks" /> : null}
      {query.isError ? <Failure error={query.error} retry={() => void query.refetch()} /> : null}
      {query.data && query.data.items.length === 0 ? <Empty>No scheduled tasks.</Empty> : null}
      {query.data && query.data.items.length > 0 ? (
        <div className="table">
          <table aria-label="Scheduled tasks">
            <thead>
              <tr>
                <th>Task</th>
                <th>State</th>
                <th>Last success</th>
                <th>Last failure</th>
                <th>Failures in a row</th>
              </tr>
            </thead>
            <tbody>
              {query.data.items.map((task) => (
                <tr key={task.task}>
                  <td>{inWords(task.task)}</td>
                  <td>{stateOf(task)}</td>
                  <td>
                    <When at={task.lastSuccessAt} />
                    {task.lastOutcome ? ` (${task.lastOutcome})` : null}
                  </td>
                  <td>
                    <When at={task.lastFailureAt} />
                    {task.lastErrorCode ? ` (${task.lastErrorCode})` : null}
                  </td>
                  <td>{task.consecutiveFailures}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

function DeadEvents() {
  const mayRequeue = usePlatformPermission('platform.jobs.requeue');
  const change = useChange(['platform-jobs']);
  const { query, items } = useCursorPages(['platform-jobs', 'dead-events'], (cursor) =>
    unwrap(api().GET('/v1/platform/jobs/dead-events', { params: { query: { cursor, limit: 20 } } })),
  );
  function requeue(event: FormEvent<HTMLFormElement>, eventId: string) {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get('reason')).trim();
    void change.run(async () => {
      await unwrap(
        api().POST('/v1/platform/jobs/dead-events/{eventId}/requeue', {
          params: { path: { eventId } },
          body: { reason },
        }),
      );
      return 'The event is waiting to be delivered again.';
    });
  }

  return (
    <section aria-labelledby="dead-events">
      <h2 id="dead-events">Dead events</h2>
      {change.outcome}
      {mayRequeue && items.length > 0 ? (
        <p>The business can read the reason you give in its own activity record.</p>
      ) : null}
      {query.isPending ? <Loading what="the dead events" /> : null}
      {query.isError && items.length === 0 ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : null}
      {query.isSuccess && items.length === 0 ? <Empty>No dead events.</Empty> : null}
      {items.length > 0 ? (
        <div className="table">
          <table aria-label="Dead events">
            <thead>
              <tr>
                <th>Failed</th>
                <th>Event</th>
                <th>Business</th>
                <th>Error</th>
                <th>Attempts</th>
                <th>Created</th>
                {mayRequeue ? <th>Put back</th> : null}
              </tr>
            </thead>
            <tbody>
              {items.map((event) => (
                <tr key={event.id}>
                  <td>
                    <When at={event.failedAt} />
                  </td>
                  <td>
                    {event.eventName} v{event.schemaVersion}
                    <br />
                    <code>{event.id}</code>
                  </td>
                  <td>{event.merchantName ?? 'Platform'}</td>
                  <td>{event.errorCode}</td>
                  <td>{event.attempts}</td>
                  <td>
                    <When at={event.createdAt} />
                  </td>
                  {mayRequeue ? (
                    <td>
                      {event.eventName === 'billing.invoice.issued' ? (
                        // sent again from billing, which keeps each attempt apart; listed there within minutes
                        <a href="/platform/billing">Send the notice again from Billing</a>
                      ) : (
                        <form
                          aria-label={`Put back event ${event.id}`}
                          onSubmit={(e) => requeue(e, event.id)}
                        >
                          <label>
                            Reason
                            <input name="reason" required maxLength={200} autoComplete="off" />
                          </label>
                          <button type="submit" disabled={change.disabled}>
                            Put back
                          </button>
                        </form>
                      )}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <More query={query} />
    </section>
  );
}
