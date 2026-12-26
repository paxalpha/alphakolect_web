import type {
  CancelInvoiceRequest,
  CreatePriceRequest,
  CustomPriceRequest,
  PageQuery,
  PaymentClaimRequest,
  RejectPaymentRequest,
  StartSubscriptionRequest,
  ProposePaymentAccountRequest,
  AutomaticIssuing,
} from '@alphakolect/contracts';
import type { Request, RequestHandler } from 'express';
import type { RequestContext } from '../../platform/request-context.js';
import { tenantContextOf } from '../../platform/tenant.js';
import type { BillingService } from './service.js';

// /v1/merchant/subscription… and /v1/platform/billing… (contracts: packages/contracts/src/endpoints/billing.ts). A session
// is already authenticated and its permission checked by the policy middleware; bodies and queries are already validated.
// The database decides again (B1).

const contextOf = (req: Request): RequestContext => ({
  ip: req.ip ?? 'unknown',
  userAgent: req.get('user-agent') ?? null,
  requestId: String(req.id),
});

export function billingHandlers({ billing: service }: { billing: BillingService }) {
  const tenant = (req: Request) => tenantContextOf(req.auth);
  const page = (req: Request) => req.query as unknown as PageQuery;

  const getMerchantSubscription: RequestHandler = async (req, res) => {
    res.json(await service.subscription(tenant(req)));
  };

  const listMerchantInvoices: RequestHandler = async (req, res) => {
    res.json(await service.invoices(tenant(req), page(req)));
  };

  const listBillingPlans: RequestHandler = async (req, res) => {
    res.json(await service.plans(req.auth!));
  };

  const createBillingPrice: RequestHandler = async (req, res) => {
    res
      .status(201)
      .json(await service.createPrice(req.auth!, req.body as CreatePriceRequest, contextOf(req)));
  };

  const startBillingSubscription: RequestHandler = async (req, res) => {
    const { merchantId } = req.body as StartSubscriptionRequest;
    res.status(201).json(await service.startSubscription(req.auth!, merchantId, contextOf(req)));
  };

  const setBillingCustomPrice: RequestHandler = async (req, res) => {
    const { priceMinor } = req.body as CustomPriceRequest;
    await service.setCustomPrice(req.auth!, String(req.params.merchantId), priceMinor, contextOf(req));
    res.status(204).end();
  };

  const issueBillingInvoices: RequestHandler = async (req, res) => {
    res.json(await service.issueInvoices(req.auth!, contextOf(req)));
  };

  const listBillingSubscriptions: RequestHandler = async (req, res) => {
    res.json(await service.platformSubscriptions(req.auth!, page(req), contextOf(req)));
  };

  const listBillingInvoices: RequestHandler = async (req, res) => {
    res.json(await service.platformInvoices(req.auth!, page(req), contextOf(req)));
  };

  const listUnbilledDates: RequestHandler = async (req, res) => {
    res.json(await service.platformUnbilled(req.auth!, page(req), contextOf(req)));
  };

  const idempotencyKey = (req: Request) => req.get('idempotency-key')!;

  const submitSubscriptionPayment: RequestHandler = async (req, res) => {
    const body = req.body as PaymentClaimRequest;
    res.status(201).json(await service.submitPayment(req.auth!, body, idempotencyKey(req), contextOf(req)));
  };

  const listMerchantPayments: RequestHandler = async (req, res) => {
    res.json(await service.payments(tenant(req), page(req)));
  };

  const recordBillingPayment: RequestHandler = async (req, res) => {
    const body = req.body as PaymentClaimRequest;
    res.status(201).json(await service.recordPayment(req.auth!, body, idempotencyKey(req), contextOf(req)));
  };

  const listBillingPayments: RequestHandler = async (req, res) => {
    res.json(await service.platformPayments(req.auth!, page(req), contextOf(req)));
  };

  const confirmBillingPayment: RequestHandler = async (req, res) => {
    await service.decidePayment(req.auth!, String(req.params.paymentId), 'confirmed', null, contextOf(req));
    res.status(204).end();
  };

  const rejectBillingPayment: RequestHandler = async (req, res) => {
    const { reason } = req.body as RejectPaymentRequest;
    await service.decidePayment(req.auth!, String(req.params.paymentId), 'rejected', reason, contextOf(req));
    res.status(204).end();
  };

  const requestInvoiceCancellation: RequestHandler = async (req, res) => {
    const { reason } = req.body as CancelInvoiceRequest;
    const invoiceId = String(req.params.invoiceId);
    res.status(201).json(await service.requestCancellation(req.auth!, invoiceId, reason, contextOf(req)));
  };

  const listInvoiceCancellations: RequestHandler = async (req, res) => {
    res.json(await service.platformCancellations(req.auth!, page(req), contextOf(req)));
  };

  const decided =
    (decision: 'confirmed' | 'declined'): RequestHandler =>
    async (req, res) => {
      const id = String(req.params.cancellationId);
      await service.decideCancellation(req.auth!, id, decision, contextOf(req));
      res.status(204).end();
    };
  const confirmInvoiceCancellation = decided('confirmed');
  const declineInvoiceCancellation = decided('declined');

  const listBillingNoticeProblems: RequestHandler = async (req, res) => {
    res.json(await service.platformNoticeProblems(req.auth!, page(req), contextOf(req)));
  };

  const resendBillingNotice: RequestHandler = async (req, res) => {
    await service.resendNotice(req.auth!, String(req.params.invoiceId), contextOf(req));
    res.status(204).end();
  };

  const getSubscriptionPaymentAccount: RequestHandler = async (req, res) => {
    res.json(await service.paymentAccount(tenant(req)));
  };

  const getBillingPaymentAccount: RequestHandler = async (req, res) => {
    res.json(await service.platformPaymentAccount(req.auth!));
  };

  const proposeBillingPaymentAccount: RequestHandler = async (req, res) => {
    const body = req.body as ProposePaymentAccountRequest;
    res.status(201).json(await service.proposePaymentAccount(req.auth!, body, contextOf(req)));
  };

  const confirmBillingPaymentAccount: RequestHandler = async (req, res) => {
    await service.confirmPaymentAccount(req.auth!, String(req.params.changeId), contextOf(req));
    res.status(204).end();
  };

  const hideBillingPaymentAccount: RequestHandler = async (req, res) => {
    await service.hidePaymentAccount(req.auth!, contextOf(req));
    res.status(204).end();
  };

  const getAutomaticIssuing: RequestHandler = async (req, res) => {
    res.json(await service.automaticIssuing(req.auth!));
  };

  const setAutomaticIssuing: RequestHandler = async (req, res) => {
    const { enabled } = req.body as AutomaticIssuing;
    await service.setAutomaticIssuing(req.auth!, enabled, contextOf(req));
    res.status(204).end();
  };

  const getPriceOutlook: RequestHandler = async (req, res) => {
    res.json(await service.priceOutlook(tenant(req)));
  };

  const getMerchantInvoice: RequestHandler = async (req, res) => {
    res.json(await service.invoiceDocument(tenant(req), String(req.params.invoiceId)));
  };

  return {
    getMerchantInvoice,
    getPriceOutlook,
    getAutomaticIssuing,
    setAutomaticIssuing,
    getSubscriptionPaymentAccount,
    getBillingPaymentAccount,
    proposeBillingPaymentAccount,
    confirmBillingPaymentAccount,
    hideBillingPaymentAccount,
    listBillingNoticeProblems,
    resendBillingNotice,
    requestInvoiceCancellation,
    listInvoiceCancellations,
    confirmInvoiceCancellation,
    declineInvoiceCancellation,
    submitSubscriptionPayment,
    listMerchantPayments,
    recordBillingPayment,
    listBillingPayments,
    confirmBillingPayment,
    rejectBillingPayment,
    getMerchantSubscription,
    listMerchantInvoices,
    listBillingPlans,
    createBillingPrice,
    startBillingSubscription,
    setBillingCustomPrice,
    issueBillingInvoices,
    listBillingSubscriptions,
    listBillingInvoices,
    listUnbilledDates,
  };
}
