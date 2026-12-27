'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api/client';
import { ApiError, unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { useAgents } from '../people/agents';
import { useMyBranch } from '../people/my-branch';
import { useMembership } from '../session/signed-in';
import { Empty, Failure, Loading } from '../ui/states';
import { useHydrated } from '../ui/use-hydrated';
import { personName } from '../people/person-name';

export function CustomerCreate({ go }: { go: (path: `/${string}`) => void }) {
  const ready = useHydrated();
  const own = useMembership().branchId;
  const branches = useQuery({
    queryKey: ['branches'],
    queryFn: () => unwrap(api().GET('/v1/merchant/branches')),
    enabled: own === null,
  });
  const { agents } = useAgents();
  const mine = useMyBranch();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();

  if (own === null && branches.isPending) return <Loading what="branches" />;
  if (own === null && branches.error instanceof ApiError && branches.error.status === 403)
    return (
      <p role="alert">
        Your role is not allowed to view branches, so a customer cannot be put in one. Ask a business owner
        for branch read permission.
      </p>
    );
  if (own === null && branches.isError)
    return <Failure error={branches.error} retry={() => void branches.refetch()} />;
  const open = branches.data?.items.filter((branch) => branch.status === 'active') ?? [];
  if (own === null && open.length === 0)
    return (
      <Empty>
        No branch exists yet. One must be set up before customers can be added:{' '}
        <a href="/setup">set up the business</a>.
      </Empty>
    );

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (name: string) => String(form.get(name) ?? '').trim();
    const branchId = own ?? text('branchId');
    if (!text('fullName') || !text('phone') || !branchId)
      return setMessage('Enter the name, the phone number and the branch.');
    setBusy(true);
    setMessage(undefined);
    try {
      const customer = await unwrap(
        api().POST('/v1/merchant/customers', {
          body: {
            branchId,
            fullName: text('fullName'),
            phone: text('phone'),
            email: text('email') || undefined,
            nickname: text('nickname') || undefined,
            address: text('address') || undefined,
            agentMembershipId: text('agentMembershipId') || undefined,
          },
        }),
      );
      go(`/customers/${customer.customerId}`);
    } catch (error) {
      setMessage(changeFailure(error));
      setBusy(false);
    }
  }

  return (
    <>
      <h1>Add a customer</h1>
      <form method="post" onSubmit={submit} noValidate>
        <label>
          Full name
          <input name="fullName" maxLength={120} autoComplete="off" />
        </label>
        <label>
          Phone
          <input name="phone" type="tel" maxLength={24} autoComplete="off" />
        </label>
        <label>
          Email (optional)
          <input name="email" type="email" maxLength={254} autoComplete="off" />
        </label>
        <label>
          Nickname (optional)
          <input name="nickname" maxLength={60} autoComplete="off" />
        </label>
        <label>
          Address (optional)
          <input name="address" maxLength={300} autoComplete="off" />
        </label>
        {own === null ? (
          <label>
            Branch
            <select name="branchId">
              {open.map((branch) => (
                <option key={branch.branchId} value={branch.branchId}>
                  {branch.name}
                </option>
              ))}
            </select>
          </label>
        ) : mine ? (
          <p>Branch: {mine.name}</p>
        ) : null}
        {agents.length > 0 ? (
          <label>
            Agent
            <select name="agentMembershipId" defaultValue="">
              <option value="">No agent</option>
              {agents
                .filter((agent) => agent.status === 'active')
                .map((agent) => (
                  <option key={agent.membershipId} value={agent.membershipId}>
                    {personName(agent)}
                  </option>
                ))}
            </select>
          </label>
        ) : null}
        {message ? (
          <p className="state-error" role="alert">
            {message}
          </p>
        ) : null}
        <button type="submit" disabled={!ready || busy}>
          {busy ? 'Saving…' : 'Save customer'}
        </button>
      </form>
    </>
  );
}
