'use client';

import { useCan } from '../session/signed-in';
import { Branches } from './branches';
import { Invitations } from './invitations';
import { Packages } from './packages';
import { Roles } from './roles';

/** What a new business needs before its people can work: branches, packages, roles and invitations. */
export function Setup() {
  const branches = useCan('merchant.branches.read');
  const canCreateBranches = useCan('merchant.branches.manage');
  const packages = useCan('merchant.savings.read');
  const roles = useCan('merchant.roles.read');
  const invitations = useCan('merchant.invitations.read');
  return (
    <>
      <h1>Set up the business</h1>
      {branches || canCreateBranches ? (
        <section aria-label="Branches">
          <h2>Branches</h2>
          <Branches />
        </section>
      ) : null}
      {packages ? (
        <section aria-label="Savings packages">
          <h2>Savings packages</h2>
          <Packages />
        </section>
      ) : null}
      {roles ? (
        <section aria-label="Roles">
          <h2>Roles</h2>
          <Roles />
        </section>
      ) : null}
      {invitations ? (
        <section aria-label="Invitations">
          <h2>Invite staff and agents</h2>
          <Invitations />
        </section>
      ) : null}
    </>
  );
}
