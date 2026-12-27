'use client';

import { SessionEnded } from '../../auth/session-ended';
import { SignInForm } from '../../auth/sign-in-form';
import { visit } from '../../ui/visit';

export default function LoginPage() {
  return (
    <main className="card">
      <h1>Sign in</h1>
      <SessionEnded />
      <SignInForm go={visit} />
      <p>
        <a href="/forgot-password">Forgot your password?</a>
      </p>
      <p>
        <a href="/signup">Create a business account</a>
      </p>
      <p>
        <a href="/agent">Agents: record collections</a>
      </p>
      <p>
        <a href="/platform/login">Platform team sign in</a>
      </p>
    </main>
  );
}
