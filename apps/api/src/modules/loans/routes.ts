import type {
  CreateLoanProductRequest,
  LoanApplicationListQuery,
  LoanDecisionRequest,
  LoanProductQuery,
  LoanWithdrawalRequest,
  SubmitLoanApplicationRequest,
  UpdateLoanProductRequest,
} from '@alphakolect/contracts';
import type { Request, RequestHandler } from 'express';
import type { RequestContext } from '../../platform/request-context.js';
import { tenantContextOf } from '../../platform/tenant.js';
import type { LoansService } from './service.js';

// /v1/merchant/loan-products and /v1/merchant/loan-applications (contracts: endpoints/loans.ts). The session, the
// permission and the branch are checked by the middleware; parameters, queries and bodies are validated.

const contextOf = (req: Request): RequestContext => ({
  ip: req.ip ?? 'unknown',
  userAgent: req.get('user-agent') ?? null,
  requestId: String(req.id),
});

export function loanHandlers({ loans: service }: { loans: LoansService }) {
  const tenant = (req: Request) => tenantContextOf(req.auth);
  const applicationId = (req: Request) => String(req.params.applicationId);

  const listLoanProducts: RequestHandler = async (req, res) => {
    const { status } = req.query as unknown as LoanProductQuery;
    res.json(await service.products(tenant(req), status ?? null));
  };

  const createLoanProduct: RequestHandler = async (req, res) => {
    res
      .status(201)
      .json(await service.createProduct(tenant(req), req.body as CreateLoanProductRequest, contextOf(req)));
  };

  const updateLoanProduct: RequestHandler = async (req, res) => {
    res.json(
      await service.updateProduct(
        tenant(req),
        String(req.params.productId),
        req.body as UpdateLoanProductRequest,
        contextOf(req),
      ),
    );
  };

  const listLoanApplications: RequestHandler = async (req, res) => {
    res.json(await service.applications(tenant(req), req.query as unknown as LoanApplicationListQuery));
  };

  const submitLoanApplication: RequestHandler = async (req, res) => {
    res
      .status(201)
      .json(
        await service.submit(
          tenant(req),
          String(req.params.customerId),
          req.body as SubmitLoanApplicationRequest,
          req.get('idempotency-key')!,
          contextOf(req),
        ),
      );
  };

  const getLoanApplication: RequestHandler = async (req, res) => {
    res.json(await service.application(tenant(req), applicationId(req)));
  };

  const decideLoanApplication: RequestHandler = async (req, res) => {
    res.json(
      await service.decide(tenant(req), applicationId(req), req.body as LoanDecisionRequest, contextOf(req)),
    );
  };

  const cancelLoanApplication: RequestHandler = async (req, res) => {
    const { reason } = req.body as LoanWithdrawalRequest;
    res.json(await service.cancel(tenant(req), applicationId(req), reason, contextOf(req)));
  };

  return {
    listLoanProducts,
    createLoanProduct,
    updateLoanProduct,
    listLoanApplications,
    submitLoanApplication,
    getLoanApplication,
    decideLoanApplication,
    cancelLoanApplication,
  };
}
