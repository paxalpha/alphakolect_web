'use client';

import { useCan } from '../../../session/signed-in';
import { Roles } from '../../../setup/roles';

export default function RolesPage() {
  const mayRead = useCan('merchant.roles.read');
  return (
    <>
      <h1>Roles</h1>
      {mayRead ? <Roles /> : <p role="alert">Your account is not allowed to view roles.</p>}
    </>
  );
}
