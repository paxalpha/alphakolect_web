'use client';

import { LoanApplications } from '../../../loans/applications';
import { LoanProducts } from '../../../loans/products';
import { useCan } from '../../../session/signed-in';

export default function LoansPage() {
  if (!useCan('merchant.loans.read')) return <p role="alert">Your account is not allowed to view loans.</p>;
  return (
    <>
      <h1>Loans</h1>
      <p>
        Applications and previews of their repayment schedules. Open an approved application to hand its money
        over. Repayments cannot be recorded yet.
      </p>
      <section aria-label="Loan applications">
        <h2>Applications</h2>
        <LoanApplications />
      </section>
      <section aria-label="Loan products">
        <h2>Products</h2>
        <LoanProducts />
      </section>
    </>
  );
}
