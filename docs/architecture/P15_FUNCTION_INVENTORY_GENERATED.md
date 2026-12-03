# Generated function inventory (P1 to P9)

**Generated, not hand-written.** Source: the `EXPECTED` map of `packages/db/test/function-grants.test.ts` on `feat/p9-paystack` at `ff472ea989169bbe43d9641c2219a6de79e50f47` [V]. CI run `47021788741` on that commit passed [V], and that test file asserts, against the migrated database: every function in a module schema is listed with exactly its grantees; effective `EXECUTE` (membership and PUBLIC included) matches the list; every function is owned by `alphakolect_migrator`; and every `SECURITY DEFINER` function pins `search_path`. **This branch does not contain that commit** (the file was read with `git show`). It was produced by a throwaway script that parses the map and refuses to finish if any listed entry is not parsed; the script is not committed (documents only).

**What it covers:** the functions that exist in the migrations at that commit. **What it does not:** any function of P10 to P12 (not migrated yet: matrix §4A.5 to §4A.11), table, column or sequence privileges, and the roles that do not exist yet. When the payments or any other migration changes, this file is regenerated and the diff reviewed.

**Totals:** 193 functions. By grantee: alphakolect_app 109; alphakolect_worker 11; owner only 73. By schema: audit 29, customers 17, identity 42, ledger 23, payments 24, savings 22, tenancy 29, util 7.

`owner only` means no login role holds EXECUTE.

