import {
  ProviderError,
  type TestRefundEvidence,
  type TestRefundProvider,
} from '../../integrations/payments/provider.js';
import type { Db } from '../../platform/db.js';
import { ngn } from '../../platform/money.js';

type Claim = {
  id: string;
  intent_id: string;
  amount_minor: string;
  lookup_lease_token: string;
};

/** This worker has a lookup capability only. A timed-out refund request never becomes another POST. */
export class TestRefundWorker {
  constructor(
    private readonly db: Db,
    private readonly provider: Pick<TestRefundProvider, 'findTestRefund'>,
  ) {}

  async runOnce(): Promise<void> {
    const [claim] = await this.db.transaction((tx) =>
      tx.query<Claim>('SELECT * FROM payments.claim_test_refund_lookup()'),
    );
    if (!claim) return;

    let evidence: TestRefundEvidence | null = null;
    let result = 'not_found';
    try {
      evidence = await this.provider.findTestRefund({
        reference: `ak-refund-${claim.id}`,
        checkoutReference: claim.intent_id,
        amount: ngn(BigInt(claim.amount_minor)),
      });
      if (evidence) result = 'observed';
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      result = error.code === 'UNKNOWN_OUTCOME' ? 'unavailable' : 'invalid';
    }
    await this.db.transaction((tx) =>
      tx.query('SELECT payments.finish_test_refund_lookup($1, $2, $3, $4, $5, $6)', [
        claim.id,
        claim.lookup_lease_token,
        result,
        evidence?.status ?? null,
        evidence?.providerId.toString() ?? null,
        evidence?.updatedAt ?? null,
      ]),
    );
  }
}
