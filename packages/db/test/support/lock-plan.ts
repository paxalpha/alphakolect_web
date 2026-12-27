import type { FnClass } from './lock-analysis.js';

// The lock-order guard's plan data (P5 plan §7.2): how every function of the identity, tenancy, audit and util schemas
// is checked, the planned footprints as token sequences, the baseline reconciliation (R34), the nested-writer table
// (R27) and the SQL authority guard's data rules. Kept here and in the plan; a change to either is a change to both.
// Enforcing mode since P5.5 closed its steps: no finding is tolerated, and no tolerance list may be added back (the
// lock-order guard fails if one is exported).
//
// Tokens, in acquisition order: `<category>:<mode>` for a waiting acquisition — S (FOR SHARE), NKU (FOR NO KEY UPDATE;
// a FOR UPDATE is reported under L1 and compared as NKU), W (the implicit lock of an UPDATE or DELETE of rows not
// already held), S+NKU (one helper call taking both); a leading A marks the acquisition that holds the actor's row
// (the authority lock, "Authority is acquired by category, not by row"); `+<category>` is an insert under a contested
// unique key (L3: last, and nothing waited for afterwards).

export const CLASSES: Readonly<Record<string, FnClass>> = {
  // ── privileged operations: the planned-footprint table ──
  'tenancy.update_membership': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '8:S', '10:W'],
    writes: ['tenancy.merchant_memberships', 'identity.sessions', 'audit.audit_events'],
  },
  'tenancy.issue_invitation': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '4:NKU', '5:NKU', '6:S', '7:S', '8:S', '+6', '+4'],
    writes: ['identity.identities', 'identity.one_time_tokens', 'tenancy.invitations', 'audit.audit_events'],
  },
  'tenancy.revoke_invitation': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '4:NKU'],
    writes: ['tenancy.invitations', 'audit.audit_events'],
  },
  'tenancy.accept_invitation': {
    class: 'operation',
    planned: ['2:S', '4:NKU', '6:S', '7:S', '8:S', '+3'],
    writes: ['tenancy.merchant_memberships', 'tenancy.invitations', 'audit.audit_events'],
  },
  'identity.complete_account_setup': {
    class: 'operation',
    planned: ['2:S', '4:NKU', '5:NKU', '6:NKU', '7:S', '8:S', '10:W', '+3'],
    writes: [
      'identity.one_time_tokens',
      'identity.identities',
      'identity.sessions',
      'tenancy.merchant_memberships',
      'tenancy.invitations',
      'audit.audit_events',
    ],
  },
  'tenancy.set_merchant_status': {
    class: 'operation',
    planned: ['A1:S', '2:NKU', '6:S'],
    writes: ['tenancy.merchants', 'billing.lifecycle_history', 'audit.audit_events'],
  },
  'tenancy.transfer_ownership': {
    class: 'operation',
    planned: ['A1:S', '2:NKU', '3:NKU', '6:S', '7:S', '10:W'],
    writes: ['tenancy.merchant_memberships', 'identity.sessions', 'audit.audit_events'],
  },
  // branch, role and profile writers (P5.5 step 4, the enforcement boundary): the plan's "branch / role / profile
  // writers" row — the merchant (the profile: NKU, it is the row changed), the actor, the actor's role and the edited
  // role in one sorted call, the edited branch; the contested insert last (L3)
  'tenancy.update_profile': {
    class: 'operation',
    planned: ['2:NKU', 'A3:NKU', '7:S'],
    writes: ['tenancy.merchants', 'audit.audit_events'],
  },
  'tenancy.create_branch': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '+8'],
    writes: ['tenancy.branches', 'audit.audit_events'],
  },
  'tenancy.update_branch': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '8:NKU'],
    writes: ['tenancy.branches', 'audit.audit_events'],
  },
  'tenancy.create_role': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '+7'],
    writes: ['tenancy.roles', 'audit.audit_events'],
  },
  'tenancy.update_role': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S+NKU'],
    writes: ['tenancy.roles', 'audit.audit_events'],
  },
  // role permission management (P5.6): the plan's row — the merchant, the acting member, the edited role, then the
  // role's grant rows rewritten while it is held (removals, then the contested inserts last, L3)
  'tenancy.set_role_permissions': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:NKU', '9:W', '+9'],
    writes: ['tenancy.role_permissions', 'audit.audit_events'],
  },
  // platform staff (P5.7, §7.4, §7.5): the actor's platform membership first (S), with the target (NKU) in the same
  // sorted call; creation's contested inserts last (L3); deactivation removes the grant rows and ends the sessions
  'identity.create_platform_staff': {
    class: 'operation',
    planned: ['A1:S', '+6', '+1'],
    writes: [
      'identity.identities',
      'identity.platform_memberships',
      'identity.one_time_tokens',
      'audit.audit_events',
    ],
  },
  'identity.set_platform_staff_status': {
    class: 'operation',
    planned: ['A1:S+NKU', '9:W', '10:W'],
    writes: [
      'identity.platform_memberships',
      'identity.platform_membership_grants',
      'identity.sessions',
      'audit.audit_events',
    ],
  },
  'identity.set_platform_grants': {
    class: 'operation',
    planned: ['A1:S+NKU', '9:W', '+9'],
    writes: ['identity.platform_membership_grants', 'audit.audit_events'],
  },
  'identity.edit_platform_grants': {
    class: 'operation',
    planned: ['A1:S+NKU', '9:W', '+9'],
    writes: ['identity.platform_membership_grants', 'audit.audit_events'],
  },
  'identity.read_platform_grant_catalogue': {
    class: 'operation',
    planned: ['A1:S'],
    writes: ['audit.audit_events'],
  },
  'identity.editable_platform_permissions': { class: 'reader' },
  // sensitive reads (P5.7, §7.2 rows #35 and #36): the actor's platform membership (S) — the authority lock — then the
  // read event, then the rows (one SELECT, no row locks)
  'tenancy.platform_list_merchants': {
    class: 'operation',
    planned: ['A1:S'],
    writes: ['audit.audit_events'],
  },
  'tenancy.platform_list_merchant_members': {
    class: 'operation',
    planned: ['A1:S'],
    writes: ['audit.audit_events'],
  },
  // the activity-record reads (P5.8, §7.2 rows #33 and #34): the reader's membership (S) — the owner's merchant
  // membership, or the reader's platform membership — then the read event, then the rows (one SELECT, no row locks)
  'audit.read_merchant_events': {
    class: 'operation',
    planned: ['A3:S'],
    writes: ['audit.audit_events'],
  },
  'audit.read_platform_events': {
    class: 'operation',
    planned: ['A1:S'],
    writes: ['audit.audit_events'],
  },
  // the ledger's commands (P6, plan §5): the merchant, the actor (the authority lock), the actor's role; creation's
  // contested inserts last (L3). A posting command locks its idempotency claim (12) before the posting's projections
  // (14) and its contested entry insert (+15), and completes the held claim after it.
  'ledger.create_account': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '+13', '+14'],
    writes: ['ledger.accounts', 'ledger.balance_projection', 'audit.audit_events'],
  },
  // P6 rev 3: a business's own account renamed or archived — the account (NKU) and its projection (S), held against a
  // posting while it is archived; the UPDATE writes the held row
  'ledger.update_account': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '13:NKU', '14:S'],
    writes: ['ledger.accounts', 'audit.audit_events'],
  },
  'ledger.post_manual_entry': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '12:NKU', '13:S', '14:NKU', '+15'],
    writes: [
      'util.idempotency_records',
      'ledger.journal_entries',
      'ledger.journal_lines',
      'ledger.balance_projection',
      'audit.audit_events',
    ],
  },
  // period close: the ledger's row against a manual entry dating into the month, every projection against a posting
  'ledger.close_period': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '13:NKU', '14:NKU'],
    writes: ['ledger.ledgers', 'audit.audit_events'],
  },
  // reopening a month: the request is the command's own record, held with its claim (12), before the ledger
  'ledger.request_period_reopen': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '12:NKU', '12:NKU', '+12'],
    writes: ['util.idempotency_records', 'tenancy.confirmation_requests', 'audit.audit_events'],
  },
  'ledger.confirm_period_reopen': {
    class: 'operation',
    planned: ['2:S', 'A3:S+NKU', '7:S', '12:NKU', '12:NKU', '13:NKU'],
    writes: [
      'util.idempotency_records',
      'tenancy.confirmation_requests',
      'ledger.ledgers',
      'audit.audit_events',
    ],
  },
  'tenancy.withdraw_confirmation': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '12:NKU'],
    writes: ['tenancy.confirmation_requests', 'audit.audit_events'],
  },
  // the shared second-person steps, called by the commands above
  'tenancy.open_confirmation': {
    class: 'identity',
    writes: ['tenancy.confirmation_requests', 'audit.audit_events'],
  },
  'tenancy.take_confirmation': { class: 'identity', writes: ['tenancy.confirmation_requests'] },
  'tenancy.judge_confirmation': { class: 'identity', writes: ['tenancy.confirmation_requests'] },
  'tenancy.set_aside_confirmation': { class: 'identity', writes: ['tenancy.confirmation_requests'] },
  'tenancy.hold_waiting_confirmation': { class: 'identity', writes: [] },
  'tenancy.complete_confirmation': {
    class: 'identity',
    writes: ['tenancy.confirmation_requests', 'audit.audit_events'],
  },
  'tenancy.confirmation_permissions': { class: 'reader' },
  'tenancy.is_owner': { class: 'reader' },
  'tenancy.confirmation_branch': { class: 'reader' },
  'tenancy.confirmation_excluded': { class: 'reader' },
  'tenancy.member_permissions': { class: 'reader' },
  'tenancy.reaches_branch': { class: 'reader' },
  'tenancy.member_may': { class: 'reader' },
  'tenancy.two_people_exist': { class: 'reader' },
  'tenancy.list_confirmations': { class: 'reader' },
  'ledger.reverse_entry': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '12:NKU', '14:NKU', '+15'],
    writes: [
      'util.idempotency_records',
      'ledger.journal_entries',
      'ledger.journal_lines',
      'ledger.balance_projection',
      'audit.audit_events',
    ],
  },
  // ── P7: customers (plan §9.1, P7-11) ──
  // Each command: the business (S), the actor (the authority lock; with the agent it assigns, S, in one sorted call),
  // the actor's role, the branches it checks, then the customer (16, NKU) and what it writes; onboarding's contested
  // inserts last (L3: the customer, its assignment, its four ledger sub-accounts — the loop counted twice — and, P8-4,
  // the agent's cash account).
  // Removing a customer's details holds their sub-accounts' balances (14) before the customer (16).
  'customers.create_customer': {
    class: 'operation',
    planned: ['2:S', 'A3:S+NKU', '7:S', '8:S', '+16', '+13', '+14', '+13', '+14', '+13', '+14'],
    writes: [
      'customers.customers',
      'customers.assignments',
      'ledger.accounts',
      'ledger.balance_projection',
      'audit.audit_events',
    ],
  },
  'customers.agent_create_customer': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '8:S', '+16', '+13', '+14', '+13', '+14', '+13', '+14'],
    writes: [
      'customers.customers',
      'customers.assignments',
      'ledger.accounts',
      'ledger.balance_projection',
      'audit.audit_events',
    ],
  },
  // P7 rev 4 (R1): an email change revokes the customer's open app link, under the customer's lock (16:W)
  'customers.update_customer': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '8:S', '16:NKU', '16:W'],
    writes: ['customers.customers', 'customers.app_invitations', 'audit.audit_events'],
  },
  // P7 rev 4 (R2): the customer's balances held (14:S) before the customer, as removing the details does, so a posting
  // either commits first or waits and sees the new status
  'customers.set_customer_status': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '8:S', '14:S', '16:NKU'],
    writes: ['customers.customers', 'audit.audit_events'],
  },
  // P8-4: giving a customer an agent opens the agent's cash account (1210) — contested inserts, last
  'customers.assign_agent': {
    class: 'operation',
    planned: ['2:S', 'A3:S+NKU', '7:S', '8:S', '16:NKU', '16:W', '+16', '+13', '+14'],
    writes: ['customers.assignments', 'ledger.accounts', 'ledger.balance_projection', 'audit.audit_events'],
  },
  'customers.issue_app_invitation': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '8:S', '16:NKU', '16:W', '+6', '+16'],
    writes: ['customers.app_invitations', 'identity.identities', 'audit.audit_events'],
  },
  'customers.accept_app_invitation': {
    class: 'operation',
    planned: ['6:NKU', '16:NKU', '16:NKU'],
    writes: ['identity.identities', 'customers.customers', 'customers.app_invitations', 'audit.audit_events'],
  },
  'customers.anonymise_customer': {
    class: 'operation',
    planned: [
      '2:S',
      'A3:NKU',
      '7:S',
      '12:NKU',
      '12:NKU',
      '14:S',
      '16:NKU',
      '16:W',
      '16:W',
      '17:W',
      '17:NKU',
      '17:NKU',
      '20:NKU',
      '20:NKU',
      '20:NKU',
      '20:NKU',
      '20:NKU',
      '20:NKU',
      '21:NKU',
      '21:NKU',
    ],
    writes: [
      'customers.customers',
      'customers.assignments',
      'customers.app_invitations',
      'savings.opening_balances',
      'tenancy.confirmation_requests',
      'savings.collections',
      'loans.applications',
      'investments.applications',
      'loans.loans',
      'audit.audit_events',
    ],
  },
  // BR-11.3 after a restore, by the operator only: the same rows in the same order, with no actor to hold
  'customers.repeat_anonymisation': {
    class: 'operation',
    planned: [
      '12:NKU',
      '12:NKU',
      '14:S',
      '16:NKU',
      '16:W',
      '16:W',
      '17:W',
      '17:NKU',
      '17:NKU',
      '20:NKU',
      '20:NKU',
      '20:NKU',
      '20:NKU',
      '20:NKU',
      '20:NKU',
      '21:NKU',
      '21:NKU',
    ],
    writes: [
      'customers.customers',
      'customers.assignments',
      'customers.app_invitations',
      'savings.opening_balances',
      'tenancy.confirmation_requests',
      'savings.collections',
      'loans.applications',
      'investments.applications',
      'loans.loans',
      'audit.audit_events',
    ],
  },
  'customers.insert_customer_locked': {
    class: 'locked',
    writes: [
      'customers.customers',
      'customers.assignments',
      'ledger.accounts',
      'ledger.balance_projection',
      'audit.audit_events',
    ],
  },
  // ── P8: savings (plan §3, P8-3) ──
  // Each command: the business (S), the actor (the authority lock), the actor's role and branch, then every projection
  // it posts to (14, one sorted acquisition — each posting re-asserts them NOWAIT through the …_locked core), the
  // customer (16), then its own rows (17: packages, enrolments, target goals, collections); its contested inserts last
  // (L3). A remittance locks the enrolments and the collections (TA-13) in one sorted call each; its loop (counted
  // twice) opens a cycle (+17) and posts (+15).
  'savings.create_package': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '+17'],
    writes: ['savings.packages', 'audit.audit_events'],
  },
  'savings.update_package': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '17:NKU'],
    writes: ['savings.packages', 'audit.audit_events'],
  },
  'savings.enrol_customer': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '8:S', '16:NKU', '17:S', '17:NKU', '+17'],
    writes: ['savings.enrolments', 'audit.audit_events'],
  },
  'savings.record_collection': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '14:NKU', '16:S', '17:S', '+15', '+17'],
    writes: [
      'ledger.journal_entries',
      'ledger.journal_lines',
      'ledger.balance_projection',
      'savings.collections',
      'audit.audit_events',
    ],
  },
  'savings.cancel_collection': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '8:S', '14:NKU', '16:S', '17:NKU', '+15'],
    writes: [
      'ledger.journal_entries',
      'ledger.journal_lines',
      'ledger.balance_projection',
      'savings.collections',
      'audit.audit_events',
    ],
  },
  'savings.approve_remittance': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '8:S', '14:NKU', '17:NKU', '17:NKU', '+17', '+15', '+17', '+15'],
    writes: [
      'ledger.journal_entries',
      'ledger.journal_lines',
      'ledger.balance_projection',
      'savings.enrolments',
      'savings.cycles',
      'savings.remittances',
      'savings.collections',
      'audit.audit_events',
    ],
  },
  'savings.move_savings': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '8:S', '14:NKU', '+15', '+17'],
    writes: [
      'ledger.journal_entries',
      'ledger.journal_lines',
      'ledger.balance_projection',
      'savings.movements',
      'audit.audit_events',
    ],
  },
  'savings.record_opening_balance': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '14:NKU', '+15', '+17'],
    writes: [
      'ledger.journal_entries',
      'ledger.journal_lines',
      'ledger.balance_projection',
      'savings.opening_balances',
      'audit.audit_events',
    ],
  },
  'savings.reverse_opening_balance': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '14:NKU', '17:NKU', '+15'],
    writes: [
      'ledger.journal_entries',
      'ledger.journal_lines',
      'ledger.balance_projection',
      'savings.opening_balances',
      'audit.audit_events',
    ],
  },
  'savings.set_target_goal': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '8:S', '16:NKU', '17:NKU', '+17'],
    writes: ['savings.target_goals', 'audit.audit_events'],
  },
  // ── P9: payments (plan §3) ──
  // The worker's functions (TA-11: no session, no actor): a lease claim takes nothing that waits (FOR NO KEY UPDATE SKIP
  // LOCKED); a record takes the projections it posts to (14), then its row (18), its contested inserts last (L3), and
  // posts through the …_locked core (P8). The business's command and the platform team's: the business (S), the actor —
  // the platform member's own membership (A1:S) for the platform team — then as above. The platform reads are
  // sensitive reads: the reader's membership, then the read event.
  'payments.request_wallets': {
    class: 'operation',
    planned: ['+18'],
    writes: ['payments.live_wallets'],
  },
  'payments.request_customer_wallets': {
    class: 'operation',
    planned: ['+18'],
    writes: ['payments.live_wallets'],
  },
  'payments.claim_wallets': {
    class: 'operation',
    planned: [],
    writes: ['payments.live_wallets'],
  },
  'payments.record_wallet_created': {
    class: 'operation',
    planned: ['18:NKU'],
    writes: ['payments.live_wallets', 'audit.audit_events'],
  },
  'payments.record_wallet_failed': {
    class: 'operation',
    planned: ['18:NKU'],
    writes: ['payments.live_wallets'],
  },
  'payments.store_event': {
    class: 'operation',
    planned: [],
    writes: ['payments.provider_events'],
  },
  'payments.claim_events': {
    class: 'operation',
    planned: [],
    writes: ['payments.provider_events'],
  },
  'payments.record_event': {
    class: 'operation',
    planned: ['14:NKU', '18:NKU', '18:W', '+15', '+18'],
    writes: [
      'ledger.journal_entries',
      'ledger.journal_lines',
      'ledger.balance_projection',
      'payments.provider_events',
      'payments.provider_transactions',
      'payments.receipts',
      'audit.audit_events',
    ],
  },
  'payments.create_order': {
    class: 'operation',
    planned: ['+18'],
    writes: ['payments.payment_orders'],
  },
  'payments.claim_orders': {
    class: 'operation',
    planned: [],
    writes: ['payments.payment_orders'],
  },
  'payments.record_order': {
    class: 'operation',
    planned: ['14:NKU', '18:NKU', '+15'],
    writes: [
      'ledger.journal_entries',
      'ledger.journal_lines',
      'ledger.balance_projection',
      'payments.payment_orders',
      'audit.audit_events',
    ],
  },
  // Option B: an event whose answer cannot be recorded, backed off with its finding (written by record_finding).
  'payments.refuse_event': {
    class: 'operation',
    planned: ['18:NKU', '18:W', '+18'],
    writes: ['payments.provider_events', 'payments.reconciliation_findings', 'audit.audit_events'],
  },
  'payments.record_finding': {
    class: 'operation',
    planned: ['18:W', '+18'],
    writes: ['payments.reconciliation_findings', 'audit.audit_events'],
  },
  'payments.classify_receipt': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '14:NKU', '18:NKU', '+15'],
    writes: [
      'ledger.journal_entries',
      'ledger.journal_lines',
      'ledger.balance_projection',
      'payments.receipts',
      'audit.audit_events',
    ],
  },
  'payments.platform_list_wallets': {
    class: 'operation',
    planned: ['A1:S'],
    writes: ['audit.audit_events'],
  },
  'payments.platform_list_unmatched': {
    class: 'operation',
    planned: ['A1:S'],
    writes: ['audit.audit_events'],
  },
  'payments.platform_list_findings': {
    class: 'operation',
    planned: ['A1:S'],
    writes: ['audit.audit_events'],
  },
  'payments.resolve_unmatched': {
    class: 'operation',
    planned: ['A1:S', '14:NKU', '18:NKU', '+15', '+18'],
    writes: [
      'ledger.journal_entries',
      'ledger.journal_lines',
      'ledger.balance_projection',
      'payments.provider_transactions',
      'payments.receipts',
      'audit.audit_events',
    ],
  },
  'payments.resolve_finding': {
    class: 'operation',
    planned: ['A1:S', '18:NKU'],
    writes: ['payments.reconciliation_findings', 'audit.audit_events'],
  },
  'payments.request_platform_wallet': {
    class: 'operation',
    planned: ['A1:S', '+18'],
    writes: ['payments.live_wallets', 'audit.audit_events'],
  },
  'payments.template_accounts': { class: 'reader' },
  'payments.reconcile_wallets': { class: 'reader' },
  'payments.merchant_wallet': { class: 'reader' },
  'payments.list_receipts': { class: 'reader' },
  // operator only: the containment switch (§11.1, P5.5 step 6) — its one row, then #39
  'util.set_authorization_containment': {
    class: 'operation',
    planned: ['0:NKU'],
    writes: ['util.authorization_containment', 'audit.audit_events'],
  },
  // operator only: a business's product switch
  'tenancy.set_product_access': {
    class: 'operation',
    planned: ['2:S', '9:W'],
    writes: ['tenancy.product_access', 'audit.audit_events'],
  },
  // ── the retention purge (P5.8 step (a), Part 2; plan §8.6, §7.2's purge rows): operator only ──
  // the helpers: constants and the canonical text, lock-free
  'audit.d9_retention': { class: 'reader' },
  'audit.purge_lease': { class: 'reader' },
  'audit.event_canonical_text': { class: 'reader' },
  // the table's own guard (L4): reads without locks, locks and writes nothing
  'audit.audit_events_guard': { class: 'trigger' },
  'audit.guard_pending_report_copy_destruction': { class: 'trigger' },
  'audit.reserve_purge_run': {
    class: 'operation',
    planned: ['0:W', '0:W', '0:W', '+0'],
    writes: [
      'audit.purge_reservation',
      'audit.purge_runs',
      'audit.purge_run_events',
      'audit.purge_run_pages',
    ],
  },
  'audit.renew_purge_run': { class: 'operation', planned: [], writes: ['audit.purge_reservation'] },
  'audit.release_purge_run': {
    class: 'operation',
    planned: ['0:W', '0:W', '0:W'],
    writes: [
      'audit.purge_reservation',
      'audit.purge_runs',
      'audit.purge_run_events',
      'audit.purge_run_pages',
    ],
  },
  'audit.purge_candidates': {
    class: 'operation',
    planned: ['0:NKU', '+0'],
    writes: [
      'audit.purge_reservation',
      'audit.purge_runs',
      'audit.purge_run_pages',
      'audit.purge_run_events',
    ],
  },
  'audit.purge_expired_events': {
    class: 'operation',
    planned: ['0:W', '11:W'],
    writes: ['audit.purge_reservation', 'audit.purge_run_pages', 'audit.audit_events'],
  },
  'audit.clear_expired_request_metadata': {
    class: 'operation',
    planned: [],
    writes: ['identity.one_time_tokens', 'identity.sessions', 'audit.audit_events'],
  },
  'audit.request_purge_report': {
    class: 'operation',
    planned: [],
    writes: ['audit.purge_report_requests', 'audit.audit_events'],
  },
  'audit.cancel_purge_report_request': {
    class: 'operation',
    planned: ['0:W', '0:W', '0:W', '0:W'],
    writes: [
      'audit.purge_report_requests',
      'audit.purge_reports',
      'audit.purge_run_events',
      'audit.purge_run_pages',
      'audit.audit_events',
    ],
  },
  'audit.begin_purge_export': {
    class: 'operation',
    planned: ['+0'],
    writes: ['audit.purge_reservation', 'audit.purge_exports'],
  },
  'audit.record_export_artifact': {
    class: 'operation',
    planned: ['0:W'],
    writes: ['audit.purge_reservation', 'audit.purge_exports'],
  },
  'audit.discard_purge_export': {
    class: 'operation',
    planned: ['0:W', '0:W', '0:W'],
    writes: [
      'audit.purge_reservation',
      'audit.purge_exports',
      'audit.purge_run_events',
      'audit.purge_run_pages',
      'audit.audit_events',
    ],
  },
  'audit.confirm_purge_report': {
    class: 'operation',
    planned: ['0:W', '+0'],
    writes: ['audit.purge_reservation', 'audit.purge_exports', 'audit.purge_reports', 'audit.audit_events'],
  },
  'audit.begin_report_handover': {
    class: 'operation',
    planned: ['0:NKU', '+0'],
    writes: ['audit.purge_report_handovers'],
  },
  'audit.record_handover_written': {
    class: 'operation',
    planned: ['0:W'],
    writes: ['audit.purge_report_handovers'],
  },
  'audit.record_report_handover': {
    class: 'operation',
    planned: ['0:NKU'],
    writes: ['audit.purge_report_handovers', 'audit.audit_events'],
  },
  'audit.record_handover_failed': {
    class: 'operation',
    planned: ['0:NKU'],
    writes: ['audit.purge_report_handovers', 'audit.audit_events'],
  },
  'audit.record_handover_abandoned': {
    class: 'operation',
    planned: ['0:NKU'],
    writes: ['audit.purge_report_handovers', 'audit.audit_events'],
  },
  'audit.record_report_delivery': {
    class: 'operation',
    planned: ['0:NKU', '0:W', '0:W', '0:W'],
    writes: [
      'audit.purge_reports',
      'audit.purge_report_requests',
      'audit.purge_run_events',
      'audit.purge_run_pages',
      'audit.audit_events',
    ],
  },
  'audit.record_report_copy_destroyed': {
    class: 'operation',
    planned: ['0:NKU'],
    writes: ['audit.purge_reports', 'audit.audit_events'],
  },
  'audit.record_report_lost': {
    class: 'operation',
    planned: ['0:NKU', '0:W', '0:W'],
    writes: ['audit.purge_reports', 'audit.purge_run_events', 'audit.purge_run_pages', 'audit.audit_events'],
  },
  // operator only (§7.4, rev 14)
  // the pilot's locked-out reset (docs/operations/SECOND_FACTOR_RESET.md), operator only: open challenges, the identity,
  // its factor and recovery codes, then its sessions
  'identity.reset_second_factor': {
    class: 'operation',
    planned: ['5:W', '6:NKU', '6:W', '6:W', '10:W'],
    writes: [
      'identity.mfa_challenges',
      'identity.recovery_codes',
      'identity.totp_credentials',
      'identity.sessions',
      'audit.audit_events',
    ],
  },
  'identity.bootstrap_super_admin': {
    class: 'operation',
    planned: ['6:NKU', '+6', '+1'],
    writes: ['identity.identities', 'identity.platform_memberships', 'audit.audit_events'],
  },
  // admission, inside accept_invitation and complete_account_setup: waits for nothing (L6, P5.5 step 2); records
  // each acceptance (#14, pattern A, P5.5 step 5)
  'tenancy.admit_invitation_locked': {
    class: 'locked',
    writes: ['tenancy.merchant_memberships', 'tenancy.invitations', 'audit.audit_events'],
  },

  // ── identity flows of the table: the categories each may wait for ──
  'identity.reset_password': {
    class: 'flow',
    categories: [5, 6, 10],
    writes: ['identity.one_time_tokens', 'identity.identities', 'identity.sessions'],
  },
  // the owned businesses first (finding at P5.5 step 1; §7.2 proposed row)
  'identity.verify_email': {
    class: 'flow',
    categories: [2, 5, 6],
    writes: ['identity.one_time_tokens', 'identity.identities', 'tenancy.merchants'],
  },
  'identity.change_password': {
    class: 'flow',
    categories: [6, 10],
    writes: ['identity.identities', 'identity.sessions'],
  },
  'identity.rotate_refresh_token': {
    class: 'flow',
    categories: [5, 10],
    writes: ['identity.refresh_tokens', 'identity.sessions'],
  },
  'identity.take_selection': {
    class: 'flow',
    categories: [5, 6],
    writes: ['identity.membership_selection_challenges'],
  },
  'identity.consume_mfa_challenge': {
    class: 'flow',
    categories: [5, 6],
    writes: ['identity.mfa_challenges'],
  },
  'identity.take_mfa_challenge_attempt': {
    class: 'flow',
    categories: [5, 6],
    writes: ['identity.mfa_challenges'],
  },
  'identity.take_second_factor_challenge': {
    class: 'flow',
    categories: [5, 6],
    writes: ['identity.mfa_challenges'],
  },
  'identity.consume_recovery_code': {
    class: 'flow',
    categories: [5, 6],
    writes: ['identity.recovery_codes'],
  },
  'identity.accept_totp_step': { class: 'flow', categories: [5, 6], writes: ['identity.totp_credentials'] },
  'identity.begin_totp_enrollment': {
    class: 'flow',
    categories: [5, 6],
    writes: ['identity.totp_credentials'],
  },
  'identity.confirm_totp_enrollment': {
    class: 'flow',
    categories: [5, 6],
    writes: ['identity.totp_credentials', 'identity.recovery_codes'],
  },

  // ── other identity functions: the category order and L1–L6 ──
  'identity.apply_new_password': { class: 'identity', writes: ['identity.identities', 'identity.sessions'] },
  'identity.consume_one_time_token': { class: 'identity', writes: ['identity.one_time_tokens'] },
  'identity.issue_one_time_token': { class: 'identity', writes: ['identity.one_time_tokens'] },
  'identity.create_session': { class: 'identity', writes: ['identity.sessions', 'identity.refresh_tokens'] },
  'identity.create_mfa_challenge': { class: 'identity', writes: ['identity.mfa_challenges'] },
  'identity.begin_merchant_second_factor': { class: 'identity', writes: ['identity.mfa_challenges'] },
  'identity.signup_merchant_owner': {
    class: 'identity',
    writes: [
      'identity.identities',
      'tenancy.merchants',
      'tenancy.merchant_memberships',
      'ledger.ledgers',
      'ledger.accounts',
      'ledger.balance_projection',
    ],
  },
  // P6: a ledger opened with its system accounts and their projections (at signup, and for the platform) — inserts
  // only, waiting for nothing
  'ledger.open_ledger': {
    class: 'identity',
    writes: ['ledger.ledgers', 'ledger.accounts', 'ledger.balance_projection'],
  },
  // P6, the posting core (TA-3–TA-5, TA-7): the lines' projections in one sorted acquisition (14), then the entry —
  // the contested insert — and its lines; the held projections updated; capital and income debits recorded
  'ledger.post_entry': {
    class: 'identity',
    writes: [
      'ledger.journal_entries',
      'ledger.journal_lines',
      'ledger.balance_projection',
      'audit.audit_events',
    ],
  },
  'ledger.post_reversal': {
    class: 'identity',
    writes: [
      'ledger.journal_entries',
      'ledger.journal_lines',
      'ledger.balance_projection',
      'audit.audit_events',
    ],
  },
  // P8 review (R2): the posting core without its acquisition — the lines' projections re-asserted NOWAIT (L6), so a
  // domain command that took them in its own footprint posts without waiting; the template and reversal forms post
  // through it
  'ledger.post_entry_locked': {
    class: 'locked',
    writes: [
      'ledger.journal_entries',
      'ledger.journal_lines',
      'ledger.balance_projection',
      'audit.audit_events',
    ],
  },
  'ledger.post_template_locked': {
    class: 'locked',
    writes: [
      'ledger.journal_entries',
      'ledger.journal_lines',
      'ledger.balance_projection',
      'audit.audit_events',
    ],
  },
  'ledger.post_reversal_locked': {
    class: 'locked',
    writes: [
      'ledger.journal_entries',
      'ledger.journal_lines',
      'ledger.balance_projection',
      'audit.audit_events',
    ],
  },
  'ledger.post_template': {
    class: 'identity',
    writes: [
      'ledger.journal_entries',
      'ledger.journal_lines',
      'ledger.balance_projection',
      'audit.audit_events',
    ],
  },
  // a sub-account opened before any posting uses it (TA-5): its contested inserts, waiting for nothing else
  'ledger.open_subaccount': { class: 'identity', writes: ['ledger.accounts', 'ledger.balance_projection'] },
  'identity.resolve_login_membership': {
    class: 'identity',
    writes: ['identity.membership_selection_challenges'],
  },
  'identity.rehash_password': { class: 'identity', writes: ['identity.identities'] },
  'identity.revoke_session': { class: 'identity', writes: ['identity.sessions'] },
  'identity.revoke_all_sessions': { class: 'identity', writes: ['identity.sessions'] },

  // ── the nested write-time re-check (P5.2; L6: NOWAIT only) ──
  'tenancy.assert_authority': { class: 'nested-check' },

  // ── lock helpers (P5.5 step 1) ──
  'identity.lock_platform_memberships': { class: 'helper' },
  'tenancy.lock_merchants': { class: 'helper' },
  'tenancy.lock_memberships': { class: 'helper' },
  'tenancy.lock_invitations': { class: 'helper' },
  'identity.lock_one_time_tokens': { class: 'helper' },
  'tenancy.lock_roles': { class: 'helper' },
  'tenancy.lock_branches': { class: 'helper' },
  'ledger.lock_projections': { class: 'helper' },
  'savings.lock_enrolments': { class: 'helper' },
  'savings.lock_collections': { class: 'helper' },

  // ── lock-free readers ──
  'identity.account_for_email': { class: 'reader' },
  'identity.active_membership': { class: 'reader' },
  'identity.credentials_for': { class: 'reader' },
  'identity.eligible_memberships': { class: 'reader' },
  'identity.login_identity': { class: 'reader' },
  'identity.mfa_credential': { class: 'reader' },
  'identity.permissions_of': { class: 'reader' },
  'identity.second_factor_confirmed': { class: 'reader' },
  'identity.second_factor_required': { class: 'reader' },
  'identity.selection_choices': { class: 'reader' },
  'identity.session_authority': { class: 'reader' },
  'identity.session_limits': { class: 'reader' },
  'identity.validate_session': { class: 'reader' },
  'tenancy.list_members': { class: 'reader' },
  // the B1 read functions (P5.5 step 4)
  'tenancy.list_branches': { class: 'reader' },
  'tenancy.list_invitations': { class: 'reader' },
  'tenancy.list_permission_catalog': { class: 'reader' },
  'tenancy.list_roles': { class: 'reader' },
  'tenancy.read_own_membership': { class: 'reader' },
  'tenancy.read_profile': { class: 'reader' },
  // the platform team (P5.7): B1 reader of platform.staff.manage
  'identity.list_platform_staff': { class: 'reader' },
  // the ledger's B1 reads (P6) and the operator's projection check
  'ledger.list_accounts': { class: 'reader' },
  'ledger.read_account': { class: 'reader' },
  'ledger.read_statement': { class: 'reader' },
  'ledger.statement_balances': { class: 'reader' },
  'ledger.read_entry': { class: 'reader' },
  'ledger.account_movements': { class: 'reader' },
  'ledger.first_open_month': { class: 'reader' },
  'ledger.read_periods': { class: 'reader' },
  'ledger.verify_projections': { class: 'reader' },
  // P7: the customer reads, the phone normalisation and P8's current-agent lookup
  'customers.normalise_phone': { class: 'reader' },
  'customers.list_customers': { class: 'reader' },
  'customers.branch_of': { class: 'reader' },
  'customers.list_assignments': { class: 'reader' },
  'customers.agent_customers': { class: 'reader' },
  'customers.read_self': { class: 'reader' },
  'customers.current_agent': { class: 'reader' },
  'customers.customer_result': { class: 'reader' },
  // P8: the savings reads and the commands' answers
  'savings.package_result': { class: 'reader' },
  'savings.opening_balance_result': { class: 'reader' },
  'savings.verify_opening_balances': { class: 'reader' },
  'savings.collection_result': { class: 'reader' },
  // ── P11: investments, first slice — as the loans, the investment rows are category 21 ──
  'investments.create_product': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '+21'],
    writes: ['investments.products', 'audit.audit_events'],
  },
  'investments.update_product': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '21:NKU'],
    writes: ['investments.products', 'audit.audit_events'],
  },
  'investments.submit_application': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '8:S', '16:S', '21:S', '+21'],
    writes: ['investments.applications', 'audit.audit_events'],
  },
  'investments.decide_application': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '8:S', '16:S', '21:NKU'],
    writes: ['investments.applications', 'audit.audit_events'],
  },
  'investments.cancel_application': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '8:S', '16:S', '21:NKU'],
    writes: ['investments.applications', 'audit.audit_events'],
  },
  'investments.product_result': { class: 'reader' },
  'investments.application_result': { class: 'reader' },
  'investments.list_products': { class: 'reader' },
  'investments.list_applications': { class: 'reader' },
  'investments.application_branch': { class: 'reader' },
  'savings.summary_of': { class: 'reader' },
  // ── P11: loans, first slice. The business, the actor, role and branch, the customer (16), then the loans rows (20).
  'loans.create_product': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '+20'],
    writes: ['loans.products', 'audit.audit_events'],
  },
  'loans.update_product': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '20:NKU'],
    writes: ['loans.products', 'audit.audit_events'],
  },
  'loans.submit_application': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '8:S', '16:S', '20:S', '+20'],
    writes: ['loans.applications', 'loans.application_installments', 'audit.audit_events'],
  },
  'loans.decide_application': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '8:S', '16:S', '20:NKU'],
    writes: ['loans.applications', 'audit.audit_events'],
  },
  'loans.cancel_application': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '8:S', '16:S', '20:NKU'],
    writes: ['loans.applications', 'audit.audit_events'],
  },
  // a loan's money: the claim (12) before the balances (14), the customer (16) and the loan (20)
  'loans.open_loan': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '8:S', '12:NKU', '16:S', '20:NKU', '+20'],
    writes: ['util.idempotency_records', 'loans.loans', 'audit.audit_events'],
  },
  'loans.cancel_loan': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '8:S', '12:NKU', '16:S', '20:NKU'],
    writes: ['util.idempotency_records', 'loans.loans', 'audit.audit_events'],
  },
  'loans.disburse': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '8:S', '12:NKU', '14:NKU', '16:S', '20:NKU', '+15', '+17', '+20'],
    writes: [
      'util.idempotency_records',
      'ledger.journal_entries',
      'ledger.journal_lines',
      'ledger.balance_projection',
      'loans.loans',
      'loans.installments',
      'savings.movements',
      'audit.audit_events',
    ],
  },
  'loans.request_disbursement_reversal': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '8:S', '12:NKU', '12:NKU', '16:S', '+12'],
    writes: ['util.idempotency_records', 'tenancy.confirmation_requests', 'audit.audit_events'],
  },
  'loans.confirm_disbursement_reversal': {
    class: 'operation',
    planned: [
      '2:S',
      'A3:S+NKU',
      '7:S',
      '8:S',
      '12:NKU',
      '12:NKU',
      '14:NKU',
      '16:S',
      '17:NKU',
      '17:NKU',
      '20:NKU',
      '+15',
    ],
    writes: [
      'util.idempotency_records',
      'tenancy.confirmation_requests',
      'ledger.journal_entries',
      'ledger.journal_lines',
      'ledger.balance_projection',
      'loans.loans',
      'savings.movements',
      'audit.audit_events',
    ],
  },
  // repayments: the loan (20) after the balances, the repayment's row inserted under it
  'loans.repay': {
    class: 'operation',
    planned: [
      '2:S',
      'A3:NKU',
      '7:S',
      '8:S',
      '12:NKU',
      '14:NKU',
      '16:S',
      '20:NKU',
      '20:NKU',
      '20:NKU',
      '+15',
      '+17',
      '+20',
    ],
    writes: [
      'util.idempotency_records',
      'ledger.journal_entries',
      'ledger.journal_lines',
      'ledger.balance_projection',
      'loans.repayments',
      'loans.loans',
      'loans.installments',
      'savings.movements',
      'audit.audit_events',
    ],
  },
  'loans.request_repayment_reversal': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '8:S', '12:NKU', '12:NKU', '16:S', '+12'],
    writes: ['util.idempotency_records', 'tenancy.confirmation_requests', 'audit.audit_events'],
  },
  'loans.confirm_repayment_reversal': {
    class: 'operation',
    planned: [
      '2:S',
      'A3:S+NKU',
      '7:S',
      '8:S',
      '12:NKU',
      '12:NKU',
      '14:NKU',
      '16:S',
      '17:NKU',
      '17:NKU',
      '20:NKU',
      '20:NKU',
      '20:NKU',
      '20:NKU',
      '+15',
    ],
    writes: [
      'util.idempotency_records',
      'tenancy.confirmation_requests',
      'ledger.journal_entries',
      'ledger.journal_lines',
      'ledger.balance_projection',
      'loans.repayments',
      'loans.loans',
      'loans.installments',
      'savings.movements',
      'audit.audit_events',
    ],
  },
  // default and its correction: the loan's row alone, nothing posts
  'loans.mark_defaulted': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '8:S', '12:NKU', '16:S', '20:NKU'],
    writes: ['util.idempotency_records', 'loans.loans', 'audit.audit_events'],
  },
  'loans.correct_default': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '8:S', '12:NKU', '16:S', '20:NKU'],
    writes: ['util.idempotency_records', 'loans.loans', 'audit.audit_events'],
  },
  'loans.request_write_off': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '8:S', '12:NKU', '12:NKU', '16:S', '+12'],
    writes: ['util.idempotency_records', 'tenancy.confirmation_requests', 'audit.audit_events'],
  },
  'loans.confirm_write_off': {
    class: 'operation',
    planned: ['2:S', 'A3:S+NKU', '7:S', '8:S', '12:NKU', '12:NKU', '14:NKU', '16:S', '20:NKU', '+15', '+20'],
    writes: [
      'util.idempotency_records',
      'tenancy.confirmation_requests',
      'ledger.journal_entries',
      'ledger.journal_lines',
      'ledger.balance_projection',
      'loans.write_offs',
      'loans.loans',
      'audit.audit_events',
    ],
  },
  'loans.request_write_off_reversal': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '8:S', '12:NKU', '12:NKU', '16:S', '+12'],
    writes: ['util.idempotency_records', 'tenancy.confirmation_requests', 'audit.audit_events'],
  },
  'loans.confirm_write_off_reversal': {
    class: 'operation',
    planned: [
      '2:S',
      'A3:S+NKU',
      '7:S',
      '8:S',
      '12:NKU',
      '12:NKU',
      '14:NKU',
      '16:S',
      '20:NKU',
      '20:NKU',
      '+15',
    ],
    writes: [
      'util.idempotency_records',
      'tenancy.confirmation_requests',
      'ledger.journal_entries',
      'ledger.journal_lines',
      'ledger.balance_projection',
      'loans.write_offs',
      'loans.loans',
      'audit.audit_events',
    ],
  },
  'loans.reaches_customer': { class: 'reader' },
  'loans.list_loans': { class: 'reader' },
  'loans.list_repayments': { class: 'reader' },
  'loans.loan_schedule': { class: 'reader' },
  'loans.list_reversal_requests': { class: 'reader' },
  'loans.loan_branch': { class: 'reader' },
  'loans.reversal_branch': { class: 'reader' },
  'loans.list_write_off_requests': { class: 'reader' },
  'loans.write_off_branch': { class: 'reader' },
  'loans.loan_default': { class: 'reader' },
  'loans.list_write_offs': { class: 'reader' },
  'loans.schedule': { class: 'reader' },
  'loans.product_result': { class: 'reader' },
  'loans.application_result': { class: 'reader' },
  'loans.list_products': { class: 'reader' },
  'loans.list_applications': { class: 'reader' },
  'loans.application_schedule': { class: 'reader' },
  'loans.application_branch': { class: 'reader' },
  'savings.customer_savings': { class: 'reader' },
  'savings.self_savings': { class: 'reader' },
  'savings.list_packages': { class: 'reader' },
  'savings.list_collections': { class: 'reader' },
  'savings.list_remittances': { class: 'reader' },
  'savings.list_movements': { class: 'reader' },
  'savings.list_opening_balances': { class: 'reader' },
  'savings.agent_collections': { class: 'reader' },
  'savings.self_collections': { class: 'reader' },
  'savings.collection_branch': { class: 'reader' },
  'util.current_merchant_id': { class: 'reader' },
  'util.uuid_v7': { class: 'reader' },
  'util.wat_date': { class: 'reader' },
  'util.wat_midnight': { class: 'reader' },

  // ── billing (P10): the actor (1), the businesses (2), then billing (19); nothing posts to the ledger ──
  'billing.create_price': {
    class: 'operation',
    planned: ['A1:S', '19:NKU', '+19'],
    writes: ['billing.plans', 'audit.audit_events'],
  },
  'billing.start_subscription': {
    class: 'operation',
    planned: ['A1:S', '2:S', '+19'],
    writes: ['billing.subscriptions', 'audit.audit_events'],
  },
  'billing.set_custom_price': {
    class: 'operation',
    planned: ['A1:S', '19:NKU'],
    writes: ['billing.custom_prices', 'audit.audit_events'],
  },
  'billing.issue_invoices': {
    class: 'operation',
    planned: ['A1:S', '2:S', '19:NKU', '+19'],
    writes: ['billing.invoices', 'billing.periods', 'billing.subscriptions', 'audit.audit_events'],
  },
  'billing.platform_list_subscriptions': {
    class: 'operation',
    planned: ['A1:S'],
    writes: ['audit.audit_events'],
  },
  'billing.platform_list_invoices': {
    class: 'operation',
    planned: ['A1:S'],
    writes: ['audit.audit_events'],
  },
  'billing.platform_list_unbilled': {
    class: 'operation',
    planned: ['A1:S'],
    writes: ['audit.audit_events'],
  },
  // payments: every command of a business queues on its subscription (19)
  'billing.submit_payment': {
    class: 'operation',
    planned: ['2:S', 'A3:NKU', '7:S', '19:NKU', '+19'],
    writes: ['billing.payments', 'audit.audit_events'],
  },
  'billing.record_payment': {
    class: 'operation',
    planned: ['A1:S', '2:S', '19:NKU', '+19'],
    writes: ['billing.payments', 'audit.audit_events'],
  },
  'billing.add_payment_locked': { class: 'locked', writes: ['billing.payments', 'audit.audit_events'] },
  'billing.decide_payment': {
    class: 'operation',
    // the payment and its invoice are updated under the subscription every payment command queues on
    planned: ['A1:S', '2:S', '19:NKU', '19:W', '19:W'],
    writes: [
      'billing.payments',
      'billing.invoices',
      'billing.subscriptions',
      'billing.standing_changes',
      'audit.audit_events',
    ],
  },
  // it passes over a held subscription rather than wait for it, so it waits for nothing
  'billing.restrict_overdue': {
    class: 'operation',
    planned: [],
    writes: ['billing.subscriptions', 'billing.standing_changes', 'audit.audit_events'],
  },
  'billing.platform_list_payments': {
    class: 'operation',
    planned: ['A1:S'],
    writes: ['audit.audit_events'],
  },
  'billing.merchant_payments': { class: 'reader' },
  'billing.platform_list_plans': { class: 'reader' },
  'billing.merchant_subscription': { class: 'reader' },
  'billing.merchant_invoices': { class: 'reader' },
  'billing.next_billing_date': { class: 'reader' },
  'billing.active_agents': { class: 'reader' },
  'billing.request_cancellation': {
    class: 'operation',
    planned: ['A1:S', '2:S', '19:NKU', '+19'],
    writes: ['billing.invoice_cancellations', 'audit.audit_events'],
  },
  'billing.decide_cancellation': {
    class: 'operation',
    // the request and its invoice are updated under the subscription every payment command queues on
    planned: ['A1:S', '2:S', '19:NKU', '19:W', '19:W'],
    writes: [
      'billing.invoice_cancellations',
      'billing.invoices',
      'billing.subscriptions',
      'billing.standing_changes',
      'audit.audit_events',
    ],
  },
  // one new subject a call: the event (27), then the record that it was queued; with nothing to queue, one delivery
  'billing.queue_next_notice': {
    class: 'operation',
    planned: ['27:NKU', '+27', '+19'],
    writes: [
      'jobs.subject_sequences',
      'jobs.dedupe_keys',
      'jobs.outbox_events',
      'billing.queued_notices',
      'billing.notice_deliveries',
    ],
  },
  'billing.record_notice_shown_locked': { class: 'locked', writes: ['billing.notice_deliveries'] },
  'billing.record_failure_locked': { class: 'locked', writes: ['billing.notice_deliveries'] },
  'billing.last_day_to_pay': { class: 'reader' },
  'billing.notice_state': { class: 'reader' },
  'billing.platform_list_notice_problems': {
    class: 'operation',
    planned: ['A1:S'],
    writes: ['audit.audit_events'],
  },
  // the subscription every payment command queues on, then the event it adds
  'billing.resend_notice': {
    class: 'operation',
    planned: ['A1:S', '2:S', '19:NKU', '27:NKU', '+27', '+19'],
    writes: [
      'jobs.subject_sequences',
      'jobs.dedupe_keys',
      'jobs.outbox_events',
      'billing.notice_resends',
      'audit.audit_events',
    ],
  },
  'billing.platform_list_cancellations': {
    class: 'operation',
    planned: ['A1:S'],
    writes: ['audit.audit_events'],
  },
  // the two records of a restoration, for a caller that holds the subscription
  'billing.record_restoration_locked': {
    class: 'locked',
    writes: ['billing.standing_changes', 'audit.audit_events'],
  },
  'billing.lock_subscriptions': { class: 'helper' },
  'billing.is_restricted': { class: 'reader' },

  // ── trigger functions (L4) ──
  'billing.protect_cancellation': { class: 'trigger' },
  'billing.protect_history': { class: 'trigger' },
  'billing.protect_invoice': { class: 'trigger' },
  'billing.protect_invoice_status': { class: 'trigger' },
  'billing.protect_payment': { class: 'trigger' },
  'audit.protect_event_catalog': { class: 'trigger' },
  'audit.validate_event': { class: 'trigger' },
  'identity.check_grantable_permission': { class: 'trigger' },
  'identity.protect_permission_catalog': { class: 'trigger' },
  'tenancy.merchant_keeps_one_owner': { class: 'trigger' },
  'util.reject_modification': { class: 'trigger' },
  // the ledger's P1 invariants: the commit-time balance check, lock-free
  'ledger.check_entry_balanced_trigger': { class: 'trigger' },
  'ledger.protect_posting_template': { class: 'trigger' },
  'ledger.assert_entry_balanced': { class: 'reader' },

  // ── a request path called in its own statement, never inside a transaction ──
  'util.rate_limit_hit': { class: 'standalone', writes: ['util.rate_limit_counters'] },
  // P6 (TA-6): a command's key is claimed, or released, in its own transaction
  'util.claim_idempotency': { class: 'standalone', writes: ['util.idempotency_records'] },
  'util.release_idempotency': { class: 'standalone', writes: ['util.idempotency_records'] },
  // P12: the outbox (categories 26, then 27; docs/architecture/P12_IMPLEMENTATION_PLAN.md §6.5, §12.1.2). Owner-only.
  'jobs.enqueue_event': {
    class: 'operation',
    planned: ['27:NKU', '+27'],
    writes: ['jobs.subject_sequences', 'jobs.dedupe_keys', 'jobs.outbox_events'],
  },
  'jobs.relay_state': {
    class: 'operation',
    planned: ['26:S'],
    writes: [],
  },
  'jobs.claim_events': {
    class: 'operation',
    planned: ['26:S'],
    writes: ['jobs.outbox_events'],
  },
  'jobs.complete_event': {
    class: 'operation',
    planned: ['26:S', '27:NKU'],
    writes: ['jobs.outbox_events'],
  },
  'jobs.retry_event': {
    class: 'operation',
    planned: ['26:S', '27:NKU'],
    writes: ['jobs.outbox_events'],
  },
  'jobs.purge_terminal': {
    class: 'operation',
    planned: ['26:S'],
    writes: ['jobs.outbox_events'],
  },
  'jobs.purge_dedupe_keys': {
    class: 'operation',
    planned: ['26:S'],
    writes: ['jobs.dedupe_keys'],
  },
  'jobs.assert_payload': { class: 'reader' },
  // P12: announcements and FAQs
  'support.publish_announcement': {
    class: 'operation',
    planned: ['A1:S', '+26'],
    writes: ['support.announcements', 'support.announcement_targets', 'audit.audit_events'],
  },
  'support.update_announcement': {
    class: 'operation',
    planned: ['A1:S', '26:NKU'],
    writes: ['support.announcements', 'audit.audit_events'],
  },
  'support.set_faq': {
    class: 'operation',
    planned: ['A1:S', '26:NKU', '+26'],
    writes: ['support.faqs', 'audit.audit_events'],
  },
  'support.fan_out_announcements': {
    class: 'operation',
    planned: ['26:S', '+28'],
    writes: ['notifications.notifications', 'support.announcements'],
  },
  // P12: what becomes of a finished ticket. Rows another transaction holds are skipped, so neither waits on one
  'support.close_resolved': {
    class: 'operation',
    planned: [],
    writes: ['support.tickets', 'audit.audit_events'],
  },
  'support.purge_closed': {
    class: 'operation',
    planned: [],
    writes: ['support.messages', 'support.tickets'],
  },
  'support.list_announcements': { class: 'reader' },
  'support.list_staff_announcements': { class: 'reader' },
  'support.list_faqs': { class: 'reader' },
  'support.count_purgeable': { class: 'reader' },
  // P12: support tickets (manifest S-01 to S-08): the actor's rows, the ticket (25), then the event (27)
  'support.open_ticket': {
    class: 'operation',
    planned: ['2:NKU', 'A3:NKU', '7:S', '27:NKU', '+27'],
    writes: [
      'support.tickets',
      'support.messages',
      'audit.audit_events',
      'jobs.subject_sequences',
      'jobs.dedupe_keys',
      'jobs.outbox_events',
    ],
  },
  'support.add_message': {
    class: 'operation',
    planned: ['2:NKU', 'A3:NKU', '7:S', '25:NKU', '27:NKU', '+27'],
    writes: [
      'support.tickets',
      'support.messages',
      'audit.audit_events',
      'jobs.subject_sequences',
      'jobs.dedupe_keys',
      'jobs.outbox_events',
    ],
  },
  'support.add_staff_message': {
    class: 'operation',
    planned: ['A1:S', '25:NKU', '27:NKU', '+27'],
    writes: [
      'support.tickets',
      'support.messages',
      'audit.audit_events',
      'jobs.subject_sequences',
      'jobs.dedupe_keys',
      'jobs.outbox_events',
    ],
  },
  'support.set_hold': {
    class: 'operation',
    planned: ['A1:S', '25:NKU'],
    writes: ['support.tickets', 'audit.audit_events'],
  },
  'support.set_status': {
    class: 'operation',
    planned: ['A1:S', '25:NKU', '27:NKU', '+27'],
    writes: [
      'support.tickets',
      'audit.audit_events',
      'jobs.subject_sequences',
      'jobs.dedupe_keys',
      'jobs.outbox_events',
    ],
  },
  'support.list_staff_tickets': {
    class: 'operation',
    planned: ['A1:S'],
    writes: ['audit.audit_events'],
  },
  'support.get_staff_ticket': {
    class: 'operation',
    planned: ['A1:S'],
    writes: ['audit.audit_events'],
  },
  'support.list_tickets': { class: 'reader' },
  'support.get_ticket': { class: 'reader' },
  'notifications.purge_old': { class: 'operation', planned: [], writes: ['notifications.notifications'] },
  // P12: a person's own notices (category 28), by their session alone
  'notifications.list_notifications': { class: 'reader' },
  'notifications.unread_count': { class: 'reader' },
  'notifications.mark_read': {
    class: 'operation',
    planned: ['28:W'],
    writes: ['notifications.notifications'],
  },
  'notifications.mark_all_read': { class: 'operation', planned: [], writes: ['notifications.notifications'] },
  // P12: the relay's dispatch (26, the event at 27, then the notices at 28)
  'jobs.record_event_dispatched': {
    class: 'operation',
    planned: ['26:S', '27:NKU', '+28', '+19'],
    writes: ['notifications.notifications', 'billing.notice_deliveries', 'jobs.outbox_events'],
  },
  // P12: the scheduler and the relay's hold and release (category 26, then what the task takes)
  'jobs.relay_hold': {
    class: 'operation',
    planned: ['26:NKU'],
    writes: ['jobs.relay_state'],
  },
  'jobs.relay_release': {
    class: 'operation',
    planned: ['26:NKU'],
    writes: ['jobs.relay_state'],
  },
  'jobs.claim_schedule': {
    class: 'operation',
    planned: [],
    writes: ['jobs.schedules'],
  },
  'jobs.run_scheduled_task': {
    class: 'operation',
    planned: ['26:NKU', '26:S', '26:S', '26:S', '26:S', '26:S', '+28'],
    writes: [
      'jobs.outbox_events',
      'jobs.dedupe_keys',
      'notifications.notifications',
      'support.announcements',
      'support.tickets',
      'support.messages',
      'billing.subscriptions',
      'billing.standing_changes',
      'audit.audit_events',
    ],
  },
  // P10: the notice sweep's own entry (the schedule row, then the event it adds)
  'jobs.run_notice_task': {
    class: 'operation',
    planned: ['26:NKU', '27:NKU', '+27', '+19'],
    writes: [
      'jobs.subject_sequences',
      'jobs.dedupe_keys',
      'jobs.outbox_events',
      'billing.queued_notices',
      'billing.notice_deliveries',
    ],
  },
  'jobs.record_schedule_run': {
    class: 'operation',
    planned: ['26:NKU'],
    writes: ['jobs.schedules'],
  },
  'jobs.purge_reminder_state': { class: 'reader' },
  // failed work made visible: the failure is written like a success; the report skips locked rows
  'jobs.record_schedule_failure': {
    class: 'operation',
    planned: ['26:NKU'],
    writes: ['jobs.schedules'],
  },
  'jobs.report_dead_events': {
    class: 'operation',
    planned: [],
    writes: ['jobs.outbox_events'],
  },
  // a dead event back in the queue: the reader's membership, the event's business, the relay's state, then the event
  'jobs.requeue_dead_event': {
    class: 'operation',
    planned: ['A1:S', '2:S', '26:S', '27:NKU'],
    writes: ['jobs.outbox_events', 'audit.audit_events'],
  },
  // the platform team's reads, each recorded under the reader's membership lock
  'jobs.list_dead_events': {
    class: 'operation',
    planned: ['A1:S'],
    writes: ['audit.audit_events'],
  },
  'jobs.list_scheduled_tasks': {
    class: 'operation',
    planned: ['A1:S'],
    writes: ['audit.audit_events'],
  },
};

