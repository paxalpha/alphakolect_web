'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { api, type Schemas } from '../api/client';
import { ApiError, unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { formatMoney, parseAmount } from '../money';
import { useAgents } from '../people/agents';
import { useCan, useMembership } from '../session/signed-in';
import { allPages, More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';
import { useHydrated } from '../ui/use-hydrated';
import { CustomerName } from './collection-list';
import { remittanceBusinessDate } from './remittance-date';
import { checkHandIn } from './remittance-recovery';
import { RemittanceReview } from './remittance-review';

// Recording an agent's cash hand-in, which approves the collections it covers. The page adds nothing up: the person
// enters the cash they counted, and the server refuses it unless it matches the chosen collections.

type Intent = Schemas['CreateRemittanceRequest'];

/** The most one hand-in may cover (the API's limit). */
const HAND_IN_LIMIT = 200;

/** Everything awaiting approval, of one agent or of all: never a first page, which would leave cash out. */
export function useWaiting(agentMembershipId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: ['collections', 'waiting', agentMembershipId ?? 'every agent'],
    enabled,
    queryFn: () =>
      allPages((cursor) =>
        unwrap(
          api().GET('/v1/merchant/collections', {
            params: { query: { status: 'recorded', agentMembershipId, cursor, limit: 100 } },
          }),
        ),
      ),
  });
}

