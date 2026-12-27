'use client';

import { useQuery } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { useCan } from '../session/signed-in';
import { More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';
import { useHydrated } from '../ui/use-hydrated';
import { useCustomerChange } from './customer-change';
import { formatCustomerDate } from './customer-labels';
import { personName } from '../people/person-name';

export function CustomerAssignments({ customer }: { customer: Schemas['Customer'] }) {
  const ready = useHydrated();
  const mayAssign = useCan('merchant.customers.assign');
  const mayReadMembers = useCan('merchant.members.read');
  const customerId = customer.customerId;
  const heading = useRef<HTMLHeadingElement>(null);
  const history = useQuery({
    queryKey: ['customer-assignments', customerId],
    queryFn: () =>
      unwrap(
        api().GET('/v1/merchant/customers/{customerId}/assignments', {
          params: { path: { customerId } },
        }),
      ),
  });
  const roster = useCursorPages(
    ['members', 'pages'],
    (cursor) => unwrap(api().GET('/v1/merchant/members', { params: { query: { cursor } } })),
    mayReadMembers,
  );
  const agents = mayReadMembers ? roster.items.filter((item) => item.kind === 'agent') : [];
  const candidates = agents.filter(
    (agent) => agent.status === 'active' && agent.membershipId !== customer.agentMembershipId,
  );
  const nameOf = (id: string) => {
    const agent = agents.find((item) => item.membershipId === id);
    return agent
      ? personName(agent) + (agent.status === 'deactivated' ? ' (deactivated)' : '')
      : `Agent …${id.slice(-6)}`;
  };
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState('');
  const [notice, setNotice] = useState<string>();
  const [message, setMessage] = useState<string>();
  const change = useCustomerChange(customerId);

  function close() {
    setOpen(false);
    setSelection('');
    setMessage(undefined);
    heading.current?.focus();
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selection || change.isPending || !mayAssign || customer.status !== 'active') return;
    const agentMembershipId = selection === 'unassigned' ? null : selection;
    if (agentMembershipId && !candidates.some((agent) => agent.membershipId === agentMembershipId)) {
      return setMessage('Choose an active agent from this business.');
    }
    setMessage(undefined);
    try {
      const updated = await change.mutateAsync(() =>
        unwrap(
          api().PUT('/v1/merchant/customers/{customerId}/agent', {
            params: { path: { customerId } },
            body: { agentMembershipId },
          }),
        ),
      );
      setNotice(updated.agentMembershipId ? 'Agent assignment saved.' : 'Agent assignment removed.');
      close();
    } catch (error) {
      setMessage(changeFailure(error));
    }
  }

  return (
    <section aria-labelledby="customer-agent-heading">
      <h2 id="customer-agent-heading" ref={heading} tabIndex={-1}>
        Agent assignment
      </h2>
      <dl>
        <dt>Current agent</dt>
        <dd>{customer.agentMembershipId ? nameOf(customer.agentMembershipId) : 'No agent'}</dd>
      </dl>
      {notice ? <p role="status">{notice}</p> : null}
      {mayAssign && customer.status === 'active' ? (
        open ? (
          <form method="post" onSubmit={save} aria-label="Change agent assignment">
            {mayReadMembers && roster.query.isPending ? <Loading what="agents" /> : null}
            {mayReadMembers && roster.query.isError && roster.items.length === 0 ? (
              <Failure error={roster.query.error} retry={() => void roster.query.refetch()} />
            ) : null}
            {!mayReadMembers ? <p>Viewing available agents requires membership read access.</p> : null}
            <label>
              New agent assignment
              <select
                value={selection}
                disabled={change.isPending}
                onChange={(event) => setSelection(event.target.value)}
                required
              >
                <option value="">Choose a change</option>
                {customer.agentMembershipId ? <option value="unassigned">No agent</option> : null}
                {candidates.map((agent) => (
                  <option key={agent.membershipId} value={agent.membershipId}>
                    {personName(agent)}
                  </option>
                ))}
              </select>
            </label>
            {message ? (
              <p className="state-error" role="alert">
                {message}
              </p>
            ) : null}
            <button type="submit" disabled={!selection || change.isPending}>
              {change.isPending ? 'Saving…' : 'Save assignment'}
            </button>{' '}
            <button type="button" disabled={change.isPending} onClick={close}>
              Cancel
            </button>
          </form>
        ) : (
          <button
            type="button"
            disabled={!ready}
            onClick={() => {
              setNotice(undefined);
              setOpen(true);
            }}
          >
            Change agent assignment
          </button>
        )
      ) : null}
      {mayReadMembers && (open || customer.agentMembershipId || !!history.data?.items.length) ? (
        <More query={roster.query} />
      ) : null}

      <section aria-label="Assignment history">
        <h3>Assignment history</h3>
        {history.isPending ? (
          <Loading what="assignment history" />
        ) : history.isError ? (
          <Failure error={history.error} retry={() => void history.refetch()} />
        ) : history.data.items.length === 0 ? (
          <Empty>No assignments recorded.</Empty>
        ) : (
          <div className="table">
            <table>
              <thead>
                <tr>
                  <th>Agent</th>
                  <th>Assigned on</th>
                  <th>Ended on</th>
                </tr>
              </thead>
              <tbody>
                {history.data.items.map((item) => (
                  <tr key={item.assignmentId}>
                    <td>{nameOf(item.agentMembershipId)}</td>
                    <td>
                      <time dateTime={item.assignedAt}>{formatCustomerDate(item.assignedAt)}</time>
                    </td>
                    <td>
                      {item.endedAt ? (
                        <time dateTime={item.endedAt}>{formatCustomerDate(item.endedAt)}</time>
                      ) : (
                        'Current'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </section>
  );
}
