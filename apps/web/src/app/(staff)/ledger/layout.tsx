'use client';

import { useCan } from '../../../session/signed-in';

export default function LedgerLayout({ children }: { children: React.ReactNode }) {
  if (!useCan('merchant.ledger.read')) {
    return (
      <>
        <h1>Ledger</h1>
        <p role="status">Your role does not have access to the ledger.</p>
      </>
    );
  }
  return children;
}
