import { SupportTicket } from '../../../../support/merchant-support';

export default async function Page({ params }: { params: Promise<{ ticketId: string }> }) {
  const { ticketId } = await params;
  return <SupportTicket ticketId={ticketId} />;
}