```psv
function(identity_args)|login_role_grantees
audit.audit_events_guard()|owner only
audit.begin_purge_export(uuid, timestamp with time zone, text, text, text)|owner only
audit.begin_report_handover(uuid, text)|owner only
audit.cancel_purge_report_request(uuid, text)|owner only
audit.clear_expired_request_metadata(timestamp with time zone, integer)|owner only
audit.confirm_purge_report(uuid, timestamp with time zone, integer, integer, text, text, text)|owner only
audit.d9_retention()|owner only
audit.discard_purge_export(uuid, text, text)|owner only
audit.event_canonical_text(audit.audit_events)|owner only
audit.guard_pending_report_copy_destruction()|owner only
audit.protect_event_catalog()|owner only
audit.purge_candidates(uuid, timestamp with time zone, integer, integer)|owner only
audit.purge_expired_events(uuid, timestamp with time zone, integer)|owner only
audit.purge_lease()|owner only
audit.read_merchant_events(uuid, timestamp with time zone, timestamp with time zone, integer, timestamp with time zone, uuid, uuid, text, text, text)|alphakolect_app
audit.read_platform_events(uuid, timestamp with time zone, timestamp with time zone, integer, timestamp with time zone, uuid, uuid, uuid, text, text, text, text)|alphakolect_app
audit.record_export_artifact(uuid, timestamp with time zone)|owner only
audit.record_handover_abandoned(uuid, text)|owner only
audit.record_handover_failed(uuid, text)|owner only
audit.record_handover_written(uuid, text)|owner only
audit.record_report_copy_destroyed(uuid, text, text)|owner only
audit.record_report_delivery(uuid, uuid, text, text)|owner only
audit.record_report_handover(uuid, text, boolean, text)|owner only
audit.record_report_lost(uuid, text, text)|owner only
audit.release_purge_run(uuid, boolean)|owner only
audit.renew_purge_run(uuid, timestamp with time zone)|owner only
audit.request_purge_report(text)|owner only
audit.reserve_purge_run(timestamp with time zone)|owner only
audit.validate_event()|owner only
customers.accept_app_invitation(text, uuid, text, text, text, text)|alphakolect_app
customers.agent_create_customer(uuid, uuid, text, text, text, text, text, text, text, text)|alphakolect_app
customers.agent_customers(uuid, uuid, text, integer, timestamp with time zone, uuid)|alphakolect_app
customers.anonymise_customer(uuid, uuid, text, text, text)|alphakolect_app
customers.assign_agent(uuid, uuid, uuid, text, text, text)|alphakolect_app
customers.branch_of(uuid, uuid)|alphakolect_app
customers.create_customer(uuid, uuid, text, text, text, text, text, uuid, text, text, text)|alphakolect_app
customers.current_agent(uuid, uuid)|owner only
customers.customer_result(text, uuid)|owner only
customers.insert_customer_locked(uuid, uuid, text, text, text, text, text, uuid, uuid, uuid, text, text, text, text)|owner only
customers.issue_app_invitation(uuid, uuid, text, integer, text, text, text)|alphakolect_app
customers.list_assignments(uuid, uuid)|alphakolect_app
customers.list_customers(uuid, uuid, text, uuid, text, integer, timestamp with time zone, uuid)|alphakolect_app
customers.normalise_phone(text)|owner only
customers.read_self(uuid)|alphakolect_app
customers.set_customer_status(uuid, uuid, text, text, text, text)|alphakolect_app
customers.update_customer(uuid, uuid, jsonb, text, text, text)|alphakolect_app
identity.accept_totp_step(uuid, bigint)|alphakolect_app
identity.account_for_email(text)|alphakolect_app
identity.active_membership(uuid, text, uuid)|owner only
identity.apply_new_password(uuid, text, text)|owner only
identity.begin_totp_enrollment(uuid, bytea, text)|alphakolect_app
identity.bootstrap_super_admin(text, boolean)|owner only
identity.change_password(uuid, text)|alphakolect_app
identity.check_grantable_permission()|owner only
identity.complete_account_setup(text, text, text, text, text)|alphakolect_app
identity.confirm_totp_enrollment(uuid, bigint, text[])|alphakolect_app
identity.consume_mfa_challenge(text)|alphakolect_app
identity.consume_one_time_token(text, text)|owner only
identity.consume_recovery_code(uuid, text)|alphakolect_app
identity.create_mfa_challenge(uuid, uuid, text)|alphakolect_app
identity.create_platform_staff(uuid, text, text, text, integer, text, text, text)|alphakolect_app
identity.create_session(uuid, text, uuid, text, text, integer, integer, text, text)|alphakolect_app
identity.credentials_for(uuid)|alphakolect_app
identity.eligible_memberships(uuid, text)|owner only
identity.issue_one_time_token(uuid, text, text, integer, text)|alphakolect_app
identity.list_platform_staff(uuid, uuid, integer, timestamp with time zone, uuid)|alphakolect_app
identity.lock_one_time_tokens(uuid[], uuid[])|owner only
identity.lock_platform_memberships(uuid[], uuid[])|owner only
identity.login_identity(text)|alphakolect_app
identity.mfa_credential(uuid)|alphakolect_app
identity.permissions_of(text, text, text, uuid, uuid, uuid)|owner only
identity.protect_permission_catalog()|owner only
identity.rehash_password(uuid, text, text)|alphakolect_app
identity.reset_password(text, text)|alphakolect_app
identity.resolve_login_membership(uuid, text, text)|alphakolect_app
identity.revoke_all_sessions(uuid, text)|alphakolect_app
identity.revoke_session(uuid, text)|alphakolect_app
identity.rotate_refresh_token(text, text, integer, text[])|alphakolect_app
identity.selection_choices(text)|alphakolect_app
identity.session_authority(uuid)|alphakolect_app
identity.session_limits(text, text)|owner only
identity.set_platform_grants(uuid, uuid, text[], text, text, text)|alphakolect_app
identity.set_platform_staff_status(uuid, uuid, text, text, text, text)|alphakolect_app
identity.signup_merchant_owner(text, text, text)|alphakolect_app
identity.take_mfa_challenge_attempt(text)|alphakolect_app
identity.take_selection(text, uuid)|alphakolect_app
identity.validate_session(uuid)|alphakolect_app
identity.verify_email(text)|alphakolect_app
ledger.account_movements(uuid, date, date)|alphakolect_app
ledger.assert_entry_balanced(uuid)|owner only
ledger.check_entry_balanced_trigger()|owner only
ledger.create_account(uuid, text, text, text, text, text, text)|alphakolect_app
ledger.list_accounts(uuid, boolean)|alphakolect_app
ledger.lock_projections(uuid[], uuid[])|owner only
ledger.open_ledger(text, uuid)|owner only
ledger.open_subaccount(uuid, text, text, uuid)|owner only
ledger.post_entry(uuid, text, text, date, text, text, text, jsonb, uuid, uuid, uuid, integer)|owner only
ledger.post_entry_locked(uuid, text, text, date, text, text, text, jsonb, uuid, uuid, uuid, integer)|owner only
ledger.post_manual_entry(uuid, text, text, date, text, jsonb, text, text, text)|alphakolect_app
ledger.post_reversal(uuid, uuid, text, date, text, uuid, uuid)|owner only
ledger.post_reversal_locked(uuid, uuid, text, date, text, uuid, uuid)|owner only
ledger.post_template(uuid, text, bigint, jsonb, text, date, text, text, text, uuid, uuid)|owner only
ledger.post_template_locked(uuid, text, bigint, jsonb, text, date, text, text, text, uuid, uuid)|owner only
ledger.protect_posting_template()|owner only
ledger.read_account(uuid, uuid)|alphakolect_app
ledger.read_entry(uuid, uuid)|alphakolect_app
ledger.read_statement(uuid, uuid, date, date, integer, date, uuid)|alphakolect_app
ledger.reverse_entry(uuid, uuid, text, text, text, text, text, text)|alphakolect_app
ledger.statement_balances(uuid, uuid, date, date)|alphakolect_app
ledger.update_account(uuid, uuid, text, text, text, text, text)|alphakolect_app
ledger.verify_projections()|owner only
payments.claim_events(integer, integer, text)|alphakolect_worker
payments.claim_orders(integer, integer, text)|alphakolect_worker
payments.claim_wallets(integer, integer, text)|alphakolect_worker
payments.classify_receipt(uuid, uuid, uuid, text, text, text, text)|alphakolect_app
payments.create_order(uuid, uuid, jsonb, bigint, text, text, uuid, text, jsonb)|owner only
payments.list_receipts(uuid, boolean, integer, timestamp with time zone, uuid)|alphakolect_app
payments.merchant_wallet(uuid)|alphakolect_app
payments.platform_list_findings(uuid, integer, boolean, timestamp with time zone, uuid, text, text, text)|alphakolect_app
payments.platform_list_unmatched(uuid, integer, timestamp with time zone, uuid, text, text, text)|alphakolect_app
payments.platform_list_wallets(uuid, integer, timestamp with time zone, uuid, text, text, text)|alphakolect_app
payments.reconcile_wallets()|alphakolect_worker
payments.record_event(uuid, uuid, boolean, text, text, bigint, bigint, bigint, text, text, timestamp with time zone, integer)|alphakolect_worker
payments.record_finding(text, uuid, bigint, bigint, uuid, text)|alphakolect_worker
payments.record_order(uuid, uuid, text, text, text, text)|alphakolect_worker
payments.record_wallet_created(uuid, uuid, text, text, text, text)|alphakolect_worker
payments.record_wallet_failed(uuid, uuid, text, integer)|alphakolect_worker
payments.refuse_event(uuid, uuid, text)|alphakolect_worker
payments.request_customer_wallets(text)|owner only
payments.request_platform_wallet(uuid, text, text, text, text)|alphakolect_app
payments.request_wallets(text)|alphakolect_worker
payments.resolve_finding(uuid, uuid, text, text, text, text)|alphakolect_app
payments.resolve_unmatched(uuid, uuid, text, uuid, text, text, text, text)|alphakolect_app
payments.store_event(text, jsonb, text, text)|alphakolect_app
payments.template_accounts(uuid, text, jsonb)|owner only
savings.agent_collections(uuid, text, integer, timestamp with time zone, uuid)|alphakolect_app
savings.approve_remittance(uuid, uuid, uuid[], bigint, text, text, text)|alphakolect_app
savings.cancel_collection(uuid, uuid, text, text, text, text)|alphakolect_app
savings.collection_branch(uuid, uuid)|alphakolect_app
savings.collection_result(text, uuid)|owner only
savings.create_package(uuid, text, text, bigint, text, integer, text, text, text)|alphakolect_app
savings.customer_savings(uuid, uuid)|alphakolect_app
savings.enrol_customer(uuid, uuid, uuid, text, text, text)|alphakolect_app
savings.list_collections(uuid, uuid, uuid, text, uuid, integer, timestamp with time zone, uuid)|alphakolect_app
savings.list_movements(uuid, uuid, integer, timestamp with time zone, uuid)|alphakolect_app
savings.list_packages(uuid, uuid, text)|alphakolect_app
savings.list_remittances(uuid, uuid, integer, timestamp with time zone, uuid)|alphakolect_app
savings.lock_collections(uuid[], uuid[])|owner only
savings.lock_enrolments(uuid[], uuid[])|owner only
savings.move_savings(uuid, uuid, text, bigint, text, text, text, text)|alphakolect_app
savings.package_result(text, uuid)|owner only
savings.record_collection(uuid, uuid, bigint, text, text, text, text)|alphakolect_app
savings.self_collections(uuid, integer, timestamp with time zone, uuid)|alphakolect_app
savings.self_savings(uuid)|alphakolect_app
savings.set_target_goal(uuid, uuid, bigint, date, text, text, text)|alphakolect_app
savings.summary_of(uuid, uuid)|owner only
savings.update_package(uuid, uuid, jsonb, text, text, text)|alphakolect_app
tenancy.accept_invitation(text, uuid, text, text, text)|alphakolect_app
tenancy.admit_invitation_locked(uuid, uuid, text, text, text, text)|owner only
tenancy.assert_authority(uuid, text)|owner only
tenancy.create_branch(uuid, text, text, text, text)|alphakolect_app
tenancy.create_role(uuid, text, text, text, text)|alphakolect_app
tenancy.issue_invitation(uuid, text, text, uuid, uuid, text, text, integer, text, text, text)|alphakolect_app
tenancy.list_branches(uuid, uuid)|alphakolect_app
tenancy.list_invitations(uuid, uuid, text, integer, timestamp with time zone, uuid)|alphakolect_app
tenancy.list_members(uuid, uuid, integer, timestamp with time zone, uuid)|alphakolect_app
tenancy.list_permission_catalog(uuid)|alphakolect_app
tenancy.list_roles(uuid, uuid)|alphakolect_app
tenancy.lock_branches(uuid[], uuid[])|owner only
tenancy.lock_invitations(uuid[], uuid[])|owner only
tenancy.lock_memberships(uuid[], uuid[])|owner only
tenancy.lock_merchants(uuid[], uuid[])|owner only
tenancy.lock_roles(uuid[], uuid[])|owner only
tenancy.merchant_keeps_one_owner()|owner only
tenancy.platform_list_merchant_members(uuid, uuid, integer, timestamp with time zone, uuid, text, text, text)|alphakolect_app
tenancy.platform_list_merchants(uuid, integer, timestamp with time zone, uuid, text, text, text)|alphakolect_app
tenancy.read_own_membership(uuid)|alphakolect_app
tenancy.read_profile(uuid)|alphakolect_app
tenancy.revoke_invitation(uuid, uuid, text, text, text)|alphakolect_app
tenancy.set_merchant_status(uuid, uuid, text, text, text, text, text)|alphakolect_app
tenancy.set_role_permissions(uuid, uuid, text[], text, text, text)|alphakolect_app
tenancy.transfer_ownership(uuid, uuid, uuid, uuid, boolean, text, text, text)|alphakolect_app
tenancy.update_branch(uuid, uuid, text, text, text, text, text)|alphakolect_app
tenancy.update_membership(uuid, uuid, text, uuid, uuid, text, text, text)|alphakolect_app
tenancy.update_profile(uuid, text, text, text, text)|alphakolect_app
tenancy.update_role(uuid, uuid, text, text, text, text, text)|alphakolect_app
util.claim_idempotency(uuid, text, text, text)|alphakolect_app
util.current_merchant_id()|alphakolect_app
util.rate_limit_hit(text, integer, integer)|alphakolect_app
util.reject_modification()|owner only
util.release_idempotency(uuid, text, text, text)|alphakolect_app
util.set_authorization_containment(boolean, boolean, text)|owner only
util.uuid_v7()|alphakolect_app
```
