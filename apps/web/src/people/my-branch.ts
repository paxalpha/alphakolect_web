import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { useMembership } from '../session/signed-in';

/**
 * A branch-limited person's own branch and, if they approve hand-ins, its agents: what names them to someone who may
 * not list branches or members. Nothing is kept once the API refuses it.
 */
export function useMyBranch() {
  const { branchId } = useMembership();
  const query = useQuery({
    queryKey: ['my-branch', branchId],
    enabled: branchId !== null,
    retry: false,
    queryFn: () => unwrap(api().GET('/v1/merchant/my-branch')),
  });
  return query.isError ? undefined : query.data;
}