/**
 * The baseline reconciliation (R34), as the guard reports it for the P4 definitions at 5d8904b
 * (test/fixtures/lock-baseline-5d8904b.json). L1 entries name the clause's line in the function body; the plan's table
 * names the migration line. Entries marked "P5.5 step 1" are the ones the guard found beyond the plan's table.
 */
export const BASELINE: readonly string[] = [
  // L1 lock mode — 8 functions, 10 clauses (every FOR UPDATE becomes FOR NO KEY UPDATE)
  'L1 identity.consume_one_time_token 11', // 20261003000200:85
  'L1 identity.rotate_refresh_token 16', // 20261013000100:38
  'L1 identity.rotate_refresh_token 21', // 20261013000100:43
  'L1 identity.take_selection 7', // 20261009000200:117
  'L1 tenancy.set_merchant_status 30', // 20261009000100:118
  'L1 tenancy.update_membership 26', // 20261011000200:71
  'L1 tenancy.transfer_ownership 21', // 20261011000300:47
  'L1 tenancy.transfer_ownership 30', // 20261011000300:56
  'L1 tenancy.admit_invitation 17', // 20261012000100:113
  'L1 tenancy.revoke_invitation 19', // 20261012000100:271
  // category order — the plan's three, and email verification (P5.5 step 1)
  'order tenancy.set_merchant_status',
  'order tenancy.issue_invitation',
  'order identity.complete_account_setup',
  'order identity.verify_email',
  // planned footprint and authority — the plan's eight, and email verification (P5.5 step 1)
  'footprint tenancy.update_membership',
  'footprint tenancy.issue_invitation',
  'footprint tenancy.revoke_invitation',
  'footprint tenancy.set_merchant_status',
  'footprint tenancy.transfer_ownership',
  'footprint tenancy.admit_invitation',
  'footprint identity.complete_account_setup',
  'footprint identity.bootstrap_super_admin',
  'footprint identity.verify_email',
  // L3 — a wait after a contested insert (P5.5 step 1)
  'L3 tenancy.issue_invitation',
  'L3 identity.complete_account_setup',
];

