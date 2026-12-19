import type {
  ClassifyReceiptRequest,
  FindingListQuery,
  PageQuery,
  ResolveFindingRequest,
  ResolveUnmatchedRequest,
  RefundFinalityProposal,
  RefundFinalityReview,
  TestCheckoutRequest,
  TestRefundPageQuery,
  TestRefundRequest,
  WalletReceiptQuery,
} from '@alphakolect/contracts';
import { PAYMENTS_UNAVAILABLE } from '@alphakolect/contracts';
import type { Request, RequestHandler } from 'express';
import { AppError } from '../../platform/errors.js';
import type { RequestContext } from '../../platform/request-context.js';
import { tenantContextOf } from '../../platform/tenant.js';
import type { PaymentsService } from './service.js';
import type { TestCheckoutService } from './test-checkout.js';
import type { TestRefundService } from './test-refunds.js';
import type { TestRefundRecovery } from './test-refund-recovery.js';

// /v1/merchant/wallet…, /v1/platform/payments…, /v1/platform/wallet and /v1/webhooks/paystack (contracts:
// packages/contracts/src/endpoints/payments.ts). A session is already authenticated and its permission checked by the
// policy middleware; bodies and queries are already validated. The database decides again (B1).

const contextOf = (req: Request): RequestContext => ({
  ip: req.ip ?? 'unknown',
  userAgent: req.get('user-agent') ?? null,
  requestId: String(req.id),
});

const unavailable: RequestHandler = () => {
  throw new AppError(503, PAYMENTS_UNAVAILABLE, 'Payments are not available on this installation');
};

export function testRefundRecoveryHandlers(service?: TestRefundRecovery) {
  const receiveTestRefundWebhook: RequestHandler = service
    ? async (req, res) => {
        const { rawBody } = req as Request & { rawBody?: Buffer };
        await service.receive(rawBody, req.body, req.headers, req.ip ?? 'unknown');
        res.json({ received: true });
      }
    : unavailable;
  const requeueTestRefund: RequestHandler = service
    ? async (req, res) => {
        res.set('Cache-Control', 'no-store');
        res.json(
          await service.requeue(
            req.auth!.sessionId,
            String(req.params.refundId),
            req.get('Idempotency-Key')!,
            (req.body as ResolveFindingRequest).note,
            String(req.id),
          ),
        );
      }
    : unavailable;
  const investigate = (detail: boolean): RequestHandler =>
    service
      ? async (req, res) => {
          res.set('Cache-Control', 'no-store');
          res.json(
            await service.investigate(
              req.auth!.sessionId,
              detail ? String(req.params.refundId) : null,
              req.query as unknown as TestRefundPageQuery,
              String(req.id),
            ),
          );
        }
      : unavailable;
  const finality = (review: boolean): RequestHandler =>
    service
      ? async (req, res) => {
          res.set('Cache-Control', 'no-store');
          res.json(
            await service.finality(
              req.auth!.sessionId,
              String(req.params.refundId),
              req.get('Idempotency-Key')!,
              review
                ? {
                    kind: 'review',
                    confirmationId: String(req.params.confirmationId),
                    body: req.body as RefundFinalityReview,
                  }
                : { kind: 'proposal', body: req.body as RefundFinalityProposal },
            ),
          );
        }
      : unavailable;
  return {
    receiveTestRefundWebhook,
    requeueTestRefund,
    listPlatformTestRefunds: investigate(false),
    getPlatformTestRefund: investigate(true),
    proposeTestRefundFinality: finality(false),
    verifyTestRefundFinality: finality(true),
  };
}

export function testCheckoutHandler(service?: TestCheckoutService): RequestHandler {
  if (!service) return unavailable;
  return async (req, res) => {
    const { amountMinor } = req.body as TestCheckoutRequest;
    res.set('Cache-Control', 'no-store');
    res.json(await service.run(tenantContextOf(req.auth), req.get('Idempotency-Key')!, amountMinor));
  };
}

