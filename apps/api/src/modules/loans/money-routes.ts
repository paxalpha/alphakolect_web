import type {
  LoanCancellationRequest,
  LoanDefaultCorrectionRequest,
  LoanDefaultRequest,
  LoanListQuery,
  LoanRepaymentRequest,
  LoanRepaymentReversalRequest,
  LoanReversalRequest,
  LoanWriteOffRequest,
} from '@alphakolect/contracts';
import type { Request, RequestHandler } from 'express';
import type { RequestContext } from '../../platform/request-context.js';
import { tenantContextOf } from '../../platform/tenant.js';
import type { LoanMoneyService } from './money.js';

// /v1/merchant/loans and /v1/merchant/loan-reversal-requests (contracts: endpoints/loans.ts). The session, the
// permission and the branch are checked by the middleware; parameters, queries and bodies are validated.

const contextOf = (req: Request): RequestContext => ({
  ip: req.ip ?? 'unknown',
  userAgent: req.get('user-agent') ?? null,
  requestId: String(req.id),
});

export function loanMoneyHandlers({ loanMoney: service }: { loanMoney: LoanMoneyService }) {
  const tenant = (req: Request) => tenantContextOf(req.auth);
  const key = (req: Request) => req.get('idempotency-key')!;
  const loanId = (req: Request) => String(req.params.loanId);
  const reversalId = (req: Request) => String(req.params.reversalId);

  const listLoans: RequestHandler = async (req, res) => {
    res.json(await service.loans(tenant(req), req.query as unknown as LoanListQuery));
  };

  const getLoan: RequestHandler = async (req, res) => {
    res.json(await service.loan(tenant(req), loanId(req)));
  };

  const openLoan: RequestHandler = async (req, res) => {
    res
      .status(201)
      .json(await service.open(tenant(req), key(req), String(req.params.applicationId), contextOf(req)));
  };

  const cancelLoan: RequestHandler = async (req, res) => {
    const { reason } = req.body as LoanCancellationRequest;
    res.json(await service.cancel(tenant(req), key(req), loanId(req), reason, contextOf(req)));
  };

  const disburseLoan: RequestHandler = async (req, res) => {
    res.json(await service.disburse(tenant(req), key(req), loanId(req), contextOf(req)));
  };

  const requestLoanDisbursementReversal: RequestHandler = async (req, res) => {
    const { reason } = req.body as LoanReversalRequest;
    res
      .status(201)
      .json(await service.requestReversal(tenant(req), key(req), loanId(req), reason, contextOf(req)));
  };

  const listLoanReversals: RequestHandler = async (req, res) => {
    res.json(await service.reversals(tenant(req)));
  };

  const confirmLoanReversal: RequestHandler = async (req, res) => {
    res.json(await service.confirmReversal(tenant(req), key(req), reversalId(req), contextOf(req)));
  };

  const withdrawLoanReversal: RequestHandler = async (req, res) => {
    res.json(await service.withdrawReversal(tenant(req), reversalId(req), contextOf(req)));
  };

  const recordLoanRepayment: RequestHandler = async (req, res) => {
    const body = req.body as LoanRepaymentRequest;
    res.status(201).json(await service.repay(tenant(req), key(req), loanId(req), body, contextOf(req)));
  };

  const requestLoanRepaymentReversal: RequestHandler = async (req, res) => {
    const body = req.body as LoanRepaymentReversalRequest;
    res
      .status(201)
      .json(await service.requestRepaymentReversal(tenant(req), key(req), loanId(req), body, contextOf(req)));
  };

  const confirmLoanRepaymentReversal: RequestHandler = async (req, res) => {
    res.json(await service.confirmRepaymentReversal(tenant(req), key(req), reversalId(req), contextOf(req)));
  };

  const recordLoanDefault: RequestHandler = async (req, res) => {
    const body = req.body as LoanDefaultRequest;
    res.json(await service.markDefaulted(tenant(req), key(req), loanId(req), body, contextOf(req)));
  };

  const correctLoanDefault: RequestHandler = async (req, res) => {
    const body = req.body as LoanDefaultCorrectionRequest;
    res.json(await service.correctDefault(tenant(req), key(req), loanId(req), body, contextOf(req)));
  };

  const writeOffRequestId = (req: Request) => String(req.params.writeOffRequestId);

  const requestLoanWriteOff: RequestHandler = async (req, res) => {
    const body = req.body as LoanWriteOffRequest;
    res
      .status(201)
      .json(await service.requestWriteOff(tenant(req), key(req), loanId(req), body, contextOf(req)));
  };

  const listLoanWriteOffRequests: RequestHandler = async (req, res) => {
    res.json(await service.waitingWriteOffs(tenant(req)));
  };

  const confirmLoanWriteOff: RequestHandler = async (req, res) => {
    res.json(await service.confirmWriteOff(tenant(req), key(req), writeOffRequestId(req), contextOf(req)));
  };

  const withdrawLoanWriteOff: RequestHandler = async (req, res) => {
    res.json(await service.withdrawWriteOff(tenant(req), writeOffRequestId(req), contextOf(req)));
  };

  const requestLoanWriteOffReversal: RequestHandler = async (req, res) => {
    const body = req.body as LoanReversalRequest;
    res
      .status(201)
      .json(await service.requestWriteOffReversal(tenant(req), key(req), loanId(req), body, contextOf(req)));
  };

  const confirmLoanWriteOffReversal: RequestHandler = async (req, res) => {
    res.json(await service.confirmWriteOffReversal(tenant(req), key(req), reversalId(req), contextOf(req)));
  };

  return {
    listLoans,
    getLoan,
    openLoan,
    cancelLoan,
    disburseLoan,
    requestLoanDisbursementReversal,
    listLoanReversals,
    confirmLoanReversal,
    withdrawLoanReversal,
    recordLoanRepayment,
    requestLoanRepaymentReversal,
    confirmLoanRepaymentReversal,
    recordLoanDefault,
    correctLoanDefault,
    requestLoanWriteOff,
    listLoanWriteOffRequests,
    confirmLoanWriteOff,
    withdrawLoanWriteOff,
    requestLoanWriteOffReversal,
    confirmLoanWriteOffReversal,
  };
}
