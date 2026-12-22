'use client';

import { useState } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { useCan } from '../session/signed-in';
import { More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';
import { useHydrated } from '../ui/use-hydrated';
import { CUSTOMER_STATUS } from './customer-labels';

export function CustomerList() {
  const ready = useHydrated();
  const mayAdd = useCan('merchant.customers.manage');
  const [search, setSearch] = useState('');
  const { query, items } = useCursorPages(['customers', search], (cursor) =>
    unwrap(
      api().GET('/v1/merchant/customers', { params: { query: { cursor, search: search || undefined } } }),
    ),
  );

  function find(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSearch(String(new FormData(event.currentTarget).get('search')).trim());
  }

  return (
    <>
      <h1>Customers</h1>
      {mayAdd ? (
        <p>
          <a href="/customers/new">Add a customer</a>
        </p>
      ) : null}
      <form method="post" onSubmit={find} role="search">
        <label>
          Search
          <input name="search" type="search" maxLength={100} />
        </label>
        <button type="submit" disabled={!ready}>
          Find
        </button>
      </form>
      {query.isPending ? (
        <Loading what="customers" />
      ) : query.isError && items.length === 0 ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : items.length === 0 ? (
        <Empty>{search ? 'No customer matches this search.' : 'No customers yet.'}</Empty>
      ) : (
        <div className="table">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Phone</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {items.map((customer) => (
                <tr key={customer.customerId}>
                  <td>
                    <a href={`/customers/${customer.customerId}`}>{customer.fullName}</a>
                  </td>
                  <td>{customer.phone ?? '—'}</td>
                  <td>{CUSTOMER_STATUS[customer.status]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <More query={query} />
    </>
  );
}
