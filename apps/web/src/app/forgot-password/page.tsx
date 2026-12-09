'use client';

import { ForgotPassword } from '../../auth/forgot-password';

export default function Page() {
  return (
    <main className="card">
      <h1>Forgot your password</h1>
      <ForgotPassword />
    </main>
  );
}