/**
 * The merchant-scoped definer reads (R19; P5 plan §8.5; the reviewer's condition for P5.8): each takes a merchant
 * session, and the merchant-scope guard (merchantScopeFindings) requires every tenant table it reads to be filtered by
 * the business that session gives. Every reader or sensitive read that reads a tenant table — whatever its parameters
 * are called — is listed here, in MERCHANT_SCOPE_EXEMPT or in MERCHANT_SCOPE_INTERNAL: a new one cannot escape the
 * check by not being listed, nor by naming its session parameter otherwise (the P5.8 hold-point review).
 */
export const MERCHANT_SCOPED_READS: readonly string[] = [
  'support.list_announcements',
  'support.get_ticket',
  'support.list_tickets',
  'audit.read_merchant_events',
  'billing.merchant_invoices',
  'billing.merchant_payments',
  'billing.merchant_subscription',
  'customers.agent_customers',
  'customers.branch_of',
  'customers.list_assignments',
  'customers.list_customers',
  'customers.read_self',
  'identity.session_authority',
  'ledger.account_movements',
  'ledger.read_periods',
  'tenancy.list_confirmations',
  'ledger.list_accounts',
  'ledger.read_account',
  'ledger.read_entry',
  'ledger.read_statement',
  'investments.application_branch',
  'investments.list_applications',
  'investments.list_products',
  'ledger.statement_balances',
  'loans.application_branch',
  'loans.application_schedule',
  'loans.list_applications',
  'loans.list_loans',
  'loans.list_repayments',
  'loans.loan_schedule',
  'loans.loan_branch',
  'loans.reversal_branch',
  'loans.list_reversal_requests',
  'loans.list_write_off_requests',
  'loans.write_off_branch',
  'loans.loan_default',
  'loans.list_write_offs',
  'loans.list_products',
  'payments.list_receipts',
  'payments.merchant_wallet',
  'savings.agent_collections',
  'savings.collection_branch',
  'savings.customer_savings',
  'savings.list_collections',
  'savings.list_movements',
  'savings.list_opening_balances',
  'savings.list_packages',
  'savings.list_remittances',
  'savings.self_collections',
  'savings.self_savings',
  'tenancy.list_branches',
  'tenancy.list_invitations',
  'tenancy.list_members',
  'tenancy.list_roles',
  'tenancy.read_own_membership',
  'tenancy.read_profile',
];

