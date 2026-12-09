'use client';

import { ChoosePassword } from '../../auth/choose-password';

export default function Page() {
  return (
    <main className="card">
      <h1>Choose a new password</h1>
      <ChoosePassword kind="reset" />
    </main>
  );
}
