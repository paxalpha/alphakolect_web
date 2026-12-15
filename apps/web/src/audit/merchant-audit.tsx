'use client';

import { useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { useCan, useMembership } from '../session/signed-in';
import { More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';

const dayMs = 86_400_000;
const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' });
const timestamp = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  dateStyle: 'medium',
  timeStyle: 'medium',
});
type Window = { from: string; to: string };

export function MerchantAudit() {
  const { kind, merchant } = useMembership();
  const allowed = useCan('merchant.audit.read') && kind === 'owner';

  return (
    <>
      <h1>Audit activity</h1>
      {allowed ? (
        <AuditHistory merchantId={merchant.merchantId} />
      ) : (
        <p role="alert">Your account is not allowed to view audit activity.</p>
      )}
    </>
  );
}

function AuditHistory({ merchantId }: { merchantId: string }) {
  const [dates, setDates] = useState(() => {
    const now = Date.now();
    return { from: date.format(now - 6 * dayMs), to: date.format(now) };
  });
  const [window, setWindow] = useState<Window>(() => auditWindow(dates.from, dates.to)!);
  const [error, setError] = useState(false);
  const { query, items } = useCursorPages(['merchant-audit', merchantId, window], (cursor) =>
    unwrap(api().GET('/v1/merchant/audit-events', { params: { query: { ...window, cursor, limit: 20 } } })),
  );

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = auditWindow(dates.from, dates.to);
    setError(!next);
    if (next) setWindow(next);
  }

  return (
    <>
      <form method="post" onSubmit={apply}>
        <label>
          From (WAT)
          <input
            type="date"
            required
            value={dates.from}
            onChange={(event) => setDates({ ...dates, from: event.target.value })}
          />
        </label>
        <label>
          To (WAT)
          <input
            type="date"
            required
            value={dates.to}
            onChange={(event) => setDates({ ...dates, to: event.target.value })}
          />
        </label>
        {error ? (
          <p className="state-error" role="alert">
            Choose a date range of up to 31 days.
          </p>
        ) : null}
        <button type="submit">Show activity</button>
      </form>
      <p>
        Showing {date.format(new Date(window.from))} to {date.format(Date.parse(window.to) - 1)} (WAT).
      </p>
      {query.isPending ? <Loading what="audit activity" /> : null}
      {query.isError && items.length === 0 ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : null}
      {query.isSuccess && items.length === 0 ? <Empty>No activity for this period.</Empty> : null}
      {items.length > 0 ? (
        <div className="table">
          <table aria-label="Audit history">
            <thead>
              <tr>
                <th scope="col">Time (WAT)</th>
                <th scope="col">Event</th>
                <th scope="col">Outcome</th>
                <th scope="col">Actor</th>
                <th scope="col">Details</th>
              </tr>
            </thead>
            <tbody>
              {items.map((event) => (
                <tr key={event.eventId}>
                  <td>
                    <time dateTime={event.occurredAt}>{timestamp.format(new Date(event.occurredAt))}</time>
                  </td>
                  <th scope="row">{event.event}</th>
                  <td>{event.outcome}</td>
                  <td>{event.actorLabel ?? event.actor?.email ?? event.actor?.audience ?? '—'}</td>
                  <td>
                    <details>
                      <summary>Event details</summary>
                      <dl>
                        <dt>Event ID</dt>
                        <dd>{event.eventId}</dd>
                        {event.target ? (
                          <>
                            <dt>Record</dt>
                            <dd>
                              {event.target.type} {event.target.id}
                            </dd>
                          </>
                        ) : null}
                        {Object.entries(event.summary).map(([key, value]) => (
                          <div key={key}>
                            <dt>{key}</dt>
                            <dd>{typeof value === 'string' ? value : JSON.stringify(value)}</dd>
                          </div>
                        ))}
                      </dl>
                    </details>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <More query={query} />
    </>
  );
}

function auditWindow(first: string, last: string): Window | undefined {
  const from = Date.parse(`${first}T00:00:00+01:00`);
  const until = Date.parse(`${last}T00:00:00+01:00`) + dayMs;
  const length = until - from;
  if (!(length > 0 && length <= 31 * dayMs)) return undefined;
  return { from: new Date(from).toISOString(), to: new Date(until).toISOString() };
}