function Approve({
  onDone,
  onRecovered,
}: {
  onDone: (remittance: Schemas['Remittance']) => void;
  onRecovered: (remittance: Schemas['Remittance']) => void;
}) {
  const ready = useHydrated();
  const cache = useQueryClient();
  const mayReadMembers = useCan('merchant.members.read');
  const { nameOf } = useAgents(mayReadMembers);
  const waiting = useWaiting(undefined);
  const [agent, setAgent] = useState('');
  const agents = [...new Set(waiting.data?.map((item) => item.agentMembershipId))];
  const selected = agents.includes(agent) ? agent : agents[0];
  const own = useWaiting(selected, selected !== undefined);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [counted, setCounted] = useState<{ for: string; value: string }>();
  const [intent, setIntent] = useState<Intent>();
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState<Intent>();
  const [mayRetry, setMayRetry] = useState(false);
  // What the submitted hand-in covered, kept so it can still be read if the answer is lost.
  const [covered, setCovered] = useState<Schemas['Collection'][]>([]);
  const [message, setMessage] = useState<string>();

  const refused = message ? (
    <p className="state-error" role="alert">
      {message}
    </p>
  ) : null;
  if (unconfirmed) {
    return (
      <div>
        <p className="state-error" role="alert">
          The approval outcome is unknown. Check these exact collections before proceeding.
        </p>
        <p>Agent: {nameOf(unconfirmed.agentMembershipId)}</p>
        <p>Cash submitted: {formatMoney({ amountMinor: unconfirmed.cashMinor, currency: 'NGN' })}</p>
        <ul>
          {covered.map((item) => (
            <li key={item.collectionId}>
              {item.collectedOn} — {formatMoney(item.amount)} — <CustomerName customerId={item.customerId} />
              {/* Two alike are told apart by the reference the reconciliation lists. */}
              <span className="hint"> Reference {item.collectionId}</span>
            </li>
          ))}
        </ul>
        <p>
          <a href="#past-remittances">Check past remittances</a>
        </p>
        {message ? <p role="status">{message}</p> : null}
        <button type="button" className="primary" disabled={busy} onClick={() => void verify(unconfirmed)}>
          Check submitted hand-in
        </button>
        {mayRetry ? (
          <button type="button" disabled={busy} onClick={() => void approve(unconfirmed)}>
            Resubmit the same hand-in
          </button>
        ) : null}
      </div>
    );
  }

  if (waiting.isPending) return <Loading what="collections awaiting approval" />;
  if (waiting.isError && !waiting.data)
    return <Failure error={waiting.error} retry={() => void waiting.refetch()} />;

  // A refusal stays in view even when the reload shows nothing left: someone else may have approved these.
  if (selected === undefined)
    return (
      <>
        {refused}
        <Empty>No collections are awaiting approval.</Empty>
      </>
    );
  if (own.isError && !own.data) return <Failure error={own.error} retry={() => void own.refetch()} />;
  const theirs = own.data ?? [];
  const ids = theirs.map((item) => item.collectionId).filter((id) => chosen.has(id));

  // Another agent, another tick, or a reload that drops one: the cash is counted again, and nothing stays confirmed.
  const ticked = `${selected}:${ids.join()}`;
  if (counted && counted.for !== ticked) {
    setCounted(undefined);
    setIntent(undefined);
  }
  const cash = counted?.for === ticked ? counted.value : '';
  // A list that could not be reloaded may be missing or still showing collections: nothing is approved from it.
  const stale = waiting.isError || own.isError;

  const changed = () => {
    setCounted(undefined);
    setIntent(undefined);
    setMessage(undefined);
  };

  function review(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (stale) return;
    const cashMinor = parseAmount(cash);
    if (selected === undefined || ids.length === 0)
      return setMessage('Choose the collections this cash covers.');
    if (ids.length > HAND_IN_LIMIT) return setMessage('Choose up to 200 collections per hand-in.');
    if (!cashMinor || cashMinor === '0')
      return setMessage('Enter the cash counted, for example 1500 or 1,500.50.');
    setMessage(undefined);
    setCovered(theirs.filter((item) => ids.includes(item.collectionId)));
    setIntent({ agentMembershipId: selected, collectionIds: ids, cashMinor });
  }

  async function verify(body: Intent) {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setMayRetry(false);
    setMessage('Checking collection records…');
    try {
      const result = await checkHandIn(body);
      if (result.outcome === 'approved') {
        setUnconfirmed(undefined);
        setMessage(undefined);
        onRecovered(result.remittance);
      } else if (result.outcome === 'recorded') {
        setMayRetry(true);
        setMessage(
          'All submitted collections are still awaiting approval. Only the same hand-in can be resubmitted.',
        );
      } else {
        setMessage(
          'No matching hand-in could be confirmed. Review the records before taking further action.',
        );
      }
    } catch {
      setMessage('The records could not be checked. Try checking again.');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  async function approve(body: Intent) {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setMayRetry(false);
    setMessage(undefined);
    try {
      const remittance = await unwrap(api().POST('/v1/merchant/remittances', { body }));
      setIntent(undefined);
      setUnconfirmed(undefined);
      setChosen(new Set());
      setCounted(undefined);
      onDone(remittance);
    } catch (error) {
      setIntent(undefined);
      if (error instanceof ApiError && (error.status === 0 || error.status >= 500)) {
        setUnconfirmed(body);
        setChosen(new Set());
        setCounted(undefined);
      } else {
        setMessage(changeFailure(error));
      }
    } finally {
      // Whatever happened, show what the server holds now.
      await cache.invalidateQueries();
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <form method="post" onSubmit={review} noValidate>
      <label>
        Agent
        <select
          value={selected}
          disabled={busy}
          onChange={(event) => {
            setAgent(event.target.value);
            setChosen(new Set());
            changed();
          }}
        >
          {agents.map((id) => (
            <option key={id} value={id}>
              {nameOf(id)}
            </option>
          ))}
        </select>
      </label>
      {stale ? (
        <div className="state state-error" role="alert">
          <p>
            The list could not be reloaded, so it may be out of date. Nothing can be approved until it loads.
          </p>
          <button
            type="button"
            onClick={() => {
              void waiting.refetch();
              void own.refetch();
            }}
          >
            Try again
          </button>
        </div>
      ) : null}
      <fieldset disabled={busy}>
        <legend>Collections awaiting approval</legend>
        {own.isPending ? <Loading what="this agent’s collections" /> : null}
        {own.isSuccess ? (
          <p>
            {/* A count only: the cash is counted without being told what it should come to. */}
            {ids.length} of {theirs.length} ticked
            {theirs.length > HAND_IN_LIMIT
              ? `. One hand-in takes up to ${HAND_IN_LIMIT}: ${theirs.length - HAND_IN_LIMIT} more stay for the next one.`
              : ''}{' '}
            <button
              type="button"
              onClick={() => {
                setChosen(new Set(theirs.slice(0, HAND_IN_LIMIT).map((item) => item.collectionId)));
                changed();
              }}
            >
              {theirs.length > HAND_IN_LIMIT ? `Select first ${HAND_IN_LIMIT}` : 'Select all'}
            </button>{' '}
            <button
              type="button"
              disabled={ids.length === 0}
              onClick={() => {
                setChosen(new Set());
                changed();
              }}
            >
              Clear selection
            </button>
          </p>
        ) : null}
        {theirs.map((item) => (
          <label key={item.collectionId}>
            <input
              type="checkbox"
              checked={chosen.has(item.collectionId)}
              onChange={(event) => {
                const next = new Set(chosen);
                if (event.target.checked) next.add(item.collectionId);
                else next.delete(item.collectionId);
                setChosen(next);
                changed();
              }}
            />
            {item.collectedOn} — {formatMoney(item.amount)} — <CustomerName customerId={item.customerId} />
          </label>
        ))}
      </fieldset>
      <label>
        Cash counted (NGN)
        <input
          inputMode="decimal"
          autoComplete="off"
          value={cash}
          disabled={busy}
          onChange={(event) => {
            changed();
            setCounted({ for: ticked, value: event.target.value });
          }}
        />
      </label>
      {refused}
      {intent ? (
        <div role="group" aria-label="Confirm approval">
          <p>
            Approve {intent.collectionIds.length} collection(s) from {nameOf(intent.agentMembershipId)} for
            cash of {formatMoney({ amountMinor: intent.cashMinor, currency: 'NGN' })}? The customers are
            credited and fees are taken. This cannot be undone here.
          </p>
          <button
            type="button"
            className="primary"
            disabled={busy || stale}
            onClick={() => void approve(intent)}
          >
            {busy ? 'Approving…' : 'Confirm and approve'}
          </button>
        </div>
      ) : (
        <button type="submit" disabled={!ready || busy || stale}>
          Review approval
        </button>
      )}
    </form>
  );
}

function PastRemittances({ onReview }: { onReview: (item: Schemas['Remittance']) => void }) {
  const { branchId } = useMembership();
  const mayReadMembers = useCan('merchant.members.read');
  const { nameOf } = useAgents(mayReadMembers);
  const { query, items } = useCursorPages(['remittances'], (cursor) =>
    unwrap(api().GET('/v1/merchant/remittances', { params: { query: { cursor } } })),
  );

  if (query.isPending) return <Loading what="remittances" />;
  if (query.isError && items.length === 0)
    return <Failure error={query.error} retry={() => void query.refetch()} />;
  if (items.length === 0)
    return (
      <Empty>
        No remittances yet.
        {branchId ? ' You see only hand-ins made up wholly of your branch’s customers.' : ''}
      </Empty>
    );

  return (
    <>
      <div className="table">
        <table>
          <thead>
            <tr>
              <th>Approved on (WAT)</th>
              <th>Agent</th>
              <th>Cash</th>
              <th>Collections</th>
              <th>Fees</th>
              <th>Review</th>
            </tr>
          </thead>
          <tbody>
            {items.map((remittance) => (
              <tr key={remittance.remittanceId}>
                <td>
                  <time dateTime={remittance.createdAt}>{remittanceBusinessDate(remittance.createdAt)}</time>
                </td>
                <td>{nameOf(remittance.agentMembershipId)}</td>
                <td>{formatMoney(remittance.cash)}</td>
                <td>
                  <a href={`/collections?remittanceId=${remittance.remittanceId}`}>
                    {remittance.collectionCount} collection(s)
                  </a>
                  {remittance.undone ? <span className="hint"> {remittance.undone.count} undone</span> : null}
                </td>
                <td>{formatMoney(remittance.feeTotal)}</td>
                <td>
                  <button type="button" onClick={() => onReview(remittance)}>
                    Review hand-in
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <More query={query} />
    </>
  );
}

export function Remittances() {
  // The API grants reads and approval independently. The browser requires both to inspect and approve a hand-in.
  const mayRead = useCan('merchant.savings.read');
  const mayApprove = useCan('merchant.remittances.approve');
  const [done, setDone] = useState<Schemas['Remittance']>();
  const [reviewed, setReviewed] = useState<Schemas['Remittance']>();

  if (!mayRead) {
    return (
      <>
        <h1>Remittances</h1>
        <p role="alert">
          Your account is not allowed to view remittances.
          {mayApprove
            ? ' Ask a business owner for savings read permission to review collections before approval.'
            : ''}
        </p>
      </>
    );
  }
  return (
    <>
      <h1>Remittances</h1>
      {done ? (
        <div>
          <p role="status">
            Approved: {done.collectionCount} collection(s), cash {formatMoney(done.cash)}, fees{' '}
            {formatMoney(done.feeTotal)}.
          </p>
          <button type="button" onClick={() => setReviewed(done)}>
            Review approved hand-in
          </button>
        </div>
      ) : null}
      {mayApprove ? (
        <section aria-label="Approve a hand-in">
          <h2>Approve a hand-in</h2>
          <Approve onDone={setDone} onRecovered={setReviewed} />
        </section>
      ) : null}
      <section aria-label="Past remittances" id="past-remittances">
        <h2>Past remittances</h2>
        <PastRemittances onReview={setReviewed} />
      </section>
      {reviewed ? <RemittanceReview key={reviewed.remittanceId} remittance={reviewed} /> : null}
    </>
  );
}
