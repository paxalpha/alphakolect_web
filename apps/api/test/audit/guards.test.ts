import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SENSITIVE_READS } from '@alphakolect/db/lock-plan';
import pg from 'pg';
import ts from 'typescript';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AuditLog } from '../../src/modules/audit/audit-log.js';
import * as catalogModule from '../../src/modules/audit/catalog.js';
import { AUDIT_CATALOG, catalogEntry } from '../../src/modules/audit/catalog.js';
import { FORMER_TRANSITIONAL_PAIRS } from '../support/audit.js';

// The writer guard and the coverage guard (P5.3a; P5 plan §8.1). Every audit writer in the code is found — TypeScript
// call sites of the three entry points, resolved through the compiler to the exact (identifier, outcome) pairs they
// can write, and SQL inserts into the activity record, resolved by their literals — and each is accepted only if the
// pair's class and writer pattern match the writer: mutateAudited only pattern-B atomic pairs, recordBestEffort only
// best-effort pairs, SQL only pattern-A atomic pairs — and a sensitive read only in its one designated function (P5.7). recordWithin, P5.3a's transitional writer, was removed at P5.5
// (R32): the guard still looks for it, and any call is rejected.
// The coverage guard then compares the catalog with the plan's inventory in both directions and requires exactly one
// writer per atomic pair; coverage.test.ts proves each atomic pair commits with its change and rolls back with it.

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const owner = new pg.Client({ connectionString: inject('ownerDatabaseUrl') });
beforeAll(() => owner.connect());
afterAll(() => owner.end());

/**
 * The plan's §8.1 inventory of every pair that exists at this point (P5.3a, P5.4), with each atomic pair's one writer.
 * Each later package adds its pairs here together with its writer and its coverage tests.
 */
const INVENTORY: Record<
  string,
  { class: 'atomic' | 'best_effort' | 'sensitive_read'; pattern?: 'A' | 'B'; writer?: string }
