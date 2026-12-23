import type {
  CreateInvestmentProductRequest,
  InvestmentApplicationListQuery,
  InvestmentDecisionRequest,
  InvestmentProductQuery,
  InvestmentWithdrawalRequest,
  SubmitInvestmentApplicationRequest,
  UpdateInvestmentProductRequest,
} from '@alphakolect/contracts';
import type { Request, RequestHandler } from 'express';
import type { RequestContext } from '../../platform/request-context.js';
import { tenantContextOf } from '../../platform/tenant.js';
import type { InvestmentsService } from './service.js';

// /v1/merchant/investment-products and /v1/merchant/investment-applications (contracts: endpoints/investments.ts). The session, the
// permission and the branch are checked by the middleware; parameters, queries and bodies are validated.

const contextOf = (req: Request): RequestContext => ({
  ip: req.ip ?? 'unknown',
  userAgent: req.get('user-agent') ?? null,
  requestId: String(req.id),
});

export function investmentHandlers({ investments: service }: { investments: InvestmentsService }) {
  const tenant = (req: Request) => tenantContextOf(req.auth);
  const applicationId = (req: Request) => String(req.params.investmentApplicationId);

  const listInvestmentProducts: RequestHandler = async (req, res) => {
    const { status } = req.query as unknown as InvestmentProductQuery;
    res.json(await service.products(tenant(req), status ?? null));
  };

  const createInvestmentProduct: RequestHandler = async (req, res) => {
    res
      .status(201)
      .json(
        await service.createProduct(tenant(req), req.body as CreateInvestmentProductRequest, contextOf(req)),
      );
  };

  const updateInvestmentProduct: RequestHandler = async (req, res) => {
    res.json(
      await service.updateProduct(
        tenant(req),
        String(req.params.investmentProductId),
        req.body as UpdateInvestmentProductRequest,
        contextOf(req),
      ),
    );
  };

  const listInvestmentApplications: RequestHandler = async (req, res) => {
    res.json(await service.applications(tenant(req), req.query as unknown as InvestmentApplicationListQuery));
  };

  const submitInvestmentApplication: RequestHandler = async (req, res) => {
    res
      .status(201)
      .json(
        await service.submit(
          tenant(req),
          String(req.params.customerId),
          req.body as SubmitInvestmentApplicationRequest,
          req.get('idempotency-key')!,
          contextOf(req),
        ),
      );
  };

  const getInvestmentApplication: RequestHandler = async (req, res) => {
    res.json(await service.application(tenant(req), applicationId(req)));
  };

  const decideInvestmentApplication: RequestHandler = async (req, res) => {
    res.json(
      await service.decide(
        tenant(req),
        applicationId(req),
        req.body as InvestmentDecisionRequest,
        contextOf(req),
      ),
    );
  };

  const cancelInvestmentApplication: RequestHandler = async (req, res) => {
    const { reason } = req.body as InvestmentWithdrawalRequest;
    res.json(await service.cancel(tenant(req), applicationId(req), reason, contextOf(req)));
  };

  return {
    listInvestmentProducts,
    createInvestmentProduct,
    updateInvestmentProduct,
    listInvestmentApplications,
    submitInvestmentApplication,
    getInvestmentApplication,
    decideInvestmentApplication,
    cancelInvestmentApplication,
  };
}