/** Readers with a session that read a tenant table without a session-derived business filter, each with its reason. */
export const MERCHANT_SCOPE_EXEMPT: Readonly<Record<string, string>> = {
  'support.count_purgeable':
    'a platform read, cross-tenant by design: platform.support.read; counts that name no business or ticket (P12)',
  'support.list_staff_tickets':
    'a platform read, cross-tenant by design: platform.support.read under the reader’s lock, and recorded (P12)',
  'jobs.list_dead_events':
    'a platform read, cross-tenant by design: platform.jobs.read under the reader’s lock, and recorded (P12)',
  'support.get_staff_ticket':
    'a platform read of one ticket of any business: platform.support.read under the reader’s lock, and recorded (P12)',
  'billing.platform_list_subscriptions':
    'a platform read, cross-tenant by design: platform.billing.read under the reader’s lock, and recorded (P10)',
  'billing.platform_list_invoices':
    'a platform read, cross-tenant by design: platform.billing.read under the reader’s lock, and recorded (P10)',
  'billing.platform_list_unbilled':
    'a platform read, cross-tenant by design: platform.billing.read under the reader’s lock, and recorded (P10)',
  'billing.platform_list_payments':
    'a platform read, cross-tenant by design: platform.billing.read under the reader’s lock, and recorded (P10)',
  'billing.platform_list_cancellations':
    'a platform read, cross-tenant by design: platform.billing.read under the reader’s lock, and recorded (P10)',
  'billing.platform_list_notice_problems':
    'a platform read, cross-tenant by design: platform.billing.read under the reader’s lock, and recorded (P10)',
  'notifications.list_notifications':
    'a person’s own notices: joined to the session’s identity, audience and business (none for platform staff, so IS NOT DISTINCT FROM); notification-reads.test.ts shows another business’s session sees none',
  'notifications.unread_count': 'the count of the same rows as list_notifications, joined the same way',
  'identity.validate_session':
    'the session resolution itself: it derives the business from the session row, for every audience',
  'tenancy.platform_list_merchants':
    'a platform read, cross-tenant by design: platform.merchants.read under the reader’s lock, and recorded (P5.7)',
  'tenancy.platform_list_merchant_members':
    'a platform read, cross-tenant by design: platform.merchants.read under the reader’s lock, and recorded (P5.7)',
  'audit.read_platform_events':
    'a platform read, cross-tenant by design: platform.audit.read under the reader’s lock, and recorded (P5.8)',
  'payments.platform_list_wallets':
    'a platform read, cross-tenant by design: platform.payments.read under the reader’s lock, and recorded (P9)',
  'payments.platform_list_unmatched':
    'a platform read, cross-tenant by design: platform.payments.read under the reader’s lock, and recorded (P9)',
  'payments.platform_list_findings':
    'a platform read, cross-tenant by design: platform.payments.read under the reader’s lock, and recorded (P9)',
  'payments.reconcile_wallets':
    'the worker’s reconciliation (TA-11, P9): every active wallet with its books balance, cross-tenant by design; it takes no session and returns no personal detail',
};