> = {
  // P5.7: the sensitive reads, each written only by its designated function (§8.1 #35, #36; R16, R18)
  ...Object.fromEntries(
    Object.entries(SENSITIVE_READS).map(([pair, writer]) => [
      pair,
      { class: 'sensitive_read' as const, writer },
    ]),
  ),
  'auth.signup/success': { class: 'atomic', pattern: 'B', writer: 'AccountService.signup' },
  'auth.email_verify/success': { class: 'atomic', pattern: 'B', writer: 'AccountService.verifyEmail' },
  'auth.login/success': { class: 'atomic', pattern: 'B', writer: 'SessionService.login' },
  'auth.login_select/success': { class: 'atomic', pattern: 'B', writer: 'SessionService.selectMembership' },
  'auth.refresh/success': { class: 'atomic', pattern: 'B', writer: 'SessionService.refresh' },
  'auth.refresh_token_reuse/denied': { class: 'atomic', pattern: 'B', writer: 'SessionService.refresh' },
  'auth.logout/success': { class: 'atomic', pattern: 'B', writer: 'SessionService.logout' },
  'auth.password_change/success': { class: 'atomic', pattern: 'B', writer: 'PasswordService.change' },
  'auth.password_reset/success': { class: 'atomic', pattern: 'B', writer: 'PasswordService.useLink' },
  'auth.account_setup/success': { class: 'atomic', pattern: 'B', writer: 'PasswordService.useLink' },
  'auth.mfa_enrollment_started/success': {
    class: 'atomic',
    pattern: 'B',
    writer: 'MfaService.newSecret',
  },
  'auth.mfa_enrollment_confirmed/success': {
    class: 'atomic',
    pattern: 'B',
    writer: 'MfaService.confirmEnrollment',
  },
  'auth.mfa_verify/success': { class: 'atomic', pattern: 'B', writer: 'MfaService.verifyChallenge' },
  'auth.invitation_accepted/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'tenancy.admit_invitation_locked',
  },
  'platform.super_admin_bootstrapped/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'identity.bootstrap_super_admin',
  },
  'platform.second_factor_reset/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'identity.reset_second_factor',
  },
  'platform.product_access_set/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'tenancy.set_product_access',
  },
  'platform.authorization_containment_set/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'util.set_authorization_containment',
  },
  // P5.7: the platform team
  'platform.staff_created/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'identity.create_platform_staff',
  },
  'platform.staff_deactivated/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'identity.set_platform_staff_status',
  },
  'platform.staff_reactivated/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'identity.set_platform_staff_status',
  },
  'platform.staff_renamed/success': { class: 'atomic', pattern: 'A', writer: 'identity.name_platform_staff' },
  'merchant.member_renamed/success': { class: 'atomic', pattern: 'A', writer: 'tenancy.name_member' },
  'platform.staff_renamed/denied': { class: 'best_effort' },
  'platform.staff_renamed/failure': { class: 'best_effort' },
  'merchant.member_renamed/denied': { class: 'best_effort' },
  'merchant.member_renamed/failure': { class: 'best_effort' },
  'platform.grants_set/success': { class: 'atomic', pattern: 'A', writer: 'identity.set_platform_grants' },
  'platform.grants_edited/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'identity.edit_platform_grants',
  },
  'platform.audit_purged/success': { class: 'atomic', pattern: 'A', writer: 'audit.purge_expired_events' },
  'platform.request_metadata_cleared/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'audit.clear_expired_request_metadata',
  },
  'platform.purge_report_delivered/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'audit.record_report_delivery',
  },
  'platform.purge_report_requested/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'audit.request_purge_report',
  },
  'platform.purge_report_lost/success': { class: 'atomic', pattern: 'A', writer: 'audit.record_report_lost' },
  'platform.purge_report_copy_destroyed/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'audit.record_report_copy_destroyed',
  },
  'platform.purge_export_discarded/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'audit.discard_purge_export',
  },
  'platform.purge_report_confirmed/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'audit.confirm_purge_report',
  },
  'platform.purge_report_handed_over/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'audit.record_report_handover',
  },
  'platform.purge_report_request_cancelled/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'audit.cancel_purge_report_request',
  },
  'platform.purge_report_handover_abandoned/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'audit.record_handover_abandoned',
  },
  'platform.purge_report_handover_failed/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'audit.record_handover_failed',
  },
  'merchant.profile_updated/success': { class: 'atomic', pattern: 'A', writer: 'tenancy.update_profile' },
  'merchant.branch_created/success': { class: 'atomic', pattern: 'A', writer: 'tenancy.create_branch' },
  'merchant.branch_updated/success': { class: 'atomic', pattern: 'A', writer: 'tenancy.update_branch' },
  'merchant.role_created/success': { class: 'atomic', pattern: 'A', writer: 'tenancy.create_role' },
  'merchant.role_updated/success': { class: 'atomic', pattern: 'A', writer: 'tenancy.update_role' },
  'merchant.role_permissions_set/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'tenancy.set_role_permissions',
  },
  'merchant.member_assigned/success': { class: 'atomic', pattern: 'A', writer: 'tenancy.update_membership' },
  'merchant.member_deactivated/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'tenancy.update_membership',
  },
  'merchant.member_reactivated/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'tenancy.update_membership',
  },
  'merchant.invitation_issued/success': { class: 'atomic', pattern: 'A', writer: 'tenancy.issue_invitation' },
  'merchant.invitation_revoked/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'tenancy.revoke_invitation',
  },
  'platform.merchant_deactivated/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'tenancy.set_merchant_status',
  },
  'platform.merchant_reactivated/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'tenancy.set_merchant_status',
  },
  'platform.ownership_transferred/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'tenancy.transfer_ownership',
  },
  // P6: the ledger's commands, and every debit to capital or income, written by the posting function (owner Q4)
  'ledger.account_created/success': { class: 'atomic', pattern: 'A', writer: 'ledger.create_account' },
  'ledger.account_updated/success': { class: 'atomic', pattern: 'A', writer: 'ledger.update_account' },
  'ledger.manual_entry_posted/success': { class: 'atomic', pattern: 'A', writer: 'ledger.post_manual_entry' },
  'ledger.entry_reversed/success': { class: 'atomic', pattern: 'A', writer: 'ledger.reverse_entry' },
  'ledger.period_closed/success': { class: 'atomic', pattern: 'A', writer: 'ledger.close_period' },
  'ledger.period_reopened/success': { class: 'atomic', pattern: 'A', writer: 'ledger.confirm_period_reopen' },
  'confirmation.requested/success': { class: 'atomic', pattern: 'A', writer: 'tenancy.open_confirmation' },
  'confirmation.confirmed/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'tenancy.complete_confirmation',
  },
  'confirmation.withdrawn/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'tenancy.withdraw_confirmation',
  },
  // (P8 review, R2: the posting core's writes moved to ledger.post_entry_locked, which ledger.post_entry calls)
  'ledger.capital_debited/success': { class: 'atomic', pattern: 'A', writer: 'ledger.post_entry_locked' },
  'ledger.income_debited/success': { class: 'atomic', pattern: 'A', writer: 'ledger.post_entry_locked' },
  // P7: the customers' commands (pattern A, each its own definer function)
  'customer.created/success': { class: 'atomic', pattern: 'A', writer: 'customers.insert_customer_locked' },
  'customer.updated/success': { class: 'atomic', pattern: 'A', writer: 'customers.update_customer' },
  'customer.deactivated/success': { class: 'atomic', pattern: 'A', writer: 'customers.set_customer_status' },
  'customer.reactivated/success': { class: 'atomic', pattern: 'A', writer: 'customers.set_customer_status' },
  'customer.agent_assigned/success': { class: 'atomic', pattern: 'A', writer: 'customers.assign_agent' },
  'customer.app_invited/success': { class: 'atomic', pattern: 'A', writer: 'customers.issue_app_invitation' },
  'customer.app_access_accepted/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'customers.accept_app_invitation',
  },
  'customer.anonymised/success': { class: 'atomic', pattern: 'A', writer: 'customers.anonymise_customer' },
  'customer.anonymisation_repeated/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'customers.repeat_anonymisation',
  },
  // P8: the savings commands (pattern A, each its own definer function)
  'savings.package_created/success': { class: 'atomic', pattern: 'A', writer: 'savings.create_package' },
  'savings.package_updated/success': { class: 'atomic', pattern: 'A', writer: 'savings.update_package' },
  'savings.customer_enrolled/success': { class: 'atomic', pattern: 'A', writer: 'savings.enrol_customer' },
  'savings.collection_recorded/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'savings.record_collection',
  },
  'savings.collection_cancelled/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'savings.cancel_collection',
  },
  'savings.remittance_approved/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'savings.approve_remittance',
  },
  'savings.money_moved/success': { class: 'atomic', pattern: 'A', writer: 'savings.move_savings' },
  'savings.collection_reversed/denied': { class: 'best_effort' },
  'savings.collection_reversed/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'savings.confirm_reversal',
  },
  'savings.movement_reversed/denied': { class: 'best_effort' },
  'savings.movement_reversed/success': { class: 'atomic', pattern: 'A', writer: 'savings.confirm_reversal' },
  'savings.settlement_paid/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'savings.pay_settlement',
  },
  'support.ticket_opened/success': { class: 'atomic', pattern: 'A', writer: 'support.open_ticket' },
  'support.message_added/success': { class: 'atomic', pattern: 'A', writer: 'support.add_message' },
  'support.ticket_closed/success': { class: 'atomic', pattern: 'A', writer: 'support.close_resolved' },
  'platform.announcement_published/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'support.publish_announcement',
  },
  'platform.announcement_updated/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'support.update_announcement',
  },
  'platform.faq_set/success': { class: 'atomic', pattern: 'A', writer: 'support.set_faq' },
  'platform.support_message_added/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'support.add_staff_message',
  },
  'platform.support_ticket_held/success': { class: 'atomic', pattern: 'A', writer: 'support.set_hold' },
  'platform.support_ticket_released/success': { class: 'atomic', pattern: 'A', writer: 'support.set_hold' },
  'platform.support_ticket_status_changed/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'support.set_status',
  },
  'savings.target_goal_set/success': { class: 'atomic', pattern: 'A', writer: 'savings.set_target_goal' },
  'savings.opening_balance_recorded/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'savings.record_opening_balance',
  },
  'savings.opening_balance_reversed/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'savings.reverse_opening_balance',
  },
  // P11: the loan commands (pattern A, each its own definer function); one decision function writes both outcomes
  'loans.product_created/success': { class: 'atomic', pattern: 'A', writer: 'loans.create_product' },
  'loans.product_updated/success': { class: 'atomic', pattern: 'A', writer: 'loans.update_product' },
  'loans.application_submitted/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'loans.submit_application',
  },
  'loans.application_approved/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'loans.decide_application',
  },
  'loans.application_rejected/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'loans.decide_application',
  },
  'loans.application_cancelled/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'loans.cancel_application',
  },
  // P11: the investment commands (pattern A, each its own definer function); one decision function writes both outcomes
  'investments.product_created/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'investments.create_product',
  },
  'investments.product_updated/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'investments.update_product',
  },
  'investments.application_submitted/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'investments.submit_application',
  },
  'investments.application_approved/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'investments.decide_application',
  },
  'investments.application_rejected/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'investments.decide_application',
  },
  'investments.application_cancelled/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'investments.cancel_application',
  },
  // P9: payments (pattern A); the worker's events have no actor. Sensitive reads: the platform team's lists
  'payments.wallet_provisioned/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'payments.record_wallet_created',
  },
  'payments.money_received/success': { class: 'atomic', pattern: 'A', writer: 'payments.record_event' },
  'payments.receipt_classified/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'payments.classify_receipt',
  },
  'payments.finding_recorded/success': { class: 'atomic', pattern: 'A', writer: 'payments.record_finding' },
  'payments.unmatched_resolved/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'payments.resolve_unmatched',
  },
  'payments.finding_resolved/success': { class: 'atomic', pattern: 'A', writer: 'payments.resolve_finding' },
  'payments.platform_wallet_requested/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'payments.request_platform_wallet',
  },
  'platform.wallets_read/success': {
    class: 'sensitive_read',
    writer: 'payments.platform_list_wallets',
  },
  'platform.unmatched_read/success': {
    class: 'sensitive_read',
    writer: 'payments.platform_list_unmatched',
  },
  'platform.findings_read/success': {
    class: 'sensitive_read',
    writer: 'payments.platform_list_findings',
  },
  // P10: billing (pattern A)
  'billing.price_set/success': { class: 'atomic', pattern: 'A', writer: 'billing.create_price' },
  'billing.subscription_started/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'billing.start_subscription',
  },
  'billing.custom_price_set/success': { class: 'atomic', pattern: 'A', writer: 'billing.set_custom_price' },
  'billing.invoice_issued/success': { class: 'atomic', pattern: 'A', writer: 'billing.issue_invoices' },
  'billing.payment_submitted/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'billing.add_payment_locked',
  },
  'billing.payment_confirmed/success': { class: 'atomic', pattern: 'A', writer: 'billing.decide_payment' },
  'billing.payment_rejected/success': { class: 'atomic', pattern: 'A', writer: 'billing.decide_payment' },
  'billing.cancellation_requested/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'billing.request_cancellation',
  },
  'billing.invoice_cancelled/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'billing.decide_cancellation',
  },
  'billing.cancellation_declined/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'billing.decide_cancellation',
  },
  'billing.notice_resent/success': { class: 'atomic', pattern: 'A', writer: 'billing.resend_notice' },
  'billing.payment_account_proposed/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'billing.propose_payment_account',
  },
  'billing.payment_account_confirmed/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'billing.confirm_payment_account',
  },
  'billing.payment_account_hidden/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'billing.hide_payment_account',
  },
  'billing.restricted/success': { class: 'atomic', pattern: 'A', writer: 'billing.restrict_overdue' },
  'billing.restored/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'billing.record_restoration_locked',
  },
  'platform.dead_event_requeued/success': {
    class: 'atomic',
    pattern: 'A',
    writer: 'jobs.requeue_dead_event',
  },
  ...Object.fromEntries(
    [
      ...[
        'auth.signup',
        'auth.email_verify',
        'auth.login',
        'auth.login_select',
        'auth.refresh',
        'auth.password_change',
      ].map((i) => `${i}/failure`),
      ...[
        'auth.password_reset',
        'auth.account_setup',
        'auth.mfa_enrollment_started',
        'auth.mfa_enrollment_confirmed',
        'auth.mfa_verify',
        'auth.invitation_accepted',
      ].map((i) => `${i}/failure`),
      // O6: the link-issuing requests, success and failure
      'auth.password_forgot/success',
      'auth.password_forgot/failure',
      'auth.verification_resend/success',
      'auth.verification_resend/failure',
      ...[
        'profile_updated',
        'branch_created',
        'branch_updated',
        'role_created',
        'role_updated',
        'role_permissions_set',
      ].map((i) => `merchant.${i}/denied`),
      'merchant.role_permissions_set/failure',
      ...[
        'member_assigned',
        'member_deactivated',
        'member_reactivated',
        'invitation_issued',
        'invitation_revoked',
      ].flatMap((i) => [`merchant.${i}/denied`, `merchant.${i}/failure`]),
      ...[
        'merchant_deactivated',
        'merchant_reactivated',
        'ownership_transferred',
        // P5.7: the platform team
        'staff_created',
        'staff_deactivated',
        'staff_reactivated',
        'grants_set',
        'grants_edited',
      ].flatMap((i) => [`platform.${i}/denied`, `platform.${i}/failure`]),
      // P5.7: a refused sensitive read (a refusal by the database)
      'platform.merchant_list_read/denied',
      'platform.grant_catalogue_read/denied',
      'platform.merchant_members_read/denied',
      // P5.8: a refused activity-record read (a refusal by the database)
      'merchant.audit_read/denied',
      'platform.audit_read/denied',
      // P6: a ledger command refused by the database
      'ledger.account_created/denied',
      'ledger.account_updated/denied',
      'ledger.manual_entry_posted/denied',
      'ledger.entry_reversed/denied',
      'ledger.period_closed/denied',
      'confirmation.requested/denied',
      'confirmation.confirmed/denied',
      'confirmation.withdrawn/denied',
      // P7: a customer command refused by the database, and a failed acceptance of the app link
      ...[
        'created',
        'updated',
        'deactivated',
        'reactivated',
        'agent_assigned',
        'app_invited',
        'anonymised',
      ].map((i) => `customer.${i}/denied`),
      'customer.app_access_accepted/failure',
      // P8: a savings command refused by the database
      ...[
        'package_created',
        'package_updated',
        'customer_enrolled',
        'collection_cancelled',
        'remittance_approved',
        'money_moved',
        'target_goal_set',
        'opening_balance_recorded',
        'opening_balance_reversed',
      ].map((i) => `savings.${i}/denied`),
      // P11: a loan command refused by the database
      ...[
        'product_created',
        'product_updated',
        'application_submitted',
        'application_approved',
        'application_rejected',
        'application_cancelled',
      ].map((i) => `loans.${i}/denied`),
      // P11: a investment command refused by the database
      ...[
        'product_created',
        'product_updated',
        'application_submitted',
        'application_approved',
        'application_rejected',
        'application_cancelled',
      ].map((i) => `investments.${i}/denied`),
      // P9: a payments command or platform read refused by the database
      ...[
        'payments.receipt_classified',
        'payments.unmatched_resolved',
        'payments.finding_resolved',
        'payments.platform_wallet_requested',
        'platform.wallets_read',
        'platform.unmatched_read',
        'platform.findings_read',
        'billing.price_set',
        'billing.subscription_started',
        'billing.custom_price_set',
        'billing.invoice_issued',
        'platform.billing_subscriptions_read',
        'platform.billing_invoices_read',
        'platform.billing_unbilled_read',
        'billing.payment_submitted',
        'billing.payment_confirmed',
        'billing.payment_rejected',
        'platform.billing_payments_read',
        'billing.cancellation_requested',
        'billing.invoice_cancelled',
        'billing.cancellation_declined',
        'platform.billing_cancellations_read',
        'billing.notice_resent',
        'billing.payment_account_proposed',
        'billing.payment_account_confirmed',
        'billing.payment_account_hidden',
        'platform.billing_notices_read',
        'platform.dead_event_requeued',
      ].map((i) => `${i}/denied`),
      // P5.4: the policy middleware's refusal
      'authz.denied/denied',
    ].map((pair) => [pair, { class: 'best_effort' as const }]),
  ),
};

