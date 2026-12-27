'use client';

import { useState, type FormEvent } from 'react';
import { inWords } from '../ui/words';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { auditTimestamp, auditWindow, recentAuditDates } from '../audit/window';
import { More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';
import { usePlatformPermission } from './platform-session';

const id = /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

export function PlatformAudit({ merchantId }: { merchantId?: string }) {
  const allowed = usePlatformPermission('platform.audit.read');
  return (
    <>
      <h1>Platform audit</h1>
      {allowed ? (
        <AuditHistory merchantId={merchantId} />
      ) : (
        <p role="alert">Your role cannot read the platform audit history.</p>
      )}
    </>
  );
}

function AuditHistory({ merchantId }: { merchantId?: string }) {
  const [dates] = useState(recentAuditDates);
  const [filters, setFilters] = useState(() => ({
    ...auditWindow(dates.from, dates.to)!,
    merchantId: merchantId && id.test(merchantId) ? merchantId : undefined,
    membershipId: undefined as string | undefined,
    event: undefined as string | undefined,
  }));
  const [enabled, setEnabled] = useState(!merchantId || id.test(merchantId));
  const [error, setError] = useState(enabled ? undefined : 'Enter a valid business reference.');
  const { query, items } = useCursorPages(
    ['platform-audit', filters],
    (cursor) =>
      unwrap(
        api().GET('/v1/platform/audit-events', { params: { query: { ...filters, cursor, limit: 20 } } }),
      ),
    enabled,
  );

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const field = (name: string) => String(form.get(name) ?? '').trim();
    const window = auditWindow(field('from'), field('to'));
    const business = field('merchantId');
    const member = field('membershipId');
    const kind = field('event');
    if (!window) return setError('Choose a date range of up to 31 days.');
    if ((business && !id.test(business)) || (member && !id.test(member)))
      return setError('Enter a valid business or membership reference.');
    if (kind && !/^[a-z][a-z_]*(\.[a-z][a-z_]*)+$/.test(kind))
      return setError('Enter an event identifier such as platform.merchant_deactivated.');
    setError(undefined);
    setEnabled(true);
    setFilters({
      ...window,
      merchantId: business || undefined,
      membershipId: member || undefined,
      event: kind || undefined,
    });
  }

  return (
    <>
      <form method="post" onSubmit={apply}>
        <label>
          From (WAT)
          <input name="from" type="date" defaultValue={dates.from} required />
        </label>
        <label>
          To (WAT)
          <input name="to" type="date" defaultValue={dates.to} required />
        </label>
        <label>
          Business reference
          <input name="merchantId" defaultValue={merchantId} maxLength={36} />
        </label>
        <label>
          Membership reference
          <input name="membershipId" maxLength={36} />
        </label>
        <label>
          Event identifier
          <input name="event" maxLength={100} />
        </label>
        {error ? <p role="alert">{error}</p> : null}
        <button type="submit">Show activity</button>
      </form>
      {query.isLoading ? <Loading what="platform audit activity" /> : null}
      {query.isError && !items.length ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : null}
      {query.isSuccess && !items.length ? <Empty>No activity for these filters.</Empty> : null}
      {items.length ? (
        <div className="table">
          <table aria-label="Platform audit history">
            <thead>
              <tr>
                <th scope="col">Time (WAT)</th>
                <th scope="col">Event</th>
                <th scope="col">Outcome</th>
                <th scope="col">Business reference</th>
                <th scope="col">Actor</th>
                <th scope="col">Details</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <AuditRow key={item.eventId} item={item} />
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <More query={query} />
    </>
  );
}

function AuditRow({ item }: { item: Schemas['PlatformAuditEvent'] }) {
  return (
    <tr>
      <td>
        <time dateTime={item.occurredAt}>{auditTimestamp.format(new Date(item.occurredAt))}</time>
      </td>
      <th scope="row">{inWords(item.event)}</th>
      <td>{item.outcome}</td>
      <td>{item.merchantId ?? '—'}</td>
      <td>{item.actor?.email ?? item.actor?.audience ?? '—'}</td>
      <td>
        <details>
          <summary>Event details</summary>
          <dl>
            <dt>Event reference</dt>
            <dd>{item.eventId}</dd>
            {item.target ? (
              <>
                <dt>Target</dt>
                <dd>
                  {item.target.type} {item.target.id}
                </dd>
              </>
            ) : null}
            {item.actor?.membershipId ? (
              <>
                <dt>Actor membership</dt>
                <dd>{item.actor.membershipId}</dd>
              </>
            ) : null}
            {Object.entries(item.summary).map(([name, value]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{typeof value === 'string' ? value : JSON.stringify(value)}</dd>
              </div>
            ))}
          </dl>
        </details>
      </td>
    </tr>
  );
}
