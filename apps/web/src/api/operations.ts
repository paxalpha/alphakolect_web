// Every API operation the web may call (P13 plan §5.4). test/operations.test.ts fails if an entry is not in the
// contract, if the source calls a path that is not listed, or if a path below a denied prefix appears anywhere.

export const OPERATIONS = [
  ['post', '/v1/auth/signup', 'signup'],
  ['post', '/v1/auth/email/verify', 'verifyEmail'],
  ['post', '/v1/auth/email/resend', 'resendVerification'],
  ['post', '/v1/auth/password/forgot', 'forgotPassword'],
  ['post', '/v1/auth/password/reset', 'resetPassword'],
  ['post', '/v1/auth/password/setup', 'completeAccountSetup'],
  ['post', '/v1/auth/invitations/accept', 'acceptInvitation'],
  ['post', '/v1/auth/login', 'login'],
  ['get', '/v1/auth/login/memberships', 'listLoginMemberships'],
  ['post', '/v1/auth/login/select', 'selectLoginMembership'],
  ['post', '/v1/auth/refresh', 'refreshSession'],
  ['post', '/v1/auth/logout', 'logout'],
  ['post', '/v1/auth/mfa/verify', 'verifyMfa'],
  ['post', '/v1/auth/mfa/totp/enrollment', 'beginTotpEnrollment'],
  ['post', '/v1/auth/mfa/totp/enrollment/password', 'beginTotpEnrollmentWithPassword'],
  ['post', '/v1/auth/mfa/totp/confirm', 'confirmTotpEnrollment'],
  ['get', '/v1/merchant/membership', 'getCurrentMembership'],
  ['get', '/v1/merchant/ledger/accounts', 'listLedgerAccounts'],
  ['post', '/v1/merchant/ledger/accounts', 'createLedgerAccount'],
  ['patch', '/v1/merchant/ledger/accounts/{accountId}', 'updateLedgerAccount'],
  ['get', '/v1/merchant/ledger/accounts/{accountId}/statement', 'getAccountStatement'],
  ['get', '/v1/merchant/ledger/entries/{entryId}', 'getJournalEntry'],
  ['post', '/v1/merchant/ledger/entries', 'postJournalEntry'],
  ['post', '/v1/merchant/ledger/entries/{entryId}/reversal', 'reverseJournalEntry'],
  ['get', '/v1/merchant/reports/trial-balance', 'getTrialBalance'],
  ['get', '/v1/merchant/reports/balance-sheet', 'getBalanceSheet'],
  ['get', '/v1/merchant/reports/profit-and-loss', 'getProfitAndLoss'],
  ['get', '/v1/merchant/branches', 'listBranches'],
  ['post', '/v1/merchant/branches', 'createBranch'],
  ['get', '/v1/merchant/branches/{branchId}', 'getBranch'],
  ['patch', '/v1/merchant/branches/{branchId}', 'updateBranch'],
  ['get', '/v1/merchant/roles', 'listRoles'],
  ['post', '/v1/merchant/roles', 'createRole'],
  ['put', '/v1/merchant/roles/{roleId}/permissions', 'setRolePermissions'],
  ['get', '/v1/merchant/permissions', 'listPermissionCatalog'],
  ['get', '/v1/merchant/invitations', 'listInvitations'],
  ['post', '/v1/merchant/invitations', 'createInvitation'],
  ['post', '/v1/merchant/invitations/{invitationId}/revoke', 'revokeInvitation'],
  ['get', '/v1/merchant/members', 'listMembers'],
  ['get', '/v1/merchant/members/{membershipId}', 'getMember'],
  ['post', '/v1/merchant/members/{membershipId}/assignment', 'assignMember'],
  ['post', '/v1/merchant/members/{membershipId}/deactivate', 'deactivateMember'],
  ['post', '/v1/merchant/members/{membershipId}/reactivate', 'reactivateMember'],
  ['get', '/v1/merchant/customers', 'listCustomers'],
  ['post', '/v1/merchant/customers', 'createCustomer'],
  ['get', '/v1/merchant/customers/{customerId}', 'getCustomer'],
  ['put', '/v1/merchant/customers/{customerId}/enrolment', 'enrolCustomer'],
  ['get', '/v1/merchant/customers/{customerId}/savings', 'getCustomerSavings'],
  ['get', '/v1/merchant/customers/{customerId}/savings/movements', 'listSavingsMovements'],
  ['get', '/v1/merchant/packages', 'listSavingsPackages'],
  ['post', '/v1/merchant/packages', 'createSavingsPackage'],
  ['get', '/v1/merchant/collections', 'listCollections'],
  ['post', '/v1/merchant/collections/{collectionId}/cancellation', 'cancelCollection'],
  ['get', '/v1/merchant/remittances', 'listRemittances'],
  ['post', '/v1/merchant/remittances', 'createRemittance'],
] as const;

/**
 * The agent's screens (src/agent, B3 of the blockers register), which hold a bearer token in memory. They call these and
 * nothing else of the agent audience; test/operations.test.ts keeps them in that folder.
 */
export const AGENT_OPERATIONS = [
  ['post', '/v1/auth/agent/login', 'agentLogin'],
  ['get', '/v1/agent/membership', 'getAgentMembership'],
  ['get', '/v1/agent/customers', 'listAgentCustomers'],
  ['get', '/v1/agent/collections', 'listAgentCollections'],
  ['post', '/v1/agent/collections', 'recordCollection'],
] as const;

/** Never in this app: other audiences, provider webhooks, and every capability P9 keeps switched off. */
export const DENIED_PREFIXES = [
  '/v1/agent/',
  '/v1/auth/agent/',
  '/v1/customer/',
  '/v1/auth/customer/',
  '/v1/webhooks/',
  '/v1/platform/',
  '/v1/merchant/wallet',
] as const;