const ENTRY_POINTS = ['mutateAudited', 'recordBestEffort', 'recordWithin'] as const;
type EntryPoint = (typeof ENTRY_POINTS)[number];

type Site = { writer: EntryPoint | 'sql'; where: string; file: string; pairs: string[] | null };

/** One writer per pair: atomic pairs and sensitive reads (§8.1, R18). */
const singleWriter = (pair: string) =>
  ['atomic', 'sensitive_read'].includes(catalogEntry(...(pair.split('/') as [string, string]))?.class ?? '');
/** The coverage guard's count: every writer of each single-writer pair (used by the real guard and its mutations). */
function writersByPair(sites: Site[]): Record<string, string[]> {
  const writersOf = new Map<string, Set<string>>();
  for (const site of sites) {
    for (const pair of site.pairs ?? []) {
      if (!singleWriter(pair)) continue;
      const writer = site.writer === 'sql' ? site.where : site.where.split(' ')[1]!;
      writersOf.set(pair, (writersOf.get(pair) ?? new Set()).add(writer));
    }
  }
  return Object.fromEntries([...writersOf].map(([pair, w]) => [pair, [...w]]));
}
const designatedWriters = () =>
  Object.fromEntries(
    Object.entries(INVENTORY)
      .filter(([, e]) => e.class === 'atomic' || e.class === 'sensitive_read')
      .map(([pair, e]) => [pair, [e.writer]]),
  );

