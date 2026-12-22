'use client';

import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useRef, useState } from 'react';
import { api, type Schemas } from '../api/client';
import { ApiError, unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { useHydrated } from '../ui/use-hydrated';

const TYPES = ['asset', 'liability', 'equity', 'revenue', 'expense'] as const;

export function AccountForm({
  account,
  onSaved,
  onCancel,
}: {
  account?: Schemas['LedgerAccount'];
  onSaved: (account: Schemas['LedgerAccount']) => void;
  onCancel: () => void;
}) {
  const ready = useHydrated();
  const cache = useQueryClient();
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || submitting.current) return;
    const fields = new FormData(event.currentTarget);
    const name = String(fields.get('name') ?? '').trim();
    if (!name) return setFailure('Enter an account name.');
    const status: Schemas['LedgerAccount']['status'] =
      fields.get('status') === 'archived' ? 'archived' : 'active';
    const code = String(fields.get('code') ?? '');
    const type = TYPES.find((value) => value === fields.get('type'));
    if (!account && (!type || !/^[0-9]{4,6}$/.test(code))) {
      return setFailure('Enter a code of four to six digits and choose an account type.');
    }
    const changes: Schemas['UpdateLedgerAccountRequest'] = {
      ...(name !== account?.name ? { name } : {}),
      ...(status !== account?.status ? { status } : {}),
    };
    if (account && Object.keys(changes).length === 0)
      return setFailure('Change the name or status before saving.');

    submitting.current = true;
    setBusy(true);
    setFailure(undefined);
    try {
      const saved = account
        ? await unwrap(
            api().PATCH('/v1/merchant/ledger/accounts/{accountId}', {
              params: { path: { accountId: account.accountId } },
              body: changes,
            }),
          )
        : await unwrap(api().POST('/v1/merchant/ledger/accounts', { body: { code, name, type: type! } }));
      await cache.invalidateQueries({ queryKey: ['ledger-accounts'] });
      onSaved(saved);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'BALANCE_NOT_ZERO') {
        const reference = error.requestId ? ` Reference: ${error.requestId}` : '';
        setFailure(`The account must have a zero balance before it can be archived.${reference}`);
      } else {
        setFailure(changeFailure(error));
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <form method="post" onSubmit={(event) => void save(event)}>
      <fieldset disabled={!ready || busy}>
        <legend>{account ? `Edit account ${account.code}` : 'Add a ledger account'}</legend>
        {!account ? (
          <>
            <label>
              Code
              <input name="code" inputMode="numeric" pattern="[0-9]{4,6}" maxLength={6} required />
            </label>
            <label htmlFor="ledger-account-type">Account type</label>
            <select id="ledger-account-type" name="type" defaultValue="" required>
              <option value="">Choose an account type</option>
              {TYPES.map((type) => (
                <option key={type} value={type}>
                  {type}
                </option>
              ))}
            </select>
          </>
        ) : null}
        <label>
          Account name
          <input name="name" defaultValue={account?.name} maxLength={120} required />
        </label>
        {account ? (
          <>
            <label htmlFor="ledger-account-status">Account status</label>
            <select
              id="ledger-account-status"
              name="status"
              defaultValue={account.status}
              aria-describedby="ledger-archive-rule"
            >
              <option value="active">Active</option>
              <option value="archived">Archived</option>
            </select>
            <p className="hint" id="ledger-archive-rule">
              Only accounts with a zero balance can be archived.
            </p>
          </>
        ) : null}
        <button type="submit">{busy ? 'Saving…' : 'Save account'}</button>{' '}
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </fieldset>
      {failure ? (
        <p className="state state-error" role="alert">
          {failure}
        </p>
      ) : null}
    </form>
  );
}
