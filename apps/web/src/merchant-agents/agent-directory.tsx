'use client';

import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { useCan } from '../session/signed-in';
import { More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';
import { personName } from '../people/person-name';

export function AgentDirectory() {
  const canRead = useCan('merchant.members.read');
  return (
    <>
      <h1>Agents</h1>
      {canRead ? <Agents /> : <p role="alert">Your account is not allowed to view agents.</p>}
    </>
  );
}

function Agents() {
  // The membership endpoint pages all membership kinds. Keep its cursor even on pages with no agents.
  const { query, items } = useCursorPages(['members', 'pages'], (cursor) =>
    unwrap(api().GET('/v1/merchant/members', { params: { query: { cursor } } })),
  );
  const agents = items.filter((member) => member.kind === 'agent');

  if (query.isPending) return <Loading what="agents" />;
  if (query.isError && items.length === 0) {
    return <Failure error={query.error} retry={() => void query.refetch()} />;
  }

  return (
    <>
      {agents.length === 0 ? (
        <Empty>{query.hasNextPage ? 'No agents on the pages loaded.' : 'No agents yet.'}</Empty>
      ) : (
        <div className="table">
          <table>
            <thead>
              <tr>
                <th>Email</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {agents.map((agent) => (
                <tr key={agent.membershipId}>
                  <td>
                    <a href={`/agents/${agent.membershipId}`}>{personName(agent)}</a>
                  </td>
                  <td>{agent.status === 'active' ? 'Active' : 'Deactivated'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <More query={query} />
    </>
  );
}
