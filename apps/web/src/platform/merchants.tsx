'use client';

import { useState } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';
import { BusinessBilling } from './billing';
import { MerchantLifecycle } from './merchant-lifecycle';
import { OwnershipTransfer } from './ownership-transfer';
import { usePlatformPermission } from './platform-session';
import { personName } from '../people/person-name';
import { inWords } from '../ui/words';

const labels = { active: 'Active', pending_verification: 'Pending verification', deactivated: 'Deactivated' };

export function PlatformMerchants() {
  const mayRead = usePlatformPermission('platform.merchants.read');
  return (
    <>
      <h1>Businesses</h1>
      {mayRead ? <MerchantDirectory /> : <p role="alert">Your role cannot view platform businesses.</p>}
    </>
  );
}

function MerchantDirectory() {
  const [selected, setSelected] = useState<string>();
  const mayAudit = usePlatformPermission('platform.audit.read');
  const mayChangeLifecycle = usePlatformPermission('platform.merchants.lifecycle');
  const mayTransfer = usePlatformPermission('platform.merchants.transfer_ownership');
  const { query, items } = useCursorPages(['platform-businesses'], (cursor) =>
    unwrap(api().GET('/v1/platform/merchants', { params: { query: { cursor } } })),
  );
  const business = items.find((item) => item.merchantId === selected);

  if (query.isPending) return <Loading what="businesses" />;
  if (query.isError && !items.length)
    return <Failure error={query.error} retry={() => void query.refetch()} />;
  if (!items.length) return <Empty>No businesses to show.</Empty>;
  return (
    <>
      <div className="table">
        <table aria-label="Platform businesses">
          <thead>
            <tr>
              <th scope="col">Business</th>
              <th scope="col">Status</th>
              <th scope="col">Details</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.merchantId}>
                <th scope="row">{item.name}</th>
                <td>{labels[item.status]}</td>
                <td>
                  <button
                    type="button"
                    aria-label={`View ${item.name}`}
                    onClick={() => setSelected(item.merchantId)}
                  >
                    View business
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <More query={query} />
      {business ? (
        <section aria-label="Business details" key={business.merchantId}>
          <h2>{business.name}</h2>
          <dl>
            <dt>Business reference</dt>
            <dd>{business.merchantId}</dd>
            <dt>Status</dt>
            <dd>{labels[business.status]}</dd>
            <dt>Created</dt>
            <dd>
              <time dateTime={business.createdAt}>{business.createdAt.slice(0, 10)} UTC</time>
            </dd>
          </dl>
          {mayAudit ? (
            <p>
              <a href={`/platform/audit?merchantId=${business.merchantId}`}>Audit this business</a>
            </p>
          ) : null}
          {mayChangeLifecycle ? (
            <MerchantLifecycle
              business={business}
              refresh={async () => {
                await query.refetch({ throwOnError: true });
              }}
            />
          ) : null}
          <BusinessBilling merchantId={business.merchantId} />
          <BusinessMembers merchantId={business.merchantId} />
          {mayTransfer ? <OwnershipTransfer merchantId={business.merchantId} /> : null}
        </section>
      ) : null}
    </>
  );
}

export function BusinessMembers({ merchantId }: { merchantId: string }) {
  const { query, items } = useCursorPages(['platform-business-members', merchantId], (cursor) =>
    unwrap(
      api().GET('/v1/platform/merchants/{merchantId}/members', {
        params: { path: { merchantId }, query: { cursor } },
      }),
    ),
  );
  return (
    <section aria-label="Business members">
      <h3>Members</h3>
      {query.isPending ? (
        <Loading what="business members" />
      ) : query.isError && !items.length ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : !items.length ? (
        <Empty>No members to show.</Empty>
      ) : (
        <div className="table">
          <table aria-label="Business members">
            <thead>
              <tr>
                <th scope="col">Member</th>
                <th scope="col">Membership</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.membershipId}>
                  <th scope="row">
                    {personName(item)}
                    {item.displayName ? <div>{item.email}</div> : null}
                  </th>
                  <td>{inWords(item.kind)}</td>
                  <td>{inWords(item.status)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <More query={query} />
    </section>
  );
}
