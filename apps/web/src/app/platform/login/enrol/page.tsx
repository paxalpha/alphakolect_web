'use client';

import { EnrolFactor } from '../../../../auth/enrol-factor';
import { visit } from '../../../../ui/visit';

export default function Page() {
  return (
    <main className="card">
      <h1>Set up your second factor</h1>
      <EnrolFactor go={visit} signIn="/platform/login" />
    </main>
  );
}
