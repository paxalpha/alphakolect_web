'use client';

import { useCan } from '../../../session/signed-in';

export default function LedgerLayout({ children }: { children: React.ReactNode }) {
  if (!useCan('merchant.ledger.read')) {
    return (
      <>
        <h1>Ledger</h1>
        <p role="status">
          Ask a business owner for ledger read permission. The web app requires it to display the ledger and
          use account management, posting, or reversal tools.
        </p>
      </>
    );
  }
  return children;
}
