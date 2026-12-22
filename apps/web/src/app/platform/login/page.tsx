'use client';

import { SignInForm } from '../../../auth/sign-in-form';
import { visit } from '../../../ui/visit';

export default function PlatformLogin() {
  return (
    <main className="card">
      <h1>Platform team sign in</h1>
      <SignInForm audience="platform" go={visit} />
      <p>
        <a href="/forgot-password">Forgot your password?</a>
      </p>
      <p>
        <a href="/login">Business sign in</a>
      </p>
    </main>
  );
}
