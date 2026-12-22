'use client';

import { AcceptInvitation } from '../../auth/accept-invitation';

export default function Page() {
  return (
    <main className="card">
      <h1>Join a business</h1>
      <AcceptInvitation />
    </main>
  );
}
