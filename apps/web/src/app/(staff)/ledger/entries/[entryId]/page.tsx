'use client';

import { useParams } from 'next/navigation';
import { JournalEntry } from '../../../../../ledger/journal-entry';

export default function JournalEntryPage() {
  const { entryId } = useParams<{ entryId: string }>();
  return <JournalEntry entryId={entryId} />;
}
