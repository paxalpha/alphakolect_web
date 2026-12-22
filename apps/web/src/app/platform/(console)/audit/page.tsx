import { PlatformAudit } from '../../../../platform/platform-audit';

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ merchantId?: string | string[] }>;
}) {
  const { merchantId } = await searchParams;
  return <PlatformAudit merchantId={typeof merchantId === 'string' ? merchantId : undefined} />;
}
