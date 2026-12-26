'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { auditTimestamp } from '../audit/window';
import { formatMoney } from '../money';
import { Failure, Loading } from '../ui/states';
import { invoiceNumber } from './invoice-number';
import { paymentMethods } from './payment-form';
import { WhereToPay } from './where-to-pay';

// One invoice to read or print, with its receipt once a payment is confirmed (P10).

const statuses = { issued: 'To be paid', paid: 'Paid', void: 'Cancelled' };

export function InvoiceDocument({ invoiceId }: { invoiceId: string }) {
  const query = useQuery({
    queryKey: ['subscription-invoice', invoiceId],
    queryFn: () =>
      unwrap(
        api().GET('/v1/merchant/subscription/invoices/{invoiceId}', { params: { path: { invoiceId } } }),
      ),
  });
  if (query.isPending) return <Loading what="the invoice" />;
  if (query.isError) return <Failure error={query.error} retry={() => void query.refetch()} />;
  const invoice = query.data;
  return (
    <article>
      <h1>Invoice {invoiceNumber(invoice.number)}</h1>
      <p>AlphaKolect subscription</p>
      <dl>
        <dt>Billed to</dt>
        <dd>{invoice.businessName}</dd>
        <dt>Billing date</dt>
        <dd>{invoice.billingOn}</dd>
        <dt>Covers until</dt>
        <dd>{invoice.periodEnd}</dd>
        <dt>Active agents</dt>
        <dd>{invoice.agentsCounted}</dd>
        <dt>Amount</dt>
        <dd>{formatMoney(invoice.amount)}</dd>
        <dt>Status</dt>
        <dd>{statuses[invoice.status]}</dd>
        {invoice.lastPayOn ? (
          <>
            <dt>Last day to pay</dt>
            <dd>{invoice.lastPayOn}</dd>
          </>
        ) : null}
      </dl>
      {invoice.receipt ? (
        <section aria-label="Receipt">
          <h2>Receipt</h2>
          <dl>
            <dt>Paid on</dt>
            <dd>{auditTimestamp.format(new Date(invoice.receipt.paidAt))}</dd>
            <dt>Paid by</dt>
            <dd>{paymentMethods[invoice.receipt.method]}</dd>
            <dt>Reference</dt>
            <dd>{invoice.receipt.reference}</dd>
          </dl>
        </section>
      ) : null}
      {invoice.status === 'issued' ? <WhereToPay /> : null}
      <button type="button" onClick={() => window.print()}>
        Print
      </button>
      <p>
        <a href="/subscription">Back to your subscription</a>
      </p>
    </article>
  );
}
