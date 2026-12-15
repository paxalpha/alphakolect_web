import type { Schemas } from '../api/client';

type Account = Schemas['LedgerAccount'];

export function journalAccountLabel(account: Account): string {
  return `${account.code} ${account.name}${account.subject ? ` (${account.subject.type} ${account.subject.id})` : ''}`;
}

export function JournalLines({
  rows,
  accounts,
  add,
  remove,
}: {
  rows: number[];
  accounts: Account[];
  add: () => void;
  remove: (row: number) => void;
}) {
  return (
    <>
      {rows.map((row, index) => (
        <fieldset key={row}>
          <legend>Line {index + 1}</legend>
          <label htmlFor={`journal-account-${row}`}>Account</label>
          <select id={`journal-account-${row}`} name={`account-${row}`} defaultValue="" required>
            <option value="">Choose an account</option>
            {accounts.map((account) => (
              <option key={account.accountId} value={account.accountId}>
                {journalAccountLabel(account)}
              </option>
            ))}
          </select>
          <label htmlFor={`journal-side-${row}`}>Side</label>
          <select
            id={`journal-side-${row}`}
            name={`side-${row}`}
            defaultValue={index === 1 ? 'credit' : 'debit'}
          >
            <option value="debit">Debit</option>
            <option value="credit">Credit</option>
          </select>
          <label>
            Amount (NGN)
            <input name={`amount-${row}`} inputMode="decimal" required />
          </label>
          <button type="button" disabled={rows.length <= 2} onClick={() => remove(row)}>
            Remove line
          </button>
        </fieldset>
      ))}
      <button type="button" disabled={rows.length >= 200} onClick={add}>
        Add line
      </button>
    </>
  );
}
