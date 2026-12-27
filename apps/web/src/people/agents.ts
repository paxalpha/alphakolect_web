'use client';

import { useQuery } from '@tanstack/react-query';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { allPages } from '../ui/pages';
import { useMyBranch } from './my-branch';
import { personName } from './person-name';

/**
 * The business's agents, to put names to ids and to offer a choice: from every page of the members, or for a
 * branch-limited person who may not see them, the agents of their own branch. Others get none, and the screens work
 * without.
 */
export function useAgents(enabled = true) {
  const members = useQuery({
    queryKey: ['members', 'every one'],
    enabled,
    // Every page: an agent left out could not be chosen.
    queryFn: () =>
      allPages((cursor) =>
        unwrap(api().GET('/v1/merchant/members', { params: { query: { cursor, limit: 100 } } })),
      ),
  });
  const mine = useMyBranch();
  const listed: Pick<Schemas['Member'], 'membershipId' | 'email' | 'displayName' | 'status'>[] | undefined =
    enabled ? members.data?.filter((member) => member.kind === 'agent') : undefined;
  // Only agents that can still work are listed for a branch.
  const agents = listed ?? mine?.agents?.map((agent) => ({ ...agent, status: 'active' as const })) ?? [];
  const nameOf = (membershipId: string) => {
    const agent = agents.find((item) => item.membershipId === membershipId);
    return agent ? personName(agent) : `Agent …${membershipId.slice(-6)}`;
  };
  return { agents, nameOf };
}
