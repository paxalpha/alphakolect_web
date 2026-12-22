'use client';

import { SignUpForm } from '../../auth/sign-up-form';

export default function Page() {
  return (
    <main className="card">
      <h1>Create a business account</h1>
      <SignUpForm />
    </main>
  );
}
