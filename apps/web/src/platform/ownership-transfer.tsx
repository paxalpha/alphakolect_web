'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { personName } from '../people/person-name';
import { More, useCursorPages } from '../ui/pages';
import { Failure, Loading } from '../ui/states';

/**
 * Making a staff member the owner. The former owner stays as staff and takes the role the new owner holds now: the
 * platform has no list of a business's roles to choose another.
 */
export function OwnershipTransfer({ merchantId }: { merchantId: string }) {
  const cache = useQueryClient();
  const { query, items } = useCursorPages(['platform-business-members', merchantId], (cursor) =>
    unwrap(
      api().GET('/v1/platform/merchants/{merchantId}/members', {
        params: { path: { merchantId }, query: { cursor } },
      }),
    ),
  );
  const candidates = items.filter(
    (item) => item.kind === 'staff' && item.status === 'active' && item.roleId !== null,
  );
  const [chosen, setChosen] = useState('');
  const [deactivate, setDeactivate] = useState(false);
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const [done, setDone] = useState<string>();
  const next = candidates.find((item) => item.membershipId === chosen);

  async function transfer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (!next?.roleId) return setMessage('Choose the staff member who will own the business.');
    if (!review) {
      setMessage(undefined);
      return setReview(true);
    }
    setBusy(true);
    setMessage(undefined);
    try {
      await unwrap(
        api().POST('/v1/platform/merchants/{merchantId}/transfer-ownership', {
          params: { path: { merchantId } },
          body: {
            newOwnerMembershipId: next.membershipId,
            formerOwnerRoleId: next.roleId,
            deactivateFormerOwner: deactivate,
          },
        }),
      );
      setDone(`${personName(next)} is now the owner.`);
      setChosen('');
    } catch (error) {
      setMessage(changeFailure(error));
    } finally {
      setReview(false);
      await cache.invalidateQueries({ queryKey: ['platform-business-members', merchantId] });
      setBusy(false);
    }
  }

  return (
    <section aria-label="Ownership">
      <h3>Ownership</h3>
      {done ? <p role="status">{done}</p> : null}
      {query.isPending ? (
        <Loading what="business members" />
      ) : query.isError && !items.length ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : !candidates.length ? (
        <p>
          Ownership can only pass to an active staff member with a role. The business has none
          {query.hasNextPage ? ' on the pages loaded' : ''}: its owner invites one first.
        </p>
      ) : (
        <form method="post" onSubmit={(event) => void transfer(event)}>
          <label>
            New owner
            <select
              value={chosen}
              disabled={busy}
              onChange={(event) => {
                setChosen(event.target.value);
                setReview(false);
                setDone(undefined);
              }}
            >
              <option value="">Choose a staff member</option>
              {candidates.map((item) => (
                <option key={item.membershipId} value={item.membershipId}>
                  {item.displayName ? `${item.displayName} (${item.email})` : item.email}
                </option>
              ))}
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={deactivate}
              disabled={busy}
              onChange={(event) => {
                setDeactivate(event.target.checked);
                setReview(false);
              }}
            />
            Deactivate the former owner
          </label>
          {review && next ? (
            <p>
              {personName(next)} will own the business. The former owner{' '}
              {deactivate ? 'will lose access' : 'stays as staff, with the role the new owner holds now'}.
            </p>
          ) : null}
          {message ? (
            <p className="state-error" role="alert">
              {message}
            </p>
          ) : null}
          <button type="submit" disabled={busy}>
            {review ? 'Confirm transfer of ownership' : 'Transfer ownership'}
          </button>
        </form>
      )}
      <More query={query} />
    </section>
  );
}
