import type { Logger } from 'pino';
import type { PaymentProvider, SettlementEvidence } from '../../integrations/payments/provider.js';
import type { Db } from '../../platform/db.js';

type Candidate = {
  id: string;
  reference: string;
  event_id: string | null;
  net_minor: string;
  gross_minor: string | null;
  fee_minor: string | null;
  overdue: boolean;
};

const scanDays = 8;
const maxCandidates = 500;

export async function reconcilePaystackSettlements(
  db: Db,
  readEvidence: NonNullable<PaymentProvider['getSettlementEvidence']>,
  balanceOf: () => Promise<bigint | null>,
  logger: Pick<Logger, 'error' | 'warn' | 'info'>,
): Promise<void> {
  // One database snapshot per read, with no transaction held across the Paystack requests.
  const snapshot = () =>
    db.transaction(async (tx) => {
      await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      return {
        wallets: await tx.query<{ wallet_id: string; books_minor: string }>(
          "SELECT wallet_id, books_minor FROM payments.reconcile_wallets() WHERE provider = 'paystack' ORDER BY wallet_id",
        ),
        open: await tx.query<Candidate>('SELECT * FROM payments.paystack_open_settlements()'),
      };
    });
  const before = await snapshot();
  if (before.wallets.length === 0) return;
  if (before.open.length > maxCandidates) {
    logger.error(
      { limit: maxCandidates },
      'Outstanding Paystack settlements exceed the reconciliation limit',
    );
    return;
  }
  const available = await balanceOf();
  if (available === null) return;
  let evidence: Map<string, SettlementEvidence[]>;
  try {
    const since = new Date(Date.now() - scanDays * 24 * 60 * 60 * 1_000);
    evidence =
      before.open.length > 0
        ? await readEvidence(since, new Set(before.open.map((row) => row.reference)))
        : new Map();
  } catch {
    logger.warn('Paystack settlement evidence was unavailable or incomplete');
    return;
  }
  const availableAfter = before.open.length > 0 ? await balanceOf() : available;
  if (availableAfter !== available || JSON.stringify(await snapshot()) !== JSON.stringify(before)) {
    logger.info('Paystack balances or books moved during reconciliation; retrying on the next pass');
    return;
  }

  const settled: { candidate: Candidate; batchId: string }[] = [];
  const findings: { candidate: Candidate; reason: string }[] = [];
  let pending = 0n;
  for (const candidate of before.open) {
    const matches = evidence.get(candidate.reference) ?? [];
    const match = matches[0];
    if (!match) {
      if (candidate.overdue) findings.push({ candidate, reason: 'settlement_overdue' });
    } else if (
      matches.length !== 1 ||
      match.grossMinor.toString() !== candidate.gross_minor ||
      match.feeMinor.toString() !== candidate.fee_minor ||
      match.netMinor.toString() !== candidate.net_minor
    ) {
      findings.push({ candidate, reason: 'settlement_mismatch' });
    } else if (match.state === 'success') {
      settled.push({ candidate, batchId: match.batchId });
    } else if (match.state === 'failed') {
      findings.push({ candidate, reason: 'settlement_failed' });
    } else if (candidate.overdue) {
      findings.push({ candidate, reason: 'settlement_overdue' });
    } else {
      pending += match.netMinor;
    }
  }
  const books = before.wallets.reduce((sum, wallet) => sum + BigInt(wallet.books_minor), 0n);
  const comparable = available + pending;
  // Each write is its own planned operation. A partial pass can safely retry both evidence and findings.
  for (const { candidate, batchId } of settled) {
    await db.transaction((tx) =>
      tx.query('SELECT payments.record_paystack_settlement($1, $2, $3, $4, $5)', [
        candidate.id,
        batchId,
        candidate.gross_minor,
        candidate.fee_minor,
        candidate.net_minor,
      ]),
    );
  }
  for (const { candidate, reason } of findings) {
    if (!candidate.event_id) {
      logger.warn({ transactionId: candidate.id, reason }, 'Paystack settlement needs review');
      continue;
    }
    const [row] = await db.transaction((tx) =>
      tx.query<{ outcome: string }>(
        "SELECT payments.record_finding('event', NULL, 0, $1, $2, $3) AS outcome",
        [candidate.net_minor, candidate.event_id, reason],
      ),
    );
    if (row?.outcome === 'recorded')
      logger.error({ transactionId: candidate.id, reason }, 'Paystack settlement needs review');
  }
  if (comparable !== books) {
    const [row] = await db.transaction((tx) =>
      tx.query<{ outcome: string }>("SELECT payments.record_finding('pooled', NULL, $1, $2) AS outcome", [
        comparable.toString(),
        books.toString(),
      ]),
    );
    if (row?.outcome === 'recorded')
      logger.error(
        { scope: 'pooled' },
        'Paystack reconciliation found a difference after pending settlements',
      );
  }
  if (pending > 0n) logger.info({ pendingMinor: pending.toString() }, 'Paystack settlement pending');
}
