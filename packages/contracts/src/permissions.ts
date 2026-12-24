// Permission identifiers (P5.1; TARGET_ARCHITECTURE ADR-16 §3.5, P5 plan §4 invariant 1 and §6).
//
// The database catalog (identity.permission_catalog) is the only authority for permissions — their identifiers, scope
// and whether they can be granted. This list exists for typing only: an API test compares it with the catalog's active
// permissions on every run and fails on any difference, so the two can never drift apart. It grants nothing.

export const PERMISSIONS = [
  'merchant.profile.read',
  'merchant.profile.update',
  'merchant.branches.read',
  'merchant.branches.manage',
  'merchant.roles.read',
  'merchant.roles.manage',
  'merchant.members.read',
  'merchant.members.manage',
  'merchant.invitations.read',
  'merchant.invitations.manage',
  'merchant.audit.read',
  'merchant.ledger.read',
  'merchant.ledger.manage',
  'merchant.ledger.post',
  'merchant.customers.read',
  'merchant.customers.manage',
  'merchant.customers.assign',
  'merchant.customers.anonymise',
  'merchant.savings.read',
  'merchant.packages.manage',
  'merchant.remittances.approve',
  'merchant.withdrawals.create',
  'merchant.loans.read',
  'merchant.loans.manage',
  'merchant.loans.apply',
  'merchant.loans.approve',
  'merchant.investments.read',
  'merchant.investments.manage',
  'merchant.investments.apply',
  'merchant.investments.approve',
  'merchant.wallet.read',
  'merchant.wallet.classify',
  'platform.merchants.read',
  'platform.audit.read',
  'platform.merchants.lifecycle',
  'platform.merchants.transfer_ownership',
  'platform.staff.manage',
  'platform.payments.read',
  'platform.payments.resolve',
  'platform.wallet.create',
  'merchant.subscription.read',
  'platform.billing.read',
  'platform.billing.prices',
  'platform.billing.custom_price',
  'platform.billing.manage',
  'merchant.subscription.pay',
  'platform.billing.record',
  'platform.billing.verify',
] as const;

/** A catalog permission identifier. */
export type Permission = (typeof PERMISSIONS)[number];
