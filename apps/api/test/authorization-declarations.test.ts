import { defineEndpoint, endpoints, type EndpointContract } from '@alphakolect/contracts';
import { describe, expect, it } from 'vitest';
import {
  assertAuthorizationDeclared,
  authorizationProblems,
  buildV1Router,
  type Handlers,
} from '../src/platform/http/routes.js';

// P5.3 (P5 plan §5, §7.6; ADR-16 §3.5 route map): every endpoint declares exactly one authorization class, and the
// router refuses to start on a missing or invalid declaration — so no endpoint is public by omission.

const PUBLIC = { class: 'public' };
const SELF = { class: 'self' };
const cap = (capability: string) => ({ class: 'capability', capability });
const perm = (permission: string) => ({ class: 'permission', permission, branchScope: 'merchant_wide' });
/** P7: a branch-scoped permission endpoint (P5 §7.6), the customers' first. */
const bperm = (permission: string) => ({ class: 'permission', permission, branchScope: 'branch' });

/** The route map frozen in P5.0 (plan §5). A change here is a change to the approved design. */
const FROZEN: Record<string, unknown> = {
  getHealth: PUBLIC,
  signup: PUBLIC,
  resendVerification: PUBLIC,
  forgotPassword: PUBLIC,
  login: cap('credentials'),
  agentLogin: cap('credentials'),
  refreshSession: cap('refresh_token'),
  agentRefresh: cap('refresh_token'),
  verifyMfa: cap('mfa_challenge'),
  listLoginMemberships: cap('selection_challenge'),
  selectLoginMembership: cap('selection_challenge'),
  agentSelectMembership: cap('selection_challenge'),
  verifyEmail: cap('email_verification_token'),
  resetPassword: cap('password_reset_token'),
  completeAccountSetup: cap('account_setup_token'),
  acceptInvitation: cap('invitation_token'),
  logout: SELF,
  getSession: SELF,
  changePassword: SELF,
  beginTotpEnrollment: SELF,
  beginTotpEnrollmentWithPassword: SELF,
  confirmTotpEnrollment: SELF,
  getCurrentMembership: SELF,
  getAgentMembership: SELF,
  getMerchantProfile: perm('merchant.profile.read'),
  updateMerchantProfile: perm('merchant.profile.update'),
  listBranches: perm('merchant.branches.read'),
  getBranch: perm('merchant.branches.read'),
  createBranch: perm('merchant.branches.manage'),
  updateBranch: perm('merchant.branches.manage'),
  listRoles: perm('merchant.roles.read'),
  getRole: perm('merchant.roles.read'),
  createRole: perm('merchant.roles.manage'),
  updateRole: perm('merchant.roles.manage'),
  // P5.6 (ADR-16's frozen contracts): the permission catalog and a role's permission set
  listPermissionCatalog: perm('merchant.roles.read'),
  setRolePermissions: perm('merchant.roles.manage'),
  listMembers: perm('merchant.members.read'),
  getMember: perm('merchant.members.read'),
  assignMember: perm('merchant.members.manage'),
  deactivateMember: perm('merchant.members.manage'),
  reactivateMember: perm('merchant.members.manage'),
  listInvitations: perm('merchant.invitations.read'),
  createInvitation: perm('merchant.invitations.manage'),
  revokeInvitation: perm('merchant.invitations.manage'),
  deactivateMerchant: perm('platform.merchants.lifecycle'),
  reactivateMerchant: perm('platform.merchants.lifecycle'),
  transferOwnership: perm('platform.merchants.transfer_ownership'),
  // P5.7 (ADR-16's frozen contracts): the platform team, super admin only
  listPlatformStaff: perm('platform.staff.manage'),
  listPlatformStaffPermissionCatalogue: perm('platform.staff.manage'),
  editPlatformStaffPermissions: perm('platform.staff.manage'),
  createPlatformStaff: perm('platform.staff.manage'),
  deactivatePlatformStaff: perm('platform.staff.manage'),
  reactivatePlatformStaff: perm('platform.staff.manage'),
  setPlatformStaffPermissions: perm('platform.staff.manage'),
  // P5.7: the businesses and their members, for the platform team (sensitive reads)
  listPlatformMerchants: perm('platform.merchants.read'),
  listPlatformMerchantMembers: perm('platform.merchants.read'),
  // P5.8: the activity record (sensitive reads; ADR-16 addendum, confirmed 2026-10-19)
  listMerchantAuditEvents: perm('merchant.audit.read'),
  listPlatformAuditEvents: perm('platform.audit.read'),
  // P6: the books (plan §5; the owner's answers: all three grantable)
  listLedgerAccounts: perm('merchant.ledger.read'),
  createLedgerAccount: perm('merchant.ledger.manage'),
  updateLedgerAccount: perm('merchant.ledger.manage'),
  getAccountStatement: perm('merchant.ledger.read'),
  getJournalEntry: perm('merchant.ledger.read'),
  postJournalEntry: perm('merchant.ledger.post'),
  reverseJournalEntry: perm('merchant.ledger.post'),
  getTrialBalance: perm('merchant.ledger.read'),
  getLedgerPeriods: perm('merchant.ledger.read'),
  closeLedgerPeriod: perm('merchant.periods.close'),
  listPeriodReopenRequests: perm('merchant.periods.reopen.confirm'),
  requestPeriodReopen: perm('merchant.periods.close'),
  confirmPeriodReopen: perm('merchant.periods.reopen.confirm'),
  withdrawPeriodReopen: perm('merchant.periods.close'),
  getBalanceSheet: perm('merchant.ledger.read'),
  getProfitAndLoss: perm('merchant.ledger.read'),
  // P7: customers (plan §4; the owner's answers): branch-scoped for the business; the agent's own (self); the
  // customer audience
  listCustomers: bperm('merchant.customers.read'),
  createCustomer: bperm('merchant.customers.manage'),
  getCustomer: bperm('merchant.customers.read'),
  updateCustomer: bperm('merchant.customers.manage'),
  deactivateCustomer: bperm('merchant.customers.manage'),
  reactivateCustomer: bperm('merchant.customers.manage'),
  assignCustomerAgent: bperm('merchant.customers.assign'),
  listCustomerAssignments: bperm('merchant.customers.read'),
  inviteCustomerToApp: bperm('merchant.customers.manage'),
  anonymiseCustomer: perm('merchant.customers.anonymise'),
  listAgentCustomers: SELF,
  createAgentCustomer: SELF,
  customerLogin: cap('credentials'),
  customerSelectMembership: cap('selection_challenge'),
  customerRefresh: cap('refresh_token'),
  acceptCustomerInvitation: cap('invitation_token'),
  getCustomerSelf: SELF,
  // P11: loans — products business-wide, applications branch-scoped
  listLoanProducts: perm('merchant.loans.read'),
  createLoanProduct: perm('merchant.loans.manage'),
  updateLoanProduct: perm('merchant.loans.manage'),
  listLoanApplications: bperm('merchant.loans.read'),
  submitLoanApplication: bperm('merchant.loans.apply'),
  getLoanApplication: bperm('merchant.loans.read'),
  decideLoanApplication: bperm('merchant.loans.approve'),
  cancelLoanApplication: bperm('merchant.loans.apply'),
  listLoans: bperm('merchant.loans.read'),
  getLoan: bperm('merchant.loans.read'),
  openLoan: bperm('merchant.loans.disburse'),
  cancelLoan: bperm('merchant.loans.disburse'),
  disburseLoan: bperm('merchant.loans.disburse'),
  requestLoanDisbursementReversal: bperm('merchant.loans.reverse'),
  listLoanReversals: bperm('merchant.loans.reverse'),
  confirmLoanReversal: bperm('merchant.loans.reverse'),
  withdrawLoanReversal: bperm('merchant.loans.reverse'),
  recordLoanRepayment: bperm('merchant.loans.repay'),
  requestLoanRepaymentReversal: bperm('merchant.loans.reverse'),
  confirmLoanRepaymentReversal: bperm('merchant.loans.reverse'),
  recordLoanDefault: bperm('merchant.loans.default'),
  correctLoanDefault: bperm('merchant.loans.default'),
  requestLoanWriteOff: bperm('merchant.loans.write_off'),
  listLoanWriteOffRequests: bperm('merchant.loans.write_off'),
  confirmLoanWriteOff: bperm('merchant.loans.write_off'),
  withdrawLoanWriteOff: bperm('merchant.loans.write_off'),
  requestLoanWriteOffReversal: bperm('merchant.loans.reverse'),
  confirmLoanWriteOffReversal: bperm('merchant.loans.reverse'),
  // P11: investments — products business-wide, applications branch-scoped
  listInvestmentProducts: perm('merchant.investments.read'),
  createInvestmentProduct: perm('merchant.investments.manage'),
  updateInvestmentProduct: perm('merchant.investments.manage'),
  listInvestmentApplications: bperm('merchant.investments.read'),
  submitInvestmentApplication: bperm('merchant.investments.apply'),
  getInvestmentApplication: bperm('merchant.investments.read'),
  decideInvestmentApplication: bperm('merchant.investments.approve'),
  cancelInvestmentApplication: bperm('merchant.investments.apply'),
  // P8: savings — packages business-wide; a customer's savings, collections and remittances branch-scoped (P8-11)
  listSavingsPackages: perm('merchant.savings.read'),
  createSavingsPackage: perm('merchant.packages.manage'),
  updateSavingsPackage: perm('merchant.packages.manage'),
  enrolCustomer: bperm('merchant.packages.manage'),
  getCustomerSavings: bperm('merchant.savings.read'),
  listSavingsMovements: bperm('merchant.savings.read'),
  listCollections: bperm('merchant.savings.read'),
  cancelCollection: bperm('merchant.remittances.approve'),
  listRemittances: bperm('merchant.savings.read'),
  createRemittance: perm('merchant.remittances.approve'),
  createWithdrawal: bperm('merchant.withdrawals.create'),
  listOpeningBalances: perm('merchant.savings.opening'),
  createOpeningBalance: perm('merchant.savings.opening'),
  reverseOpeningBalance: perm('merchant.savings.opening'),
  createTargetTransfer: bperm('merchant.withdrawals.create'),
  setTargetGoal: bperm('merchant.withdrawals.create'),
  recordCollection: SELF,
  listAgentCollections: SELF,
  getCustomerSelfSavings: SELF,
  listCustomerSelfCollections: SELF,
  // P9: payments — the business's Live wallet; the platform team's lists and resolutions; a webhook takes no session
  getMerchantWallet: perm('merchant.wallet.read'),
  listWalletReceipts: perm('merchant.wallet.read'),
  classifyWalletReceipt: perm('merchant.wallet.classify'),
  listPlatformWallets: perm('platform.payments.read'),
  listPlatformUnmatched: perm('platform.payments.read'),
  listPlatformFindings: perm('platform.payments.read'),
  resolveUnmatchedTransaction: perm('platform.payments.resolve'),
  resolveReconciliationFinding: perm('platform.payments.resolve'),
  createPlatformWallet: perm('platform.wallet.create'),
  receivePaystackEvent: { class: 'public' },
  // P10: billing by hand
  getMerchantSubscription: perm('merchant.subscription.read'),
  listMerchantInvoices: perm('merchant.subscription.read'),
  listBillingPlans: perm('platform.billing.read'),
  createBillingPrice: perm('platform.billing.prices'),
  startBillingSubscription: perm('platform.billing.manage'),
  setBillingCustomPrice: perm('platform.billing.custom_price'),
  issueBillingInvoices: perm('platform.billing.manage'),
  listBillingSubscriptions: perm('platform.billing.read'),
  listBillingInvoices: perm('platform.billing.read'),
  listUnbilledDates: perm('platform.billing.read'),
  submitSubscriptionPayment: perm('merchant.subscription.pay'),
  listMerchantPayments: perm('merchant.subscription.read'),
  recordBillingPayment: perm('platform.billing.record'),
  listBillingPayments: perm('platform.billing.read'),
  confirmBillingPayment: perm('platform.billing.verify'),
  rejectBillingPayment: perm('platform.billing.verify'),
  requestInvoiceCancellation: perm('platform.billing.record'),
  listInvoiceCancellations: perm('platform.billing.read'),
  confirmInvoiceCancellation: perm('platform.billing.verify'),
  declineInvoiceCancellation: perm('platform.billing.verify'),
  listBillingNoticeProblems: perm('platform.billing.read'),
  resendBillingNotice: perm('platform.billing.manage'),
  // P12: the caller's own in-app notices
  listNotifications: SELF,
  getUnreadNotificationCount: SELF,
  markNotificationRead: SELF,
  markAllNotificationsRead: SELF,
  // P12: support tickets
  listSupportTickets: perm('merchant.support.read'),
  openSupportTicket: perm('merchant.support.create'),
  getSupportTicket: perm('merchant.support.read'),
  replySupportTicket: perm('merchant.support.create'),
  getSupportPurgePreview: perm('platform.support.read'),
  setPlatformSupportTicketHold: perm('platform.support.manage'),
  listPlatformSupportTickets: perm('platform.support.read'),
  getPlatformSupportTicket: perm('platform.support.read'),
  replyPlatformSupportTicket: perm('platform.support.manage'),
  setPlatformSupportTicketStatus: perm('platform.support.manage'),
  // failed background work
  listDeadEvents: perm('platform.jobs.read'),
  listScheduledTasks: perm('platform.jobs.read'),
  requeueDeadEvent: perm('platform.jobs.requeue'),
  // P12: announcements and FAQs
  listAnnouncements: perm('merchant.support.read'),
  listFaqs: perm('merchant.support.read'),
  listPlatformAnnouncements: perm('platform.support.read'),
  publishAnnouncement: perm('platform.support.manage'),
  updateAnnouncement: perm('platform.support.manage'),
  listPlatformFaqs: perm('platform.support.read'),
  createFaq: perm('platform.support.manage'),
  updateFaq: perm('platform.support.manage'),
};