/**
 * Readers of a tenant table that take no session and that no application role may execute (the guard checks it):
 * building blocks of the resolvers and the login flows, called only by definer functions with an identity or a
 * membership those have already resolved.
 */
export const MERCHANT_SCOPE_INTERNAL: Readonly<Record<string, string>> = {
  'audit.event_canonical_text':
    'canonicalizes a caller-supplied audit row for the operator export; it reads no table and takes no session',
  'identity.active_membership':
    'the session, MFA and refresh flows’ check of a membership the identity already holds',
  'identity.eligible_memberships': 'the login flow’s list of the memberships an identity may choose from',
  'identity.permissions_of':
    'the permissions of a membership session_authority or assert_authority has already resolved from the session',
  'identity.second_factor_required':
    'whether a membership must sign in with a second factor; called by the session and sign-in definer functions with a membership they already hold',
  'ledger.first_open_month':
    'the month to close next, of a ledger ledger.read_periods or ledger.close_period took from the session’s business',
  'loans.reaches_customer':
    'whether a member of the business a loan command took from the session reaches a customer’s branch',
  'tenancy.is_owner':
    'whether a membership a command already holds or a confirmation names is the owner’s: by membership id',
  'tenancy.member_permissions':
    'the permissions of a membership of the business a second-person command took from the session or its request',
  'tenancy.reaches_branch':
    'the one reach rule: whether a member’s branch reaches another, for ids a definer command already holds',
  'tenancy.confirmation_branch':
    'where the subject of a request, already tied to the business a command took from the session, is now',
  'tenancy.member_may':
    'whether a member a second-person command took from its business may act for a branch: by membership id',
  'tenancy.two_people_exist':
    'whether the business a second-person command took from the session has two people who may ask and confirm',
  'ledger.verify_projections':
    'the operator’s nightly check of every projection against its lines (§3.4, P12): all businesses by design',
  'customers.customer_result':
    'a customer command’s answer: the customer the command holds and wrote, returned by that definer command',
  'customers.current_agent':
    'P8’s check that an agent records collections only for their own customers (D1): called by its definer functions',
  'payments.template_accounts':
    'the accounts a posting template posts to, for payments.record_order to lock before it posts (P8-3)',
  'investments.application_result':
    'an application command’s answer: the application the command holds and wrote, returned by that definer command',
  'investments.product_result':
    'a product command’s answer: the product the command holds and wrote, returned by that definer command',
  'loans.application_result':
    'an application command’s answer: the application the command holds and wrote, returned by that definer command',
  'loans.product_result':
    'a product command’s answer: the product the command holds and wrote, returned by that definer command',
  'savings.opening_balance_result':
    'an opening balance command’s answer: the row the command holds and wrote, returned by that definer command',
  'savings.verify_opening_balances':
    'the operator’s check of every business’s standing openings against what was posted to 3200: all businesses by design',
  'savings.package_result':
    'a package command’s answer: the package the command holds and wrote, returned by that definer command',
  'savings.collection_result':
    'a collection command’s answer: the collection the command holds and wrote, returned by that definer command',
  'savings.summary_of':
    'a customer’s savings summary, called by the savings reads once they have resolved the customer from the session',
  'billing.is_restricted':
    'whether one business is restricted, asked for the business already resolved from a session',
  'billing.last_day_to_pay':
    'the last day to pay one invoice, asked for an invoice the caller has already chosen: the billing reads and sweeps',
  'billing.notice_state':
    'what became of one invoice’s notice, asked by the team’s invoice list for a row it is returning',
  'billing.active_agents':
    'the billable agents of one business at a billing date (BR-10.6a), called only by billing.issue_invoices for the business it holds',
  'ledger.assert_entry_balanced':
    'the commit-time balance check of one entry (P1), called by its constraint trigger with the entry being written',
};

