import { PlatformTicket } from '../../../../../support/platform-support';

export default async function Page({ params }: { params: Promise<{ ticketId: string }> }) {
  const { ticketId } = await params;
  return <PlatformTicket ticketId={ticketId} />;
}
