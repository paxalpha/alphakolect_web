'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { formatMoney, parseAmount } from '../money';
import { useAgents } from '../people/agents';
import { useCan } from '../session/signed-in';
import { More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';
import { useHydrated } from '../ui/use-hydrated';
import { CustomerName } from './collection-list';

// Recording an agent's cash hand-in, which approves the collections it covers. The page adds nothing up: the person
// enters the cash they counted, and the server refuses it unless it matches the chosen collections.

type Intent = { agentMembershipId: string; collectionIds: string[]; cashMinor: string };

function Approve({ onDone }: { onDone: (remittance: Schemas['Remittance']) => void }) {
  const ready = useHydrated();
  const cache = useQueryClient();
  const { nameOf } = useAgents();
  const waiting = useQuery({
    queryKey: ['collections', 'waiting'],
    queryFn: () =>
      unwrap(
        api().GET('/v1/merchant/collections', { params: { query: { status: 'recorded', limit: 100 } } }),
      ),
  });
  const [agent, setAgent] = useState('');
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [cash, setCash] = useState('');
  const [intent, setIntent] = useState<Intent>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();

  if (waiting.isPending) return <Loading what="collections awaiting approval" />;
  if (waiting.isError) return <Failure error={waiting.error} retry={() => void waiting.refetch()} />;
  const agents = [...new Set(waiting.data.items.map((item) => item.agentMembershipId))];
  const refused = message ? (
    <p className="state-error" role="alert">
      {message}
    </p>
  ) : null;
  // A refusal stays in view even when the reload shows nothing left: someone else may have approved these.
  if (agents.length === 0)
    return (
      <>
        {refused}
        <Empty>No collections are awaiting approval.</Empty>
      </>
    );
  const selected = agents.includes(agent) ? agent : agents[0]!;
  const theirs = waiting.data.items.filter((item) => item.agentMembershipId === selected);
  const ids = theirs.map((item) => item.collectionId).filter((id) => chosen.has(id));

  const changed = () => {
    setIntent(undefined);
    setMessage(undefined);
  };

  function review(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cashMinor = parseAmount(cash);
    if (ids.length === 0) return setMessage('Choose the collections this cash covers.');
    if (cashMinor === undefined) return setMessage('Enter the cash counted, for example 1500 or 1,500.50.');
    setMessage(undefined);
    setIntent({ agentMembershipId: selected, collectionIds: ids, cashMinor });
  }

  async function approve(body: Intent) {
    setBusy(true);
    setMessage(undefined);
    try {
      const remittance = await unwrap(api().POST('/v1/merchant/remittances', { body }));
      setIntent(undefined);
      setChosen(new Set());
      setCash('');
      onDone(remittance);
    } catch (error) {
      setIntent(undefined);
      setMessage(changeFailure(error));
    }
    setBusy(false);
    // Whatever happened, show what the server holds now.
    await cache.invalidateQueries();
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
      <fieldset disabled={busy}>
        <legend>Collections awaiting approval</legend>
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
      {waiting.data.nextCursor ? (
        <p className="state">
          Only the first 100 awaiting collections are shown. Approve these, then the rest.
        </p>
      ) : null}
      <label>
        Cash counted (NGN)
        <input
          inputMode="decimal"
          autoComplete="off"
          value={cash}
          disabled={busy}
          onChange={(event) => {
            setCash(event.target.value);
            changed();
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
          <button type="button" disabled={busy} onClick={() => void approve(intent)}>
            {busy ? 'Approving…' : 'Confirm and approve'}
          </button>
        </div>
      ) : (
        <button type="submit" disabled={!ready || busy}>
          Review approval
        </button>
      )}
    </form>
  );
}

function PastRemittances() {
  const { nameOf } = useAgents();
  const { query, items } = useCursorPages(['remittances'], (cursor) =>
    unwrap(api().GET('/v1/merchant/remittances', { params: { query: { cursor } } })),
  );

  if (query.isPending) return <Loading what="remittances" />;
  if (query.isError && items.length === 0)
    return <Failure error={query.error} retry={() => void query.refetch()} />;
  if (items.length === 0) return <Empty>No remittances yet.</Empty>;

  return (
    <>
      <div className="table">
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Agent</th>
              <th>Cash</th>
              <th>Collections</th>
              <th>Fees</th>
            </tr>
          </thead>
          <tbody>
            {items.map((remittance) => (
              <tr key={remittance.remittanceId}>
                <td>{remittance.createdAt.slice(0, 10)}</td>
                <td>{nameOf(remittance.agentMembershipId)}</td>
                <td>{formatMoney(remittance.cash)}</td>
                <td>
                  <a href={`/collections?remittanceId=${remittance.remittanceId}`}>
                    {remittance.collectionCount} collection(s)
                  </a>
                </td>
                <td>{formatMoney(remittance.feeTotal)}</td>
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
  const mayApprove = useCan('merchant.remittances.approve');
  const [done, setDone] = useState<Schemas['Remittance']>();
  return (
    <>
      <h1>Remittances</h1>
      {done ? (
        <p role="status">
          Approved: {done.collectionCount} collection(s), cash {formatMoney(done.cash)}, fees{' '}
          {formatMoney(done.feeTotal)}.
        </p>
      ) : null}
      {mayApprove ? (
        <section aria-label="Approve a hand-in">
          <h2>Approve a hand-in</h2>
          <Approve onDone={setDone} />
        </section>
      ) : null}
      <section aria-label="Past remittances">
        <h2>Past remittances</h2>
        <PastRemittances />
      </section>
    </>
  );
}
