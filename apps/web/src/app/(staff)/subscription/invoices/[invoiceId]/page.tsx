import { InvoiceDocument } from '../../../../../subscription/invoice-document';

export default async function InvoicePage({ params }: { params: Promise<{ invoiceId: string }> }) {
  const { invoiceId } = await params;
  return <InvoiceDocument key={invoiceId} invoiceId={invoiceId} />;
}
