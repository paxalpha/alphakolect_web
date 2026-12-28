'use client';

import { useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { useCan } from '../session/signed-in';
import { More, useCursorPages } from '../ui/pages';
import { Failure, Loading } from '../ui/states';
import { personName } from '../people/person-name';

export type CollectionScope = { customerId?: string; agentMembershipId?: string; remittanceId?: string };

export function isCollectionReference(value: string): boolean {
  return /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value);
}

export function CollectionFilters({
  filters,
  onChange,
}: {
  filters: CollectionScope;
  onChange: (filters: CollectionScope) => void;
}) {
  const mayReadPeople = useCan('merchant.members.read');
  const mayReadCustomers = useCan('merchant.customers.read');
  const [open, setOpen] = useState(!!filters.remittanceId);
  const [reference, setReference] = useState(filters.remittanceId ?? '');
  const [error, setError] = useState<string>();

  function applyReference(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const remittanceId = reference.trim();
    if (remittanceId && !isCollectionReference(remittanceId)) {
      return setError('Enter a valid remittance reference.');
    }
    setError(undefined);
    onChange({ ...filters, remittanceId: remittanceId || undefined });
  }

  function clear() {
    setReference('');
    setError(undefined);
    onChange({});
  }

  return (
    <section aria-label="Collection filters">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Hide additional filters' : 'Additional filters'}
      </button>{' '}
      {filters.customerId || filters.agentMembershipId || filters.remittanceId ? (
        <button type="button" onClick={clear}>
          Clear additional filters
        </button>
      ) : null}
      {open ? (
        <>
          {mayReadCustomers ? (
            <CustomerFilter
              current={filters.customerId}
              onSelect={(customerId) => onChange({ ...filters, customerId })}
            />
          ) : null}
          {mayReadPeople ? (
            <AgentFilter
              current={filters.agentMembershipId}
              onSelect={(agentMembershipId) => onChange({ ...filters, agentMembershipId })}
            />
          ) : null}
          <form method="post" onSubmit={applyReference}>
            <label>
              Remittance reference
              <input
                value={reference}
                maxLength={36}
                autoComplete="off"
                onChange={(event) => setReference(event.target.value)}
              />
            </label>
            {error ? (
              <p className="state-error" role="alert">
                {error}
              </p>
            ) : null}
            <button type="submit">Apply remittance filter</button>
          </form>
        </>
      ) : null}
    </section>
  );
}

type Picker = { current?: string; onSelect: (id: string | undefined) => void };

function CustomerFilter({ current, onSelect }: Picker) {
  const [search, setSearch] = useState('');
  const { query, items } = useCursorPages(['collection-customers', search], (cursor) =>
    unwrap(
      api().GET('/v1/merchant/customers', {
        params: { query: { cursor, search: search || undefined, limit: 20 } },
      }),
    ),
  );

  return (
    <section aria-label="Filter by customer">
      <form
        method="post"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          setSearch(String(new FormData(event.currentTarget).get('customerSearch') ?? '').trim());
        }}
      >
        <label>
          Find a customer for this filter
          <input name="customerSearch" type="search" maxLength={100} autoComplete="off" />
        </label>
        <button type="submit">Find customers</button>
      </form>
      <label>
        Customer filter
        <select value={current ?? ''} onChange={(event) => onSelect(event.target.value || undefined)}>
          <option value="">All customers</option>
          {current && !items.some((item) => item.customerId === current) ? (
            <option value={current}>Previously selected customer</option>
          ) : null}
          {items.map((item) => (
            <option key={item.customerId} value={item.customerId}>
              {item.fullName}
            </option>
          ))}
        </select>
      </label>
      {query.isPending ? <Loading what="customers" /> : null}
      {query.isError && !items.length ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : null}
      <More query={query} />
    </section>
  );
}

function AgentFilter({ current, onSelect }: Picker) {
  const { query, items } = useCursorPages(['members', 'pages'], (cursor) =>
    unwrap(api().GET('/v1/merchant/members', { params: { query: { cursor } } })),
  );
  const agents = items.filter((item) => item.kind === 'agent');
  return (
    <section aria-label="Filter by agent">
      <label>
        Agent filter
        <select value={current ?? ''} onChange={(event) => onSelect(event.target.value || undefined)}>
          <option value="">All agents</option>
          {current && !agents.some((item) => item.membershipId === current) ? (
            <option value={current}>Previously selected agent</option>
          ) : null}
          {agents.map((item) => (
            <option key={item.membershipId} value={item.membershipId}>
              {personName(item)}
              {item.status === 'deactivated' ? ' (deactivated)' : ''}
            </option>
          ))}
        </select>
      </label>
      {query.isPending ? <Loading what="agents" /> : null}
      {query.isError && !items.length ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : null}
      <More query={query} />
    </section>
  );
}
