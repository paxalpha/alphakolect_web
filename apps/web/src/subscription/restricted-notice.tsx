'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { formatMoney } from '../money';
import { useCan } from '../session/signed-in';

// Shown on every screen of a restricted business (BR-10.4). The API refuses what is withheld; this says why, what is
// owed and what can still be done. Reporting a payment restores nothing until AlphaKolect's team confirms it.

export function RestrictedNotice() {
  const mayRead = useCan('merchant.subscription.read');
  const query = useQuery({
    queryKey: ['subscription'],
    queryFn: () => unwrap(api().GET('/v1/merchant/subscription')),
    enabled: mayRead,
  });
  const owed = query.data?.subscription?.owed;
  return (
    <section className="state state-error" aria-label="Payment overdue">
      <p>
        <strong>Your subscription payment is overdue.</strong> You can see your records and report a payment.
        Nothing else can be changed, and your agents cannot work, until AlphaKolect’s team has confirmed
        everything owed.
      </p>
      {mayRead ? (
        <p>
          {owed ? <>You owe {formatMoney(owed)}. </> : null}
          <a href="/subscription">Go to your subscription</a>
        </p>
      ) : (
        <p>Ask the business owner about the payment.</p>
      )}
      <p>
        <a href="/contact">Contact us</a>
      </p>
    </section>
  );
}
