'use client';

import { useCan } from '../session/signed-in';
import { Invitations } from '../setup/invitations';
import { Members } from './members';

export function StaffManagement() {
  const mayReadMembers = useCan('merchant.members.read');
  const mayReadInvitations = useCan('merchant.invitations.read');

  return (
    <>
      <h1>Staff management</h1>
      {!mayReadMembers && !mayReadInvitations ? (
        <p role="alert">Your account is not allowed to view memberships or invitations.</p>
      ) : null}
      {mayReadMembers ? (
        <section aria-label="Memberships">
          <h2>Memberships</h2>
          <Members />
        </section>
      ) : null}
      {mayReadInvitations ? (
        <section aria-label="Invitations">
          <h2>Invitations</h2>
          <Invitations />
        </section>
      ) : null}
    </>
  );
}
