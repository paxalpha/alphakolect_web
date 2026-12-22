'use client';

import { BusinessChoice } from '../../../auth/business-choice';
import { visit } from '../../../ui/visit';

export default function SelectBusinessPage() {
  return (
    <main className="card">
      <h1>Choose a business</h1>
      <BusinessChoice go={visit} />
    </main>
  );
}
