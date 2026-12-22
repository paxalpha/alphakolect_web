import { AccountStatement } from '../../../../../ledger/statement';

function isLedgerDate(value: string | string[] | undefined): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export default async function AccountStatementPage({
  params,
  searchParams,
}: {
  params: Promise<{ accountId: string }>;
  searchParams: Promise<{ from?: string | string[]; to?: string | string[] }>;
}) {
  const [{ accountId }, { from, to }] = await Promise.all([params, searchParams]);
  const period = isLedgerDate(from) && isLedgerDate(to) && from <= to ? { from, to } : undefined;
  return <AccountStatement key={accountId} accountId={accountId} initialPeriod={period} />;
}
