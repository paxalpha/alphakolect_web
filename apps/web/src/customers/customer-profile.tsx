'use client';

import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { useCan, useMembership } from '../session/signed-in';
import { Failure } from '../ui/states';
import { useHydrated } from '../ui/use-hydrated';
import { useMyBranch } from '../people/my-branch';
import { CustomerEdit } from './customer-edit';
import { CUSTOMER_STATUS, formatCustomerDate } from './customer-labels';

export function CustomerProfile({ customer }: { customer: Schemas['Customer'] }) {
  const ready = useHydrated();
  const mayEdit = useCan('merchant.customers.manage');
  const mayReadBranches = useCan('merchant.branches.read');
  const restricted = useMembership().branchId !== null;
  const branches = useQuery({
    queryKey: ['branches'],
    queryFn: () => unwrap(api().GET('/v1/merchant/branches')),
    enabled: mayReadBranches,
  });
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<string>();
  const heading = useRef<HTMLHeadingElement>(null);
  const branch = mayReadBranches
    ? branches.data?.items.find((item) => item.branchId === customer.branchId)
    : undefined;

  const mine = useMyBranch();
  const ownName = mine && mine.branchId === customer.branchId ? mine.name : undefined;

  function close(message?: string) {
    setOpen(false);
    if (message) setNotice(message);
    heading.current?.focus();
  }

  return (
    <section aria-labelledby="customer-profile-heading">
      <h2 id="customer-profile-heading" ref={heading} tabIndex={-1}>
        Customer details
      </h2>
      <dl>
        <dt>Phone</dt>
        <dd>{customer.phone ?? '—'}</dd>
        <dt>Email</dt>
        <dd>{customer.email ?? '—'}</dd>
        <dt>Nickname</dt>
        <dd>{customer.nickname ?? '—'}</dd>
        <dt>Address</dt>
        <dd>{customer.address ?? '—'}</dd>
        <dt>Branch</dt>
        <dd>
          {branch
            ? branch.name + (branch.status === 'archived' ? ' (archived)' : '')
            : (ownName ?? 'Branch name unavailable')}
        </dd>
        <dt>Status</dt>
        <dd>{CUSTOMER_STATUS[customer.status]}</dd>
        <dt>App account</dt>
        <dd>{customer.appAccess ? 'Linked' : 'Not linked'}</dd>
        <dt>Joined</dt>
        <dd>
          <time dateTime={customer.createdAt}>{formatCustomerDate(customer.createdAt)}</time>
        </dd>
        {customer.deactivatedAt ? (
          <>
            <dt>Deactivated on</dt>
            <dd>
              <time dateTime={customer.deactivatedAt}>{formatCustomerDate(customer.deactivatedAt)}</time>
            </dd>
          </>
        ) : null}
        {customer.anonymisedAt ? (
          <>
            <dt>Details removed on</dt>
            <dd>
              <time dateTime={customer.anonymisedAt}>{formatCustomerDate(customer.anonymisedAt)}</time>
            </dd>
          </>
        ) : null}
      </dl>
      {customer.removalRecordedAt === null ? (
        <p className="hint">
          Details removed on this server. Not final yet: there is no record of it outside this server so far.
        </p>
      ) : customer.removalRecordedAt ? (
        <p>Removal recorded outside this server.</p>
      ) : null}
      {mayReadBranches && branches.isError ? (
        <Failure error={branches.error} retry={() => void branches.refetch()} />
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
      {mayEdit && customer.status !== 'anonymised' ? (
        open ? (
          <CustomerEdit
            customer={customer}
            branches={mayReadBranches && !restricted && branches.isSuccess ? branches.data.items : undefined}
            onClose={close}
          />
        ) : (
          <button
            type="button"
            disabled={!ready}
            onClick={() => {
              setNotice(undefined);
              setOpen(true);
            }}
          >
            Edit details
          </button>
        )
      ) : null}
    </section>
  );
}
