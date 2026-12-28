'use client';

import { InvestmentApplications } from '../../../investments/applications';
import { InvestmentProducts } from '../../../investments/products';
import { useCan } from '../../../session/signed-in';

export default function InvestmentsPage() {
  if (!useCan('merchant.investments.read'))
    return (
      <>
        <h1>Investments</h1>
        <p role="alert">Your account is not allowed to view investments.</p>
      </>
    );
  return (
    <>
      <h1>Investments</h1>
      <p>
        Applications and previews of their returns. Taking in or paying out money is not part of this release.
      </p>
      <section aria-label="Investment applications">
        <h2>Applications</h2>
        <InvestmentApplications />
      </section>
      <section aria-label="Investment products">
        <h2>Products</h2>
        <InvestmentProducts />
      </section>
    </>
  );
}
