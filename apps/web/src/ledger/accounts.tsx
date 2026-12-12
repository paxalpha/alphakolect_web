'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { formatMoney } from '../money';
import { Empty, Failure, Loading } from '../ui/states';

export function LedgerAccounts() {
  const [includeSubaccounts, setIncludeSubaccounts] = useState(false);
  const accounts = useQuery({
    queryKey: ['ledger-accounts', includeSubaccounts],
    queryFn: () =>
      unwrap(
        api().GET('/v1/merchant/ledger/accounts', {
          params: { query: { includeSubaccounts: includeSubaccounts ? 'true' : 'false' } },
        }),
      ),
  });

  return (
    <>
      <h1>Ledger</h1>
      <a href="/ledger/reports">Ledger reports</a>
      <h2>Chart of accounts</h2>
      <label>
        <input
          type="checkbox"
          checked={includeSubaccounts}
          onChange={(event) => setIncludeSubaccounts(event.target.checked)}
        />
        Include customer and agent subaccounts
      </label>
      {accounts.isPending ? <Loading what="accounts" /> : null}
      {accounts.isError ? <Failure error={accounts.error} retry={() => void accounts.refetch()} /> : null}
      {accounts.isSuccess && accounts.data.items.length === 0 ? <Empty>No accounts to show.</Empty> : null}
      {accounts.isSuccess && accounts.data.items.length > 0 ? (
        <div className="table">
          <table aria-label="Chart of accounts">
            <thead>
              <tr>
                <th scope="col">Code</th>
                <th scope="col">Account</th>
                <th scope="col">Type</th>
                <th scope="col">Status</th>
                <th scope="col">Balance</th>
              </tr>
            </thead>
            <tbody>
              {accounts.data.items.map((account) => (
                <tr key={account.accountId}>
                  <td>{account.code}</td>
                  <th scope="row">
                    <a href={`/ledger/accounts/${account.accountId}`}>{account.name}</a>
                  </th>
                  <td>{account.type}</td>
                  <td>{account.status}</td>
                  <td>{formatMoney(account.balance)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </>
  );
}
