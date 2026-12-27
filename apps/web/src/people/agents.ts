'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { personName } from './person-name';

/**
 * The business's agents, to put names to ids and to offer a choice. Staff who may not see members get none, and the
 * screens work without. The first 100 members only.
 */
export function useAgents(enabled = true) {
  const members = useQuery({
    queryKey: ['members'],
    enabled,
    queryFn: () => unwrap(api().GET('/v1/merchant/members', { params: { query: { limit: 100 } } })),
  });
  const agents = enabled ? (members.data?.items.filter((member) => member.kind === 'agent') ?? []) : [];
  const nameOf = (membershipId: string) => {
    const agent = agents.find((item) => item.membershipId === membershipId);
    return agent ? personName(agent) : `Agent …${membershipId.slice(-6)}`;
  };
  return { agents, nameOf };
}
