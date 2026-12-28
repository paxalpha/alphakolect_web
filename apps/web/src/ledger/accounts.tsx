'use client';

import { useState } from 'react';
import type { Schemas } from '../api/client';
import { useCan } from '../session/signed-in';
import { AccountForm } from './account-form';
import { useLedgerAccounts } from './account-query';
import { formatMoney } from '../money';
import { Empty, Failure, Loading } from '../ui/states';

export function LedgerAccounts() {
  const [includeSubaccounts, setIncludeSubaccounts] = useState(false);
  const accounts = useLedgerAccounts(includeSubaccounts);
  const mayManage = useCan('merchant.ledger.manage');
  const mayPost = useCan('merchant.ledger.post');
  const [editing, setEditing] = useState<Schemas['LedgerAccount'] | 'new'>();
  const [saved, setSaved] = useState<string>();

  return (
    <>
      <h1>Ledger</h1>
      <nav aria-label="Ledger actions">
        <a href="/ledger/reports">Ledger reports</a> <a href="/ledger/periods">Months</a>
        {mayPost ? (
          <p>
            <a href="/ledger/entries/new">Post journal entry</a>
          </p>
        ) : null}
      </nav>
      <h2>Chart of accounts</h2>
      {mayManage ? (
        editing ? (
          <AccountForm
            key={editing === 'new' ? editing : editing.accountId}
            {...(editing === 'new' ? {} : { account: editing })}
            onCancel={() => setEditing(undefined)}
            onSaved={(account) => {
              setEditing(undefined);
              setSaved(`Saved ${account.code} ${account.name} (${account.status}).`);
            }}
          />
        ) : (
          <button
            type="button"
            className="primary"
            onClick={() => {
              setSaved(undefined);
              setEditing('new');
            }}
          >
            Add account
          </button>
        )
      ) : null}
      {saved ? <p role="status">{saved}</p> : null}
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
                {mayManage ? <th scope="col">Actions</th> : null}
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
                  {mayManage ? (
                    <td>
                      {!account.isSystem ? (
                        <button
                          type="button"
                          disabled={editing !== undefined}
                          aria-label={`Edit ${account.code} ${account.name}`}
                          onClick={() => {
                            setSaved(undefined);
                            setEditing(account);
                          }}
                        >
                          Edit
                        </button>
                      ) : null}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </>
  );
}
