'use client';

import { useCan } from '../session/signed-in';
import { useBranches } from './branches';
import { useRoles } from './roles';

/** Assignment catalogues remain independently permission-gated. Archived entries are labels only. */
export function useAssignmentOptions() {
  const mayReadRoles = useCan('merchant.roles.read');
  const mayReadBranches = useCan('merchant.branches.read');
  const roles = useRoles(mayReadRoles);
  const branches = useBranches(mayReadBranches);
  const roleItems = mayReadRoles ? (roles.data?.items ?? []) : [];
  const branchItems = mayReadBranches ? (branches.data?.items ?? []) : [];

  return {
    mayReadRoles,
    mayReadBranches,
    roles,
    branches,
    activeRoles: roleItems.filter((item) => item.status === 'active'),
    activeBranches: branchItems.filter((item) => item.status === 'active'),
    roleName(id: string | null) {
      if (!id) return '—';
      // Someone who may not read roles is told nothing about them, not that one is missing.
      if (!mayReadRoles) return '';
      const role = roleItems.find((item) => item.roleId === id);
      return role ? role.name + (role.status === 'archived' ? ' (archived)' : '') : 'Role unavailable';
    },
    branchName(id: string | null) {
      if (!id) return 'All branches';
      const branch = branchItems.find((item) => item.branchId === id);
      return branch
        ? branch.name + (branch.status === 'archived' ? ' (archived)' : '')
        : 'Branch unavailable';
    },
  };
}