describe('the registry’s declarations', () => {
  it('declare exactly the frozen route map: 204 operations, one class each', () => {
    const declared = Object.fromEntries(
      (Object.values(endpoints) as EndpointContract[]).map((e) => [e.id, e.authorization]),
    );
    expect(Object.keys(declared)).toHaveLength(204);
    expect(declared).toEqual(FROZEN);
  });

  it('are all valid', () => {
    for (const e of Object.values(endpoints) as EndpointContract[]) {
      expect(authorizationProblems(e), e.id).toEqual([]);
    }
    expect(() => assertAuthorizationDeclared(endpoints)).not.toThrow();
  });
});

describe('an invalid declaration is refused (fail closed at startup)', () => {
  const merchantEndpoint = defineEndpoint({
    id: 'probe',
    method: 'get',
    path: '/v1/merchant/probe',
    audience: 'merchant',
    security: ['cookieSession'],
    authorization: perm('merchant.profile.read') as EndpointContract['authorization'],
    summary: 'probe',
    responses: { 200: { description: 'ok' } },
  });
  const publicEndpoint = defineEndpoint({
    id: 'publicProbe',
    method: 'get',
    path: '/v1/public/probe',
    audience: 'public',
    authorization: { class: 'public' },
    summary: 'probe',
    responses: { 200: { description: 'ok' } },
  });
  const variant = (base: EndpointContract, change: Record<string, unknown>) =>
    ({ ...base, ...change }) as unknown as EndpointContract;

  it.each([
    [
      'no declaration at all',
      variant(merchantEndpoint, { authorization: undefined }),
      /no authorization declared/,
    ],
    [
      'an unknown class',
      variant(merchantEndpoint, { authorization: { class: 'owner' } }),
      /unknown authorization class/,
    ],
    [
      'a public endpoint that declares a session',
      variant(publicEndpoint, { security: ['cookieSession'] }),
      /take no session/,
    ],
    [
      'a public class on a session audience',
      variant(publicEndpoint, { audience: 'merchant' }),
      /must have the public audience/,
    ],
    [
      'an unknown capability',
      variant(publicEndpoint, { authorization: { class: 'capability', capability: 'magic_link' } }),
      /unknown capability/,
    ],
    [
      'a self endpoint without a session',
      variant(merchantEndpoint, { authorization: SELF, security: undefined }),
      /require a session/,
    ],
    [
      'an unknown permission',
      variant(merchantEndpoint, { authorization: perm('merchant.everything') }),
      /unknown permission/,
    ],
    [
      'a permission of another audience',
      variant(merchantEndpoint, { authorization: perm('platform.audit.read') }),
      /does not belong to the merchant audience/,
    ],
    [
      'a missing branch scope',
      variant(merchantEndpoint, {
        authorization: { class: 'permission', permission: 'merchant.profile.read' },
      }),
      /unknown branch scope/,
    ],
    [
      'a branch scope without a resolver (§7.6)',
      variant(merchantEndpoint, {
        authorization: { class: 'permission', permission: 'merchant.profile.read', branchScope: 'branch' },
      }),
      /need a resolver/,
    ],
    [
      'a permission endpoint that admits an MFA-enrolment session',
      variant(merchantEndpoint, { sessionScope: 'mfa_enrollment' }),
      /never admit an MFA-enrolment session/,
    ],
    [
      'a field that does not belong to the class',
      variant(publicEndpoint, { authorization: { class: 'public', permission: 'merchant.profile.read' } }),
      /unexpected field "permission"/,
    ],
  ])('%s', (_label, endpoint, problem) => {
    expect(authorizationProblems(endpoint).join('\n')).toMatch(problem);
    expect(() => assertAuthorizationDeclared({ [endpoint.id]: endpoint })).toThrow(/Refusing to start/);
  });

  it('the router itself refuses to start on an invalid declaration in the real registry', () => {
    const health = endpoints.getHealth as unknown as { authorization: unknown };
    const original = health.authorization;
    health.authorization = undefined;
    try {
      const noHandlers = {} as Handlers;
      const pass = () => (_req: unknown, _res: unknown, next: () => void) => next();
      expect(() => buildV1Router(noHandlers, pass, pass)).toThrow(/getHealth: no authorization declared/);
    } finally {
      health.authorization = original;
    }
    expect(authorizationProblems(endpoints.getHealth)).toEqual([]);
  });
});
