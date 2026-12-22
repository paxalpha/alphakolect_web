'use client';

import { VerifyCode } from '../../../auth/verify-code';
import { visit } from '../../../ui/visit';

export default function CodePage() {
  return (
    <main className="card">
      <h1>Second step</h1>
      <VerifyCode go={visit} />
    </main>
  );
}