/** Every TypeScript source under apps/api/src, with its text. */
function sources(): { file: string; text: string }[] {
  const out: { file: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.ts'))
        out.push({
          file: path.relative(apiRoot, full).replace(/\\/g, '/'),
          text: readFileSync(full, 'utf8'),
        });
    }
  };
  walk(path.join(apiRoot, 'src'));
  return out;
}

/** The one place that decides whether a writer may write its pairs (used by the real guard and its mutation tests). */
function problemsOf(site: Site): string[] {
  if (site.pairs === null)
    return [`${site.where}: the identifier or outcome is not a literal the guard can resolve`];
  return site.pairs.flatMap((pair) => {
    const [identifier, outcome] = pair.split('/') as [string, string];
    const entry = catalogEntry(identifier, outcome);
    const accepted =
      site.writer === 'mutateAudited'
        ? entry?.class === 'atomic' && entry.pattern === 'B'
        : site.writer === 'recordBestEffort'
          ? entry?.class === 'best_effort'
          : site.writer === 'recordWithin'
            ? false
            : (entry?.class === 'atomic' && entry.pattern === 'A') ||
              (entry?.class === 'sensitive_read' && SENSITIVE_READS[pair] === site.where);
    return accepted ? [] : [`${site.where}: ${site.writer} may not write ${pair}`];
  });
}

