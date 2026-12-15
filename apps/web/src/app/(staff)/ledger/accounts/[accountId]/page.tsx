'use client';

import { useParams } from 'next/navigation';
import { AccountStatement } from '../../../../../ledger/statement';

export default function AccountStatementPage() {
  const { accountId } = useParams<{ accountId: string }>();
  return <AccountStatement accountId={accountId} />;
}