/**
 * The designated sensitive-read functions (P5 plan §8.1 #33–#36, R16, R18): each read pair has exactly one writer, the
 * function that checks the reader's authority under its locks and returns the rows in the same transaction. Read by
 * the API's writer guard (a read pair written anywhere else is rejected) and its transaction classes (T4: one call of
 * one of these functions).
 */
export const SENSITIVE_READS: Readonly<Record<string, string>> = {
  'platform.support_queue_read/success': 'support.list_staff_tickets',
  'platform.dead_events_read/success': 'jobs.list_dead_events',
  'platform.scheduled_tasks_read/success': 'jobs.list_scheduled_tasks',
  'platform.support_ticket_read/success': 'support.get_staff_ticket',
  'platform.grant_catalogue_read/success': 'identity.read_platform_grant_catalogue',
  'platform.merchant_list_read/success': 'tenancy.platform_list_merchants',
  'platform.merchant_members_read/success': 'tenancy.platform_list_merchant_members',
  'merchant.audit_read/success': 'audit.read_merchant_events',
  'platform.audit_read/success': 'audit.read_platform_events',
  'platform.wallets_read/success': 'payments.platform_list_wallets',
  'platform.unmatched_read/success': 'payments.platform_list_unmatched',
  'platform.findings_read/success': 'payments.platform_list_findings',
  'platform.billing_subscriptions_read/success': 'billing.platform_list_subscriptions',
  'platform.billing_invoices_read/success': 'billing.platform_list_invoices',
  'platform.billing_unbilled_read/success': 'billing.platform_list_unbilled',
  'platform.billing_payments_read/success': 'billing.platform_list_payments',
  'platform.billing_cancellations_read/success': 'billing.platform_list_cancellations',
  'platform.billing_notices_read/success': 'billing.platform_list_notice_problems',
};

