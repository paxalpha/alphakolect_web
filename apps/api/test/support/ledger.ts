import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { lagosDay } from './date.js';

// The ledger's resources for tests that call every endpoint of the registry (the authorization matrix, the policy
// test, the isolation matrix; P6): a business's cash and capital accounts and one entry, made as the table owner (the
// posting core, which no application role may execute), sample bodies for the ledger's commands, and the
// Idempotency-Key each posting command requires (TA-6).

export type LedgerResources = {
  accountId: string;
  capitalId: string;
  entryId: string;
  confirmationId: string;
};

export async function ledgerResources(owner: pg.Client, merchantId: string): Promise<LedgerResources> {
  const account = async (code: string) =>
    (
      await owner.query(
        `SELECT a.id FROM ledger.accounts a JOIN ledger.ledgers l ON l.id = a.ledger_id
          WHERE l.merchant_id = $1 AND a.code = $2 AND a.subject_id IS NULL`,
        [merchantId, code],
      )
    ).rows[0].id as string;
  const accountId = await account('1000');
  const capitalId = await account('3000');
  const entryId = await fixtureEntry(owner, merchantId, { accountId, capitalId });
  // A request to reopen a month, already set aside: confirming or withdrawing it finds it decided, so an allowed
  // caller passes both layers and nothing moves.
  const request = await owner.query(
    `INSERT INTO tenancy.confirmation_requests
       (merchant_id, kind, subject_type, subject_id, reason, facts, requested_by_membership_id, expires_at, status,
        decided_at)
     SELECT mm.merchant_id, 'ledger.period_reopen', 'ledger_month', '2019-12', 'Fixture',
            '{"closedThrough": "2019-12-31"}'::jsonb, mm.id, now() + interval '1 day', 'stale', now()
       FROM tenancy.merchant_memberships mm WHERE mm.merchant_id = $1 AND mm.kind = 'owner'
     RETURNING id`,
    [merchantId],
  );
  return { accountId, capitalId, entryId, confirmationId: request.rows[0].id as string };
}

/** One entry of N1,000 cash put in, dated `date` (today, unless given). */
export async function fixtureEntry(
  owner: pg.Client,
  merchantId: string,
  { accountId, capitalId }: Pick<LedgerResources, 'accountId' | 'capitalId'>,
  date: string | null = null,
): Promise<string> {
  const { rows } = await owner.query(
    `SELECT p.outcome, p.entry_id
       FROM ledger.ledgers l,
            ledger.post_entry(l.id, $2, 'test', coalesce($4::date, CURRENT_DATE), 'Fixture', NULL, NULL, $3::jsonb,
                              NULL, NULL) p
      WHERE l.merchant_id = $1`,
    [
      merchantId,
      `fixture-${randomBytes(8).toString('hex')}`,
      JSON.stringify([
        { accountId, side: 'debit', amountMinor: '100000' },
        { accountId: capitalId, side: 'credit', amountMinor: '100000' },
      ]),
      date,
    ],
  );
  if (rows[0]?.outcome !== 'ok') throw new Error(`ledger fixture: ${String(rows[0]?.outcome)}`);
  return rows[0].entry_id as string;
}

/** Valid request bodies of the ledger's commands, addressed to the caller's own accounts. */
export const ledgerBodies = {
  createLedgerAccount: () => ({
    code: `9${String(randomBytes(3).readUIntBE(0, 3) % 100000).padStart(5, '0')}`,
    name: `Account ${randomBytes(3).toString('hex')}`,
    type: 'expense',
  }),
  postJournalEntry: (l: LedgerResources) => ({
    effectiveDate: lagosDay(),
    narrative: 'Matrix entry',
    lines: [
      { accountId: l.accountId, side: 'debit', amountMinor: '1' },
      { accountId: l.capitalId, side: 'credit', amountMinor: '1' },
    ],
  }),
  reverseJournalEntry: () => ({}),
  // A month long before the fixtures' books: refused as out of order once both layers have let the caller through.
  // The isolation test gives its businesses an entry in it, so that its owner closes it.
  closeLedgerPeriod: () => ({ month: '2020-01' }),
  requestPeriodReopen: () => ({ month: '2020-01', reason: 'Matrix' }),
  updateLedgerAccount: () => ({ name: `Account ${randomBytes(3).toString('hex')}` }),
};

/** The commands that take an Idempotency-Key: the ledger's postings (P6) and the savings' money moves (P8). */
const KEYED = new Set([
  'postJournalEntry',
  'reverseJournalEntry',
  'requestPeriodReopen',
  'confirmPeriodReopen',
  'createWithdrawal',
  'createTargetTransfer',
  'createOpeningBalance',
  'submitLoanApplication',
  'submitInvestmentApplication',
  'recordCollection',
  'submitSubscriptionPayment',
  'recordBillingPayment',
  'openLoan',
  'cancelLoan',
  'disburseLoan',
  'requestLoanDisbursementReversal',
  'confirmLoanReversal',
  'recordLoanRepayment',
  'requestLoanRepaymentReversal',
  'confirmLoanRepaymentReversal',
  'recordLoanDefault',
  'correctLoanDefault',
  'requestLoanWriteOff',
  'confirmLoanWriteOff',
  'requestLoanWriteOffReversal',
  'confirmLoanWriteOffReversal',
]);

/** The headers an endpoint requires before any check can answer it: a fresh Idempotency-Key on a posting command. */
export function requiredHeaders(id: string): Record<string, string> {
  return KEYED.has(id) ||
    [
      'openSupportTicket',
      'replySupportTicket',
      'replyPlatformSupportTicket',
      'publishAnnouncement',
      'createFaq',
    ].includes(id)
    ? { 'Idempotency-Key': `matrix-${randomBytes(8).toString('hex')}` }
    : {};
}

/** The business's ledger rows, for the snapshots that prove a refused call changed nothing. */
export const LEDGER_SNAPSHOT_SQL = `
  'accounts', (SELECT json_agg(a ORDER BY a.id) FROM ledger.accounts a WHERE a.merchant_id = $1),
  'entries', (SELECT count(*) FROM ledger.journal_entries e WHERE e.merchant_id = $1),
  'closedThrough', (SELECT l.closed_through FROM ledger.ledgers l WHERE l.merchant_id = $1),
  'confirmations', (SELECT json_agg(c.status ORDER BY c.id) FROM tenancy.confirmation_requests c WHERE c.merchant_id = $1)`;
