import { createHash } from 'node:crypto';
import type {
  RefundFinalityProposal,
  RefundFinalityReview,
  TestRefundPageQuery,
} from '@alphakolect/contracts';
import { z } from 'zod';
import type { Db } from '../../platform/db.js';
import { AppError } from '../../platform/errors.js';
import type { RateLimiter } from '../identity/index.js';

type Headers = Readonly<Record<string, string | string[] | undefined>>;
export type TestRefundWebhookVerifier = { verifyNotification(body: Buffer, headers: Headers): boolean };

const event = z.object({
  event: z.enum([
    'refund.pending',
    'refund.processing',
    'refund.needs-attention',
    'refund.failed',
    'refund.processed',
  ]),
  data: z.object({
    domain: z.literal('test'),
    currency: z.literal('NGN'),
    transaction_reference: z.string().min(1).max(100),
    refund_reference: z.string().min(1).max(100).nullish(),
    reference: z.string().min(1).max(100).nullish(),
    amount: z
      .union([z.number().int().positive().max(10_000_000_000_000), z.string().regex(/^[1-9]\d{0,13}$/)])
      .transform(String)
      .refine((amount) => BigInt(amount) <= 10_000_000_000_000n),
  }),
});
const refundReferencePattern = /^ak-refund-([\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12})$/;

export class TestRefundRecovery {
  constructor(
    private readonly db: Db,
    private readonly verifier: TestRefundWebhookVerifier,
    private readonly limiter: Pick<RateLimiter, 'enforce'>,
  ) {}

  async receive(body: Buffer | undefined, parsed: unknown, headers: Headers, ip: string) {
    await this.limiter.enforce('provider_webhook', ip, 'paystack-test-refunds');
    if (!body || !this.verifier.verifyNotification(body, headers))
      throw new AppError(401, 'UNAUTHENTICATED', 'This notification is not signed by the test provider');
    const data = event.safeParse(parsed);
    if (!data.success) return; // Other provider notifications are not refund lookup hints.
    const hint = data.data.data;
    // Paystack can put the caller's reference in reference and send refund_reference as null.
    const reference =
      hint.refund_reference ?? (refundReferencePattern.test(hint.reference ?? '') ? hint.reference! : null);
    const refundId = refundReferencePattern.exec(reference ?? '')?.[1] ?? null;
    const digest = createHash('sha256').update(body).digest('hex');
    await this.db.transaction((tx) =>
      tx.query('SELECT payments.store_test_refund_notification($1, $2, $3, $4, $5, $6)', [
        digest,
        data.data.event,
        hint.transaction_reference,
        reference,
        refundId,
        hint.amount,
      ]),
    );
  }

  async requeue(sessionId: string, refundId: string, key: string, note: string, requestId: string) {
    const digest = createHash('sha256').update(key).digest('hex');
    const [row] = await this.db.transaction((tx) =>
      tx.query<{ outcome: string }>(
        'SELECT payments.requeue_test_refund_lookup($1, $2, $3, $4, $5) AS outcome',
        [sessionId, refundId, digest, note, requestId],
      ),
    );
    switch (row?.outcome) {
      case 'ok':
        return { refundId, requeued: true as const };
      case 'forbidden':
        throw new AppError(403, 'FORBIDDEN', 'The session cannot requeue refunds');
      case 'not_found':
        throw new AppError(404, 'NOT_FOUND', 'Sandbox refund not found');
      case 'invalid':
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid refund requeue');
      case 'key_reused':
        throw new AppError(409, 'IDEMPOTENCY_KEY_REUSED', 'This requeue key was used with a different note');
      case 'not_ready':
        throw new AppError(
          409,
          'INVALID_LIFECYCLE_TRANSITION',
          'The refund is not ready for operator requeue',
        );
      default:
        throw new Error('Unexpected refund requeue outcome');
    }
  }

  async finality(
    sessionId: string,
    refundId: string,
    key: string,
    request:
      | { kind: 'proposal'; body: RefundFinalityProposal }
      | { kind: 'review'; confirmationId: string; body: RefundFinalityReview },
  ) {
    const digest = createHash('sha256').update(key).digest('hex');
    const [row] = await this.db.transaction((tx) =>
      tx.query<{ outcome: string; confirmation_id: string; released: boolean }>(
        'SELECT * FROM payments.record_test_refund_finality($1, $2, $3, $4, $5, $6, $7, $8)',
        [
          sessionId,
          refundId,
          request.kind === 'review' ? request.confirmationId : null,
          request.kind === 'proposal' ? request.body.providerRefundId : null,
          request.kind === 'proposal' ? request.body.caseReference : null,
          request.body.evidenceDigest,
          digest,
          request.body.note,
        ],
      ),
    );
    switch (row?.outcome) {
      case 'ok':
        return { confirmationId: row.confirmation_id, released: row.released };
      case 'forbidden':
        throw new AppError(403, 'FORBIDDEN', 'A different authorized operator must verify finality');
      case 'not_found':
        throw new AppError(404, 'NOT_FOUND', 'Sandbox refund or finality proposal not found');
      case 'invalid':
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid refund finality evidence');
      case 'key_reused':
        throw new AppError(
          409,
          'IDEMPOTENCY_KEY_REUSED',
          'This finality action does not match the existing receipt',
        );
      case 'conflict':
        throw new AppError(
          409,
          'CONFLICT',
          'The refund or submitted evidence is no longer eligible for release',
        );
      default:
        throw new Error('Unexpected sandbox refund finality outcome');
    }
  }

  async investigate(
    sessionId: string,
    refundId: string | null,
    page: TestRefundPageQuery,
    requestId: string,
  ) {
    const [row] = await this.db.transaction((tx) =>
      tx.query<{ outcome: string; payload: unknown }>(
        'SELECT * FROM payments.platform_read_test_refunds($1, $2, $3, $4, $5)',
        [sessionId, refundId, page.before ?? null, page.limit, requestId],
      ),
    );
    switch (row?.outcome) {
      case 'ok':
        return row.payload;
      case 'forbidden':
        throw new AppError(403, 'FORBIDDEN', 'The session cannot inspect refunds');
      case 'not_found':
        throw new AppError(404, 'NOT_FOUND', 'Sandbox refund not found');
      default:
        throw new Error('Unexpected sandbox refund investigation outcome');
    }
  }
}