/**
 * The nested-writer table (R27): the one T2 flow allowed to reach pattern-A audit inserts inside its definer call.
 * Account setup's transaction (PasswordService.completeSetup) calls identity.complete_account_setup, which admits each
 * pending invitation through tenancy.admit_invitation_locked, writing one #14 per admission (0..n per transaction).
 * Read by the repository-transaction classifier (apps/api/test/locks), the writer guard and the coverage guard.
 */
export const NESTED_WRITERS: readonly { flow: string; fn: string; pair: string }[] = [
  {
    flow: 'PasswordService.completeSetup',
    fn: 'tenancy.admit_invitation_locked',
    pair: 'auth.invitation_accepted/success',
  },
];

/**
 * The classes the baseline reconciliation was made under (the P4 definitions at 5d8904b, the plan's rows as at
 * revision 41): tenancy.admit_invitation existed (replaced by its …_locked inner function), and verify_email's row was
 * "5 → 6". The baseline control uses these, so it keeps reporting exactly BASELINE as the live classes move on.
 */
export const BASELINE_CLASSES: Readonly<Record<string, FnClass>> = {
  ...CLASSES,
  'tenancy.admit_invitation': { class: 'retired', replacedBy: 'tenancy.admit_invitation_locked' },
  'identity.verify_email': {
    class: 'flow',
    categories: [5, 6],
    writes: ['identity.one_time_tokens', 'identity.identities', 'tenancy.merchants'],
  },
};