export function testRefundHandlers(service?: TestRefundService) {
  const requestTestRefund: RequestHandler = service
    ? async (req, res) => {
        const body = req.body as TestRefundRequest;
        res.set('Cache-Control', 'no-store');
        res.json(
          await service.run(tenantContextOf(req.auth), {
            ...body,
            checkoutId: String(req.params.checkoutId),
            idempotencyKey: req.get('Idempotency-Key')!,
          }),
        );
      }
    : unavailable;
  const listTestRefunds: RequestHandler = service
    ? async (req, res) => {
        const { before, limit } = req.query as unknown as TestRefundPageQuery;
        res.set('Cache-Control', 'no-store');
        res.json(await service.list(tenantContextOf(req.auth), String(req.params.checkoutId), before, limit));
      }
    : unavailable;
  const getTestRefund: RequestHandler = service
    ? async (req, res) => {
        res.set('Cache-Control', 'no-store');
        res.json(await service.get(tenantContextOf(req.auth), String(req.params.refundId)));
      }
    : unavailable;
  return { requestTestRefund, listTestRefunds, getTestRefund };
}

/**
 * Payments switched off (PAYMENT_PROVIDER=disabled): every payment route and the webhook answer the same refusal. Nothing
 * is read, stored, credited or sent, and a provider that retries a notification is told to come back later. Authentication,
 * permission and validation have already run, so a caller who may not call a route still learns nothing more.
 */
export function unavailablePaymentHandlers(): ReturnType<typeof paymentHandlers> {
  return {
    getMerchantWallet: unavailable,
    listWalletReceipts: unavailable,
    classifyWalletReceipt: unavailable,
    listPlatformWallets: unavailable,
    listPlatformUnmatched: unavailable,
    listPlatformFindings: unavailable,
    resolveUnmatchedTransaction: unavailable,
    resolveReconciliationFinding: unavailable,
    createPlatformWallet: unavailable,
    receivePaystackEvent: unavailable,
  };
}

export function paymentHandlers({ payments: service }: { payments: PaymentsService }) {
  const tenant = (req: Request) => tenantContextOf(req.auth);

  const getMerchantWallet: RequestHandler = async (req, res) => {
    res.json(await service.wallet(tenant(req)));
  };

  const listWalletReceipts: RequestHandler = async (req, res) => {
    res.json(await service.receipts(tenant(req), req.query as unknown as WalletReceiptQuery));
  };

  const classifyWalletReceipt: RequestHandler = async (req, res) => {
    res.json(
      await service.classify(
        tenant(req),
        String(req.params.receiptId),
        req.body as ClassifyReceiptRequest,
        contextOf(req),
      ),
    );
  };

  const listPlatformWallets: RequestHandler = async (req, res) => {
    res.json(await service.platformWallets(req.auth!, req.query as unknown as PageQuery, contextOf(req)));
  };

  const listPlatformUnmatched: RequestHandler = async (req, res) => {
    res.json(await service.platformUnmatched(req.auth!, req.query as unknown as PageQuery, contextOf(req)));
  };

  const listPlatformFindings: RequestHandler = async (req, res) => {
    res.json(
      await service.platformFindings(req.auth!, req.query as unknown as FindingListQuery, contextOf(req)),
    );
  };

  const resolveUnmatchedTransaction: RequestHandler = async (req, res) => {
    res.json(
      await service.resolveUnmatched(
        req.auth!,
        String(req.params.transactionId),
        req.body as ResolveUnmatchedRequest,
        contextOf(req),
      ),
    );
  };

  const resolveReconciliationFinding: RequestHandler = async (req, res) => {
    const { note } = req.body as ResolveFindingRequest;
    res.json(await service.resolveFinding(req.auth!, String(req.params.findingId), note, contextOf(req)));
  };

  const createPlatformWallet: RequestHandler = async (req, res) => {
    res.status(201).json(await service.requestPlatformWallet(req.auth!, contextOf(req)));
  };

  const receivePaystackEvent: RequestHandler = async (req, res) => {
    const { rawBody } = req as Request & { rawBody?: Buffer };
    await service.receiveEvent(
      req.body,
      rawBody?.toString('utf8') ?? JSON.stringify(req.body),
      req.headers,
      contextOf(req),
    );
    res.json({ received: true });
  };

  return {
    getMerchantWallet,
    listWalletReceipts,
    classifyWalletReceipt,
    listPlatformWallets,
    listPlatformUnmatched,
    listPlatformFindings,
    resolveUnmatchedTransaction,
    resolveReconciliationFinding,
    createPlatformWallet,
    receivePaystackEvent,
  };
}
