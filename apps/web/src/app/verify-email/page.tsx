'use client';

import { ConfirmEmail } from '../../auth/confirm-email';

export default function Page() {
  return (
    <main className="card">
      <h1>Confirm your email address</h1>
      <ConfirmEmail />
    </main>
  );
}