/** The resolver: the one place a membership kind or platform role decides authority (identity.permissions_of). */
export const RESOLVER: ReadonlySet<string> = new Set(['identity.permissions_of']);

/**
 * The SQL authority guard's explicit list (P5 plan §10 P5.5): every comparison of a kind or role with a literal that
 * is a **data rule** — it names the kind or role of a target or of stored rows, never the caller's authority — or the
 * one **visibility rule** the owner tied to a role itself (D9, F3: the address and device in the platform's record are
 * the super admin's alone, whatever a staff member's grants; the read itself is still granted by the resolver). Each
 * entry occurs exactly as often as listed; any other literal fails the guard, and so does an entry that stops
 * occurring (the list stays exact).
 */
export const AUTHORITY_DATA_RULES: readonly string[] = [
  // audience eligibility by kind (sign-in, selection, every session check)
  "identity.active_membership: mm.kind = 'agent'",
  "identity.active_membership: mm.kind in ('owner', 'staff')",
  "identity.eligible_memberships: mm.kind = 'agent'",
  "identity.eligible_memberships: mm.kind in ('owner', 'staff')",
  // platform staff (P5.7): the label a new member is given, never super_admin; and the super admin is not staff —
  // neither managed by the staff functions nor listed with the team
  "identity.create_platform_staff: p_role not in ('support', 'verification', 'finance')",
  "identity.set_platform_staff_status: v_target.role = 'super_admin'",
  "identity.set_platform_grants: v_target.role = 'super_admin'",
  "identity.edit_platform_grants: v_target.role = 'super_admin'",
  "identity.list_platform_staff: pm.role <> 'super_admin'",
  // the platform's record (#34, P5.8): the address and device shown to the super admin only (D9, F3) — after
  // tenancy.assert_authority has granted platform.audit.read
  "audit.read_platform_events: pm.role = 'super_admin'",
  // the bootstrap creates the super admin (operator only; §7.4)
  "identity.bootstrap_super_admin: pm.role = 'super_admin'",
  // the businesses an identity owns, activated by its email verification (BR-2.2; added at P5.5 step 2)
  "identity.verify_email: mm.kind = 'owner'",
  "identity.verify_email: mm.kind = 'owner'",
  // the business's owner, whose verification decides where a reactivation lands (BR-2.2)
  "tenancy.set_merchant_status: mm.kind = 'owner'",
  // the owner may confirm their own request when nobody else can (SECOND_PERSON_RULE.md)
  "tenancy.is_owner: mm.kind = 'owner'",
  // the one-owner invariant
  "tenancy.merchant_keeps_one_owner: kind = 'owner'",
  // the invited kind
  "tenancy.issue_invitation: p_kind = 'agent'",
  "tenancy.issue_invitation: p_kind = 'staff'",
  "tenancy.issue_invitation: p_kind = 'staff'",
  "tenancy.issue_invitation: p_kind not in ('staff', 'agent')",
  "tenancy.admit_invitation_locked: v_inv.kind = 'staff'",
  // owner protection, and assignment only to staff
  "tenancy.update_membership: v_target.kind = 'owner'",
  "tenancy.update_membership: v_target.kind <> 'staff'",
  // transfer's demotion and promotion: the former owner, the new owner (a staff member), and the two updates
  "tenancy.transfer_ownership: mm.kind = 'owner'",
  "tenancy.transfer_ownership: mm.kind = 'owner'",
  "tenancy.transfer_ownership: mm.kind = 'staff'",
  "tenancy.transfer_ownership: kind = 'staff'",
  "tenancy.transfer_ownership: kind = 'owner'",
  // P6: an agent's sub-account (cash with agents, 1210) belongs to an agent membership of the business — a subject
  // check, not authority
  "ledger.open_subaccount: m.kind = 'agent'",
  // P7: the agent a customer is given is an agent membership of the business (a subject check, not authority); an
  // agent's own endpoints act for the agent only (P7-6)
  "customers.agent_create_customer: v.kind = 'agent'",
  "customers.agent_customers: s.kind = 'agent'",
  "customers.assign_agent: mm.kind = 'agent'",
  "customers.create_customer: mm.kind = 'agent'",
  // P8: a remittance is an agent's (a subject check, not authority)
  "savings.approve_remittance: mm.kind = 'agent'",
  // P10: the agents a business is billed for, and the owner whose confirmed email starts its trial (subject checks)
  "billing.active_agents: mm.kind = 'agent'",
  "billing.start_subscription: mm.kind = 'owner'",
  // P10: whom the subscription notice is for, and whether it was shown to them (subject checks, not authority)
  "billing.notice_state: mm.kind = 'owner'",
  "billing.platform_list_notice_problems: mm.kind = 'owner'",
  "billing.queue_next_notice: mm.kind = 'owner'",
  "billing.resend_notice: mm.kind = 'owner'",
  "billing.record_notice_shown_locked: mm.kind = 'owner'",
];
