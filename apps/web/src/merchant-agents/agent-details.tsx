'use client';

import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { api, type Schemas } from '../api/client';
import { ApiError, unwrap } from '../api/errors';
import { useCan, useMembership } from '../session/signed-in';
import { MemberChange } from '../staff/member-change';
import { Empty, Failure, Loading } from '../ui/states';
import { useHydrated } from '../ui/use-hydrated';
import { AgentActivity } from './agent-activity';
import { personName } from '../people/person-name';

const watDate = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Africa/Lagos' });

export function AgentDetails({ membershipId }: { membershipId: string }) {
  const canRead = useCan('merchant.members.read');
  return (
    <>
      <p>
        <a href="/agents">All agents</a>
      </p>
      {canRead ? (
        <Agent membershipId={membershipId} />
      ) : (
        <>
          <h1>Agent details</h1>
          <p role="alert">Your account is not allowed to view agents.</p>
        </>
      )}
    </>
  );
}

function Agent({ membershipId }: { membershipId: string }) {
  const member = useQuery({
    queryKey: ['members', 'agent', membershipId],
    queryFn: () =>
      unwrap(api().GET('/v1/merchant/members/{membershipId}', { params: { path: { membershipId } } })),
  });

  if (member.isPending) return <Loading what="agent details" />;
  if (member.isError) {
    if (member.error instanceof ApiError && [400, 404].includes(member.error.status)) {
      return <Empty>Agent not found.</Empty>;
    }
    return <Failure error={member.error} retry={() => void member.refetch()} />;
  }
  if (member.data.kind !== 'agent') return <Empty>Agent not found.</Empty>;

  return <AgentProfile key={membershipId} member={member.data} />;
}

function AgentProfile({ member }: { member: Schemas['Member'] }) {
  const owner = useMembership().kind === 'owner';
  const mayManage = useCan('merchant.members.manage');
  const ready = useHydrated();
  const heading = useRef<HTMLHeadingElement>(null);
  const [action, setAction] = useState<'deactivate' | 'reactivate'>();
  const [notice, setNotice] = useState<string>();
  const active = member.status === 'active';

  function close(message?: string) {
    setAction(undefined);
    if (message) setNotice(message);
    heading.current?.focus();
  }

  return (
    <>
      <h1 ref={heading} tabIndex={-1}>
        {personName(member)}
      </h1>
      {member.displayName ? <p>{member.email}</p> : null}
      <section aria-label="Agent membership">
        <h2>Membership</h2>
        <dl>
          <dt>Status</dt>
          <dd>{active ? 'Active' : 'Deactivated'}</dd>
          <dt>Joined</dt>
          <dd>
            <time dateTime={member.createdAt}>{watDate.format(new Date(member.createdAt))}</time>
          </dd>
          {member.deactivatedAt ? (
            <>
              <dt>Deactivated on</dt>
              <dd>
                <time dateTime={member.deactivatedAt}>{watDate.format(new Date(member.deactivatedAt))}</time>
              </dd>
            </>
          ) : null}
        </dl>
        {notice ? <p role="status">{notice}</p> : null}
        {owner && mayManage ? (
          action ? (
            <MemberChange action={action} member={member} onClose={close} />
          ) : (
            <button
              type="button"
              disabled={!ready}
              onClick={() => {
                setNotice(undefined);
                setAction(active ? 'deactivate' : 'reactivate');
              }}
            >
              {active ? 'Deactivate' : 'Reactivate'}
            </button>
          )
        ) : null}
      </section>
      <AgentActivity membershipId={member.membershipId} />
    </>
  );
}
