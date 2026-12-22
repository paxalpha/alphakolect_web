'use client';

import { useParams } from 'next/navigation';
import { AgentDetails } from '../../../../merchant-agents/agent-details';

export default function AgentPage() {
  const { membershipId } = useParams<{ membershipId: string }>();
  return <AgentDetails membershipId={membershipId} />;
}