// ── TypeScript writers, resolved through the compiler ──────────────────────────────────────────────
/** Problems no type can show: an identifier or outcome asserted into a literal type (a cast can lie). */
const assertionProblems: string[] = [];
const OUTCOMES = new Set(['success', 'failure', 'denied']);
const isConst = (node: ts.AsExpression | ts.TypeAssertion) =>
  ts.isTypeReferenceNode(node.type) && node.type.typeName.getText() === 'const';

function typescriptSites(): Site[] {
  const configPath = path.join(apiRoot, 'tsconfig.json');
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, apiRoot);
  const sources = parsed.fileNames.filter((f) =>
    path.relative(apiRoot, f).replace(/\\/g, '/').startsWith('src/'),
  );
  const program = ts.createProgram(sources, parsed.options);
  const checker = program.getTypeChecker();

  const literals = (type: ts.Type): string[] | null => {
    const parts = type.isUnion() ? type.types : [type];
    const values = parts.map((t) => (t.isStringLiteral() ? t.value : null));
    return values.includes(null) ? null : (values as string[]);
  };
  const pairsOf = (type: ts.Type, at: ts.Node): string[] | null => {
    const out: string[] = [];
    for (const member of type.isUnion() ? type.types : [type]) {
      const prop = (name: string) => {
        const symbol = checker.getPropertyOfType(member, name);
        return symbol ? literals(checker.getTypeOfSymbolAtLocation(symbol, at)) : null;
      };
      const actions = prop('action');
      const outcomes = prop('outcome');
      if (!actions || !outcomes) return null;
      for (const a of actions) for (const o of outcomes) out.push(`${a}/${o}`);
    }
    return [...new Set(out)];
  };
  const enclosing = (node: ts.Node): string => {
    for (let n: ts.Node | undefined = node; n; n = n.parent) {
      if (ts.isMethodDeclaration(n) && ts.isClassDeclaration(n.parent))
        return `${n.parent.name?.text}.${n.name.getText()}`;
      if (ts.isFunctionDeclaration(n)) return n.name?.text ?? '<anonymous>';
    }
    return '<module>';
  };

  const sites: Site[] = [];
  for (const sf of program.getSourceFiles().filter((s) => sources.includes(s.fileName))) {
    const file = path.relative(apiRoot, sf.fileName).replace(/\\/g, '/');
    const visit = (node: ts.Node) => {
      // Anywhere in the source: never assert an audit identifier or outcome into a literal type.
      if ((ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) && !isConst(node)) {
        const literalTypes = ts.isUnionTypeNode(node.type) ? node.type.types : [node.type];
        const named = literalTypes.some(
          (t) =>
            ts.isLiteralTypeNode(t) &&
            ts.isStringLiteral(t.literal) &&
            (IDENTIFIERS.has(t.literal.text) || OUTCOMES.has(t.literal.text)),
        );
        if (named)
          assertionProblems.push(
            `${file}: ${node.getText()} — an audit identifier or outcome is never asserted`,
          );
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const name = node.expression.name.text as EntryPoint;
        const receiver = checker.typeToString(checker.getTypeAtLocation(node.expression.expression));
        if (ENTRY_POINTS.includes(name) && receiver.includes('AuditLog')) {
          const arg = node.arguments[name === 'recordBestEffort' ? 0 : 1];
          // Inside the event argument: no assertion but `as const` (the guard must see the real types).
          const scan = (n: ts.Node) => {
            if ((ts.isAsExpression(n) || ts.isTypeAssertionExpression(n)) && !isConst(n)) {
              assertionProblems.push(
                `${file} ${enclosing(node)}: ${n.getText()} — a type assertion in an audit event`,
              );
            }
            ts.forEachChild(n, scan);
          };
          if (arg) scan(arg);
          sites.push({
            writer: name,
            file,
            where: `${file} ${enclosing(node)}`,
            pairs: arg ? pairsOf(checker.getTypeAtLocation(arg), arg) : null,
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return sites;
}

// ── SQL writers, resolved by their literals ───────────────────────────────────────────────────────
const IDENTIFIERS: ReadonlySet<string> = new Set(AUDIT_CATALOG.map((e) => e.identifier));
async function sqlSites(
  schemaFilter = `n.nspname NOT IN ('pg_catalog', 'information_schema')`,
): Promise<Site[]> {
  const { rows } = await owner.query<{ fn: string; src: string }>(
    `SELECT n.nspname || '.' || p.proname AS fn, p.prosrc AS src
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE ${schemaFilter} AND p.prosrc ~* 'insert\\s+into\\s+"?audit"?\\s*\\.\\s*"?audit_events'`,
  );
  return rows.map((r) => {
    const statements = r.src
      .split(/(?=insert\s+into)/i)
      .filter((s) => /^insert\s+into\s+"?audit"?\s*\.\s*"?audit_events/i.test(s));
    const pairs = statements.map((s) => {
      const quoted = [...s.split(';')[0]!.matchAll(/'([a-z_.]+)'/g)].map((m) => m[1]!);
      const action = quoted.find(
        (q) => q.includes('.') && /^[a-z][a-z_]*(\.[a-z][a-z_]*)+$/.test(q) && IDENTIFIERS.has(q),
      );
      const outcome = quoted.find((q) => ['success', 'failure', 'denied'].includes(q));
      return action && outcome ? `${action}/${outcome}` : null;
    });
    return {
      writer: 'sql',
      file: r.fn,
      where: r.fn,
      pairs: pairs.includes(null) ? null : (pairs as string[]),
    };
  });
}

describe('the writer guard', () => {
  let sites: Site[];
  beforeAll(async () => {
    sites = [...typescriptSites(), ...(await sqlSites())];
  }, 120_000);

  it('finds the writers (sanity: the guard is looking at the real code)', () => {
    const writers = new Set(sites.map((s) => s.writer));
    expect(writers).toEqual(new Set(['mutateAudited', 'recordBestEffort', 'sql']));
    expect(sites.length).toBeGreaterThan(40);
  });

  it('every writer writes only pairs of its own class — resolved to literals, nothing template-built outside the list', () => {
    expect(sites.flatMap(problemsOf)).toEqual([]);
  });

  it('no audit identifier or outcome is asserted into existence — only `as const`', () => {
    expect(assertionProblems).toEqual([]);
  });

  it('no TypeScript code other than the audit log inserts into the activity record', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (
          entry.name.endsWith('.ts') &&
          /insert\s+into\s+audit\.audit_events/i.test(readFileSync(full, 'utf8'))
        ) {
          offenders.push(path.relative(apiRoot, full).replace(/\\/g, '/'));
        }
      }
    };
    walk(path.join(apiRoot, 'src'));
    expect(offenders).toEqual(['src/modules/audit/audit-log.ts']);
  });

  describe('the coverage guard', () => {
    it('the catalog equals the inventory, in both directions, class and pattern included', async () => {
      const { rows } = await owner.query(
        `SELECT identifier || '/' || outcome AS pair, class, writer_pattern FROM audit.event_catalog WHERE status = 'active'`,
      );
      const catalog = Object.fromEntries(
        rows.map((r) => [
          r.pair,
          { class: r.class, ...(r.writer_pattern ? { pattern: r.writer_pattern } : {}) },
        ]),
      );
      const inventory = Object.fromEntries(
        Object.entries(INVENTORY).map(([pair, e]) => [
          pair,
          { class: e.class, ...(e.pattern ? { pattern: e.pattern } : {}) },
        ]),
      );
      expect(catalog).toEqual(inventory);
    });

    it('every atomic and sensitive-read pair has exactly one writer, the one the inventory names', () => {
      expect(writersByPair(sites)).toEqual(designatedWriters());
    });
  });

  // P5 plan §10 P5.5 "Done when": the transitional-writer gate (R32), each item shown by a test.
  describe('the transitional-writer gate (R32)', () => {
    it('(1) the transitional list is empty and deleted: the catalog exports none, and no source names one', () => {
      expect(Object.keys(catalogModule).filter((k) => /TRANSITIONAL/i.test(k))).toEqual([]);
      const offenders = sources().filter(({ text }) =>
        /\bTRANSITIONAL_PAIRS\b|\bTransitionalPair\b/.test(text),
      );
      expect(offenders.map((f) => f.file)).toEqual([]);
    });

    it('(2) no recordWithin call remains in apps/api/src, and the method is gone from AuditLog', () => {
      expect('recordWithin' in AuditLog.prototype).toBe(false);
      expect(sites.filter((site) => site.writer === 'recordWithin')).toEqual([]);
      const calls = sources().filter(({ text }) => /\.recordWithin\s*\(/.test(text));
      expect(calls.map((f) => f.file)).toEqual([]);
    });

    it.each(FORMER_TRANSITIONAL_PAIRS)(
      '(3) a recordWithin call re-added for %s fails the writer guard and the coverage guard',
      (pair) => {
        const readded: Site = {
          writer: 'recordWithin',
          file: 'src/modules/tenancy/invitations.ts',
          where: 'src/modules/tenancy/invitations.ts InvitationService.mutation',
          pairs: [pair],
        };
        expect(problemsOf(readded)).toHaveLength(1);
        const counted = writersByPair([...sites, readded]);
        expect(counted[pair]).toHaveLength(2);
        expect(counted).not.toEqual(designatedWriters());
      },
    );

    it.each(FORMER_TRANSITIONAL_PAIRS)(
      '(4) %s has exactly one designated pattern-A writer: its database function',
      (pair) => {
        const designated = INVENTORY[pair];
        expect(designated).toMatchObject({ class: 'atomic', pattern: 'A' });
        expect(designated!.writer).toMatch(/^[a-z]+\.[a-z_]+$/);
        expect(writersByPair(sites)[pair]).toEqual([designated!.writer]);
        // Its co-commit and injected-rollback tests: coverage.test.ts (the R32 check there).
      },
    );
  });

  // §8.1 writer-guard mutation tests.
  describe('mutations', () => {
    const site = (
      writer: Site['writer'],
      pairs: string[],
      file = 'src/modules/identity/sessions.ts',
    ): Site => ({
      writer,
      file,
      where: `${file} Mutation.probe`,
      pairs,
    });

    it('(1) best-effort calls for identifiers whose success is atomic are accepted', () => {
      expect(
        problemsOf(site('recordBestEffort', ['auth.signup/failure', 'merchant.member_assigned/denied'])),
      ).toEqual([]);
    });

    it('(2) an atomic success through the wrong writer is rejected', async () => {
      expect(problemsOf(site('recordBestEffort', ['auth.signup/success']))).toHaveLength(1);
      expect(problemsOf(site('mutateAudited', ['merchant.member_assigned/success']))).toHaveLength(1);
      expect(
        problemsOf(
          site('recordWithin', ['merchant.member_assigned/success'], 'src/modules/identity/sessions.ts'),
        ),
      ).toHaveLength(1);
      // …and auth.password_change/success written in SQL, found in a scratch schema by the real SQL scan.
      const schema = `test_writer_guard_${randomBytes(4).toString('hex')}`;
      await owner.query(`CREATE SCHEMA ${schema}`);
      try {
        await owner.query(
          `CREATE FUNCTION ${schema}.change_password_in_sql() RETURNS void LANGUAGE sql AS $fn$
             INSERT INTO audit.audit_events (action, outcome) VALUES ('auth.password_change', 'success');
           $fn$`,
        );
        const found = await sqlSites(`n.nspname = '${schema}'`);
        expect(found.map((s) => s.pairs)).toEqual([['auth.password_change/success']]);
        expect(found.flatMap(problemsOf)).toHaveLength(1);
      } finally {
        await owner.query(`DROP SCHEMA ${schema} CASCADE`);
      }
    });

    it('(3) a downgrade is rejected at run time by the guard and at build time by the types', () => {
      expect(
        problemsOf(site('recordBestEffort', ['auth.password_change/success', 'auth.logout/success'])),
      ).toHaveLength(2);
      // Never called: the compiler refuses these lines unless the types forbid them (pnpm typecheck runs over tests).
      const _compileTimeOnly = (audit: AuditLog) => {
        // @ts-expect-error — an atomic event can never go through the best-effort writer
        void audit.recordBestEffort({ action: 'auth.signup', outcome: 'success' });
        // @ts-expect-error — nor a best-effort one through mutateAudited
        void audit.mutateAudited(null as never, { action: 'auth.login', outcome: 'failure' });
        // @ts-expect-error — nor a pattern-A pair through mutateAudited
        void audit.mutateAudited(null as never, { action: 'merchant.member_assigned', outcome: 'success' });
      };
      expect(typeof _compileTimeOnly).toBe('function');
    });

    it('(4) a sensitive read is written only by its designated function: a second SQL writer and any TypeScript writer are rejected', async () => {
      // P5.7 (§8.1 R16, R18): a scratch second function writing platform.merchant_list_read, found by the real SQL scan.
      const schema = `test_writer_guard_${randomBytes(4).toString('hex')}`;
      await owner.query(`CREATE SCHEMA ${schema}`);
      try {
        await owner.query(
          `CREATE FUNCTION ${schema}.second_merchant_list() RETURNS void LANGUAGE sql AS $fn$
             INSERT INTO audit.audit_events (action, outcome) VALUES ('platform.merchant_list_read', 'success');
           $fn$`,
        );
        const found = await sqlSites(`n.nspname = '${schema}'`);
        expect(found.map((s) => s.pairs)).toEqual([['platform.merchant_list_read/success']]);
        expect(found.flatMap(problemsOf)).toHaveLength(1);
        expect(writersByPair([...sites, ...found])['platform.merchant_list_read/success']).toHaveLength(2);
      } finally {
        await owner.query(`DROP SCHEMA ${schema} CASCADE`);
      }
      expect(problemsOf(site('recordBestEffort', ['platform.merchant_members_read/success']))).toHaveLength(
        1,
      );
      expect(problemsOf(site('mutateAudited', ['platform.merchant_list_read/success']))).toHaveLength(1);
      // The designated function itself is accepted.
      expect(
        problemsOf({
          writer: 'sql',
          file: 'tenancy.platform_list_merchants',
          where: 'tenancy.platform_list_merchants',
          pairs: ['platform.merchant_list_read/success'],
        }),
      ).toEqual([]);
    });

    it('an unresolvable identifier (a plain string) is rejected', () => {
      expect(problemsOf({ writer: 'recordBestEffort', file: 'x', where: 'x', pairs: null })).toHaveLength(1);
    });
  });
});
