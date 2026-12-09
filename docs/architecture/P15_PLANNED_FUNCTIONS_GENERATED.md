# Planned functions of P10 and P12 (generated)

**Generated, not hand-written**, by a throwaway script (not committed: documents only) that parses the two lanes' own function tables and stops if a row does not parse or the P12 role counts differ from the counts that file states. **Nothing here is built or granted.** Where this file and a hand-written row elsewhere in P15 differ, **this file governs**; where it differs from the owning lane's later commit, the lane governs and this file is regenerated.

| Source | Branch | Commit (last change of the file) |
|---|---|---|
| `docs/architecture/P10_BILLING_FUNCTION_TABLE.md` | `feat/p10-billing-paystack` | `87023afb1847ca727476e0b88d38869c054d60f8` |
| `docs/architecture/P12_FUNCTION_MANIFEST.md` | `feat/p12-platform-services` | `bfbbd426cce4cf94ffb6f15e30b62d15e6270166` |

**Common to every row:** owner `alphakolect_migrator`; `SECURITY DEFINER`; `search_path` pinned to `pg_catalog, pg_temp`; `REVOKE ALL ... FROM PUBLIC`. `owner path only` or `none` means no login role holds EXECUTE. `alphakolect_operator` and `alphakolect_monitor` are proposed names.

**P12: 73 functions.** alphakolect_app 39; alphakolect_core_jobs 3; alphakolect_monitor 1; alphakolect_operator 4; alphakolect_platform 8; owner path only 20; `alphakolect_worker` and `alphakolect_readonly` none.

**P10: 27 functions.** alphakolect_app 16; alphakolect_core_jobs 8; owner path only 3.

```psv
id|function and return|grantee|caller|data_read|state_changed|lock_categories
P10-1|billing.due_businesses(p_limit integer) RETURNS TABLE (merchant_id uuid)|alphakolect_core_jobs|the run loop||read only|none
P10-2|billing.run_business(p_merchant_id uuid) RETURNS text|alphakolect_core_jobs|the run loop||writes a period, moves next_billing_on, enqueues billing.invoice.issued|19:NKU, +19, +27
P10-3|billing.sweep_candidates(p_limit integer) RETURNS TABLE (merchant_id uuid)|alphakolect_core_jobs|the sweep loop (60 s)||read only|none
P10-4|billing.held_retry_candidates(p_limit integer) RETURNS TABLE (merchant_id uuid)|alphakolect_core_jobs|the hourly retry loop||read only|none
P10-5|billing.warn_candidates(p_limit integer) RETURNS TABLE (merchant_id uuid)|alphakolect_core_jobs|the daily warning loop||read only|none
P10-6|billing.settle_due(p_merchant_id uuid, p_trigger text) RETURNS TABLE (outcome text, invoices jsonb, shortfall_minor bigint)|alphakolect_core_jobs|the run, sweep and retry loops||calls row 10 in a sub-transaction; row 11 on a fault|as row 10; after a caught fault 19:NKU, 19:NKU, +27
P10-7|billing.warn_upcoming(p_merchant_id uuid) RETURNS text|alphakolect_core_jobs|the warning loop||enqueues billing.charge.upcoming|19:NKU, +27
P10-8|billing.verify_charges() RETURNS integer|alphakolect_core_jobs|the check loop||writes billing.charge_findings, once per cause|+19
P10-10|billing.settle_merchant(p_merchant_id uuid, p_trigger text) RETURNS TABLE (outcome text, invoices jsonb, shortfall_minor bigint)|owner path only|rows 6 and 13||two postings per invoice; invoices paid; restriction raised or lifted; events|14:NKU, 18:S, 19:S, 19:NKU, 19:NKU, then payments.check_settled_share, [23:NKU, +23 only to raise or lift], +15, +27
P10-11|billing.record_fault(p_merchant_id uuid, p_billing_on date, p_code text) RETURNS void|owner path only|rows 6 and 13, after the sub-transaction rolls back||counts a fault; may hold an invoice|19:NKU, 19:NKU, +27
P10-9|billing.post_invoice_locked(p_merchant_id uuid, p_billing_on date) RETURNS void|owner path only|row 10||the two postings of one invoice|+15 (all other rows already held)
P10-13|billing.pay_now(p_session_id uuid, p_idempotency_key text, p_fingerprint text) RETURNS TABLE (outcome text, invoices jsonb, shortfall_minor bigint)|alphakolect_app|API; permission merchant.subscription.pay||as row 10; the idempotency record|2:S, A3:NKU, 7:S, 12:NKU, then row 10's (row 11's after a caught fault)
P10-14|billing.reverse_charge(p_session_id uuid, p_merchant_id uuid, p_billing_on date, p_reason text, p_idempotency_key text, p_fingerprint text) RETURNS text|alphakolect_app|API; permission platform.billing.switch||reverses two entries; holds the invoice|A1:S, 12:NKU, 14:NKU, 18:S, 19:NKU, 19:NKU, +15, +27
P10-15|billing.release_hold(p_session_id uuid, p_merchant_id uuid, p_billing_on date, p_reason text) RETURNS text|alphakolect_app|API; permission platform.billing.switch||clears a hold|A1:S, 19:NKU, 19:NKU
P10-16|billing.set_enabled(p_session_id uuid, p_enabled boolean, p_vat_treatment jsonb) RETURNS text|alphakolect_app|API; permission platform.billing.switch||the switch and its history|A1:S, 19:NKU, 19:NKU, +19 (switch-off also lifts restrictions: 23:NKU, +27)
P10-17|billing.record_release_approval(p_session_id uuid, p_condition text, p_evidence text) RETURNS text|alphakolect_app|API; permission platform.billing.switch||an approval|A1:S, 19:NKU, +19
P10-18|billing.set_exemption(p_session_id uuid, p_merchant_id uuid, p_reason text) RETURNS text|alphakolect_app|API; permission platform.billing.switch||exemption; waived invoices|A1:S, 19:NKU, 19:NKU, +19 (setting: [23:NKU] if it lifts a restriction, +27)
P10-18|billing.lift_exemption(p_session_id uuid, p_merchant_id uuid) RETURNS text|alphakolect_app|API; permission platform.billing.switch||exemption; waived invoices|A1:S, 19:NKU, 19:NKU, +19 (setting: [23:NKU] if it lifts a restriction, +27)
P10-19|billing.create_price_list(p_session_id uuid, p_starts_on date, p_tiers jsonb) RETURNS text|alphakolect_app|API; permission platform.billing.prices (the first two), platform.billing.custom_price||prices|A1:S, 19:NKU, +19
P10-19|billing.withdraw_price_list(p_session_id uuid, p_price_list_id uuid) RETURNS text|alphakolect_app|API; permission platform.billing.prices (the first two), platform.billing.custom_price||prices|A1:S, 19:NKU, +19
P10-19|billing.set_custom_price(p_session_id uuid, p_merchant_id uuid, p_price_minor bigint) RETURNS text|alphakolect_app|API; permission platform.billing.prices (the first two), platform.billing.custom_price||prices|A1:S, 19:NKU, +19
P10-20|billing.merchant_subscription(p_session_id uuid) RETURNS jsonb|alphakolect_app|API; permission merchant.subscription.read||read|none
P10-21|billing.list_invoices(p_session_id uuid, p_limit integer, p_after_billing_on date DEFAULT NULL) RETURNS TABLE (billing_on date, outcome text, state text, price_minor bigint, agents_counted integer)|alphakolect_app|API; permission merchant.subscription.read||sensitive read, audited once per page|none
P10-22|billing.platform_businesses(p_session_id uuid, p_limit integer, p_after_merchant_id uuid DEFAULT NULL) RETURNS TABLE (merchant_id uuid, state text, owed_minor bigint)|alphakolect_app|API; permission platform.billing.read||read|A1:S
P10-22|billing.platform_list_invoices(p_session_id uuid, p_merchant_id uuid, p_limit integer, p_after_billing_on date DEFAULT NULL) RETURNS TABLE (billing_on date, outcome text, state text, price_minor bigint, agents_counted integer)|alphakolect_app|API; permission platform.billing.read||read|A1:S
P10-23|billing.platform_preview(p_session_id uuid, p_limit integer, p_after_merchant_id uuid DEFAULT NULL) RETURNS TABLE (merchant_id uuid, billing_on date, agents integer, price_minor bigint)|alphakolect_app|API; permission platform.billing.read||read|A1:S
P10-24|billing.platform_status(p_session_id uuid) RETURNS jsonb|alphakolect_app|API; permission platform.billing.read||read|A1:S
J-01|jobs.enqueue_event(p_event_name text, p_schema_version integer, p_merchant_id uuid, p_subject_ref text, p_sequence integer, p_dedupe_key text, p_occurred_on date, p_payload jsonb) RETURNS TABLE (event_id uuid, outcome text)|none (owner path)|producer definer functions only: P10's billing producers, P12's own, kyc.record_inflow|jobs.event_types, jobs.subject_sequences, jobs.dedupe_keys|inserts the event, the dedupe key, advances the sequence|27 (sequences, dedupe keys, events), last
J-02|jobs.claim_events(p_limit integer, p_lease_seconds integer) RETURNS TABLE (event_id uuid, lease_token uuid, event_name text, schema_version integer, merchant_id uuid, subject_ref text, sequence integer, payload jsonb, occurred_on date)|alphakolect_platform|relay pass|jobs.outbox_events, jobs.relay_state|sets lease, counts the attempt|26:S (relay state), 27 SKIP LOCKED
J-03|jobs.record_event_dispatched(p_event_id uuid, p_lease_token uuid, p_deliveries jsonb) RETURNS integer|alphakolect_platform|relay pass|the claimed event, jobs.event_types|creates deliveries and in-app rows; marks the event dispatched|27, 28
J-04|jobs.claim_deliveries(p_limit integer, p_lease_seconds integer) RETURNS TABLE (delivery_id uuid, lease_token uuid, channel text, template_id text, template_version integer, recipient text, params jsonb, idempotency_key text)|alphakolect_platform|delivery pass|notifications.deliveries, notifications.suppressions|sets lease; drops superseded rows|26:S, 28 SKIP LOCKED
J-05|jobs.record_delivery_result(p_delivery_id uuid, p_lease_token uuid, p_outcome text, p_provider_message_id text, p_error_code text) RETURNS text|alphakolect_platform|delivery pass|the claimed delivery|accepted, rejected, unknown or dead; codes only|28
J-06|jobs.resolve_recipients(p_event_id uuid, p_lease_token uuid) RETURNS TABLE (identity_id uuid, address text)|alphakolect_platform|relay pass, during dispatch|calls notifications.resolve_recipients for the claimed event's own business|none|none (plain reads)
J-07|jobs.relay_state() RETURNS TABLE (epoch bigint, state text)|alphakolect_platform; alphakolect_operator|relay pass; operator|jobs.relay_state|none|26:S
J-08|jobs.claim_document_work(p_kind text, p_lease_seconds integer) RETURNS TABLE (document_id uuid, lease_token uuid, object_key text, purpose text, declared_type text, declared_size bigint)|alphakolect_platform|document pass (holds the storage credential)|calls documents.claim_validation or documents.claim_erasure by p_kind (validate, erase)|sets lease|24 SKIP LOCKED
J-09|jobs.record_document_work(p_kind text, p_document_id uuid, p_lease_token uuid, p_result jsonb) RETURNS text|alphakolect_platform|document pass|calls documents.record_validation or documents.record_erased|document state; enqueues the rejection event|24, 27
J-10|jobs.claim_schedule(p_lease_seconds integer) RETURNS TABLE (task text, lease_token uuid)|alphakolect_core_jobs|scheduler pass|jobs.schedules, jobs.task_catalog|sets lease|26 SKIP LOCKED
J-11|jobs.run_scheduled_task(p_task text, p_lease_token uuid, p_batch integer DEFAULT 100, p_subject_id uuid DEFAULT NULL) RETURNS TABLE (outcome text, subject_id uuid, processed integer)|alphakolect_core_jobs|scheduler pass|jobs.task_catalog, jobs.schedules, jobs.schedule_run_subjects|runs one catalog task through a static CASE; records listed subjects|26, then the task's own
J-12|jobs.record_schedule_run(p_task text, p_lease_token uuid, p_result jsonb) RETURNS void|alphakolect_core_jobs|scheduler pass|jobs.schedules|run record (counts and codes only), next_run_at|26
J-13|jobs.purge_terminal(p_batch integer) RETURNS integer|none (owner path)|jobs.run_scheduled_task|terminal outbox, delivery and notification rows|deletes terminal rows past retention|27, 28
J-14|jobs.purge_dedupe_keys(p_batch integer) RETURNS integer|none (owner path)|jobs.run_scheduled_task|jobs.dedupe_keys|deletes keys past dedupe_ttl|27
J-15|jobs.purge_reminder_state() RETURNS TABLE (due boolean, copy_awaited boolean, copy_waiting_days integer)|none (owner path)|jobs.run_scheduled_task|P5's purge request and handover rows (read only)|enqueues the reminder events|27
J-16|jobs.relay_hold(p_reason text) RETURNS bigint|alphakolect_operator|operator procedure|jobs.relay_state|holds the relay, raises the epoch|26
J-17|jobs.relay_release(p_epoch bigint) RETURNS text|alphakolect_operator|operator procedure|jobs.relay_state|releases the named epoch|26
J-18|jobs.reconcile_after_restore(p_restored_to timestamptz, p_sent_keys jsonb) RETURNS TABLE (reconciled integer, released integer, held integer)|alphakolect_operator|operator procedure|outbox, dedupe keys, deliveries|re-creates dedupe keys; marks sent; releases or holds by template policy|26, 27, 28
J-19|jobs.relay_health() RETURNS TABLE (measure text, value bigint)|alphakolect_app; alphakolect_monitor (proposed)|platform-staff route; monitor|counts and ages only; no argument selects a business|none|none
J-20|jobs.requeue_delivery(p_session_id uuid, p_delivery_id uuid) RETURNS text|alphakolect_app|platform-staff route (platform.notifications.operate)|the dead delivery|re-queues it; audit event|1 to 10, 28
N-01|notifications.list_notifications(p_session_id uuid, p_unread_only boolean, p_after uuid, p_limit integer) RETURNS TABLE (id uuid, type text, title text, body text, created_at timestamptz, read_at timestamptz)|alphakolect_app|API|own rows|none|1 to 10
N-02|notifications.unread_count(p_session_id uuid) RETURNS integer|alphakolect_app|API|own rows|none|1 to 10
N-03|notifications.mark_read(p_session_id uuid, p_notification_id uuid) RETURNS text|alphakolect_app|API|own row|read_at|1 to 10, 28
N-04|notifications.mark_all_read(p_session_id uuid) RETURNS integer|alphakolect_app|API|own rows|read_at|1 to 10, 28
N-05|notifications.record_provider_event(p_provider text, p_provider_message_id text, p_kind text, p_occurred_at timestamptz, p_raw bytea) RETURNS text|alphakolect_app|webhook route, after the signature is verified|the delivery by provider message id|delivery state, suppression, raw event|28
N-06|notifications.resolve_recipients(p_event_id uuid) RETURNS TABLE (identity_id uuid, address text)|none (owner path)|jobs.resolve_recipients|memberships and permissions of the event's business|none|none
D-01|documents.request_upload(p_session_id uuid, p_purpose text, p_file_name text, p_content_type text, p_declared_size bigint, p_sha256 text) RETURNS TABLE (outcome text, document_id uuid, object_key text, expires_at timestamptz)|alphakolect_app|API|purposes, own open uploads|pending_upload row|1 to 10, 24
D-02|documents.complete_upload(p_session_id uuid, p_document_id uuid) RETURNS text|alphakolect_app|API|own row|uploaded|1 to 10, 24
D-03|documents.issue_access(p_session_id uuid, p_document_id uuid) RETURNS TABLE (outcome text, object_key text, content_type text, file_name text, ttl_seconds integer)|alphakolect_app|API|row and purpose read rule|audit event; sensitive read for platform staff|1 to 10, 24:S
D-04|documents.get_document(p_session_id uuid, p_document_id uuid) RETURNS TABLE (outcome text, purpose text, state text, scan_status text, reason_code text)|alphakolect_app|API|own row|none|1 to 10
D-05|documents.register_system_document(p_merchant_id uuid, p_purpose text, p_object_key text, p_content_type text, p_size bigint, p_sha256 text) RETURNS uuid|none (owner path)|a producer definer function (P10's invoice)|purposes|an uploaded row for validation|24
D-06|documents.claim_validation(p_limit integer, p_lease_seconds integer) RETURNS TABLE (document_id uuid, lease_token uuid, object_key text, purpose text, declared_type text, declared_size bigint)|none (owner path)|jobs.claim_document_work|uploaded rows|lease|24 SKIP LOCKED
D-07|documents.record_validation(p_document_id uuid, p_lease_token uuid, p_result jsonb) RETURNS text|none (owner path)|jobs.record_document_work|the claimed row|available or rejected; rejection event|24, 27
D-08|documents.claim_erasure(p_limit integer, p_lease_seconds integer) RETURNS TABLE (document_id uuid, lease_token uuid, object_key text)|none (owner path)|jobs.claim_document_work|erasing and expiring rows|lease|24 SKIP LOCKED
D-09|documents.record_erased(p_document_id uuid, p_lease_token uuid) RETURNS text|none (owner path)|jobs.record_document_work|the claimed row|erased or expired|24
D-10|documents.expire_uploads(p_batch integer) RETURNS integer|none (owner path)|jobs.run_scheduled_task|stale pending_upload and uploaded rows|marks expiring|24
K-01|kyc.decide_outflow(p_merchant_id uuid, p_operation_class text, p_amount_minor bigint, p_order_ref text) RETURNS TABLE (outcome text, limit_name text, reservation_id uuid, policy_version uuid)|none (owner path)|P9 order creation|tier, usage|reservation and usage|22
K-02|kyc.settle_outflow(p_order_ref text, p_outcome text) RETURNS text|none (owner path)|P9 order completion|reservation|use or release|22
K-03|kyc.record_inflow(p_merchant_id uuid, p_amount_minor bigint, p_balance_after_minor bigint, p_event_ref text) RETURNS text|none (owner path)|P9 credit path|tier, usage|usage, over_limit flag, event|22, 27
K-04|kyc.policy_status(p_session_id uuid) RETURNS TABLE (tier_code text, tier_version uuid, over_limit boolean, limits jsonb, used jsonb)|alphakolect_app|API|own business|none|1 to 10
K-05|kyc.create_request(p_session_id uuid, p_target_tier text) RETURNS TABLE (outcome text, request_id uuid)|alphakolect_app|API|own business, tiers|draft|1 to 10, 22
K-06|kyc.update_request(p_session_id uuid, p_request_id uuid, p_items jsonb) RETURNS text|alphakolect_app|API|own request, requirements|items|1 to 10, 22
K-07|kyc.submit_request(p_session_id uuid, p_request_id uuid) RETURNS text|alphakolect_app|API|own request|state; event|1 to 10, 22, 27
K-08|kyc.withdraw_request(p_session_id uuid, p_request_id uuid) RETURNS text|alphakolect_app|API|own request|state|1 to 10, 22
K-09|kyc.list_requests(p_session_id uuid, p_state text, p_after uuid, p_limit integer) RETURNS TABLE (request_id uuid, merchant_id uuid, target_tier text, state text, submitted_at timestamptz)|alphakolect_app|API|requests (platform.kyc.read)|audit: sensitive read|1 to 10
K-10|kyc.get_request(p_session_id uuid, p_request_id uuid) RETURNS TABLE (outcome text, request jsonb)|alphakolect_app|API|one request (platform.kyc.read)|audit: sensitive read|1 to 10
K-11|kyc.claim_request(p_session_id uuid, p_request_id uuid) RETURNS text|alphakolect_app|API|request|in_review, lease|1 to 10, 22
K-12|kyc.approve_request(p_session_id uuid, p_request_id uuid, p_note text) RETURNS text|alphakolect_app|API|request, tiers|tier assigned (calls kyc.assign_tier); event|1 to 10, 22, 27
K-13|kyc.reject_request(p_session_id uuid, p_request_id uuid, p_reason_code text, p_note text) RETURNS text|alphakolect_app|API|request|state; event|1 to 10, 22, 27
K-14|kyc.request_information(p_session_id uuid, p_request_id uuid, p_reason_code text, p_note text) RETURNS text|alphakolect_app|API|request|needs_info; event|1 to 10, 22, 27
K-15|kyc.list_tiers(p_session_id uuid) RETURNS TABLE (code text, name text, rank integer, version uuid, limits jsonb)|alphakolect_app|API|tiers|none|1 to 10
K-16|kyc.set_tier(p_session_id uuid, p_code text, p_name text, p_rank integer, p_limits jsonb) RETURNS uuid|alphakolect_app|API|tiers (platform.kyc.tiers.manage)|a new version; audit|1 to 10, 22
K-17|kyc.clear_flag(p_session_id uuid, p_merchant_id uuid, p_note text) RETURNS text|alphakolect_app|API|subject tier (platform.kyc.review)|flag cleared; audit|1 to 10, 22, 27
K-18|kyc.assign_tier(p_merchant_id uuid, p_tier_version uuid, p_by_identity uuid, p_reason_code text) RETURNS text|none (owner path)|kyc.approve_request|subject tier|assignment and history; audit|22
K-19|kyc.run_scheduled(p_task text, p_batch integer) RETURNS TABLE (task text, outcome text, processed integer)|none (owner path)|jobs.run_scheduled_task|usage, reservations, requests|through K-20 and K-21|22, 27
K-20|kyc.recheck_usage(p_batch integer) RETURNS integer|none (owner path)|kyc.run_scheduled|usage, reservations|mismatch event|22:S, 27
K-21|kyc.release_stale_reviews(p_batch integer) RETURNS integer|none (owner path)|kyc.run_scheduled|requests in review|returns to queue|22
S-01|support.open_ticket(p_session_id uuid, p_category text, p_subject text, p_body text, p_document_ids uuid[]) RETURNS TABLE (outcome text, ticket_id uuid)|alphakolect_app|API|own business|ticket, message; event|1 to 10, 25, 27
S-02|support.add_message(p_session_id uuid, p_ticket_id uuid, p_body text, p_document_ids uuid[]) RETURNS TABLE (outcome text, message_id uuid)|alphakolect_app|API|ticket|message, status; event|1 to 10, 25, 27
S-03|support.list_tickets(p_session_id uuid, p_state text, p_after uuid, p_limit integer) RETURNS TABLE (ticket_id uuid, subject text, state text, updated_at timestamptz)|alphakolect_app|API|own business|none|1 to 10
S-04|support.get_ticket(p_session_id uuid, p_ticket_id uuid) RETURNS TABLE (outcome text, ticket jsonb)|alphakolect_app|API|own ticket, no internal notes|none|1 to 10
S-05|support.list_staff_tickets(p_session_id uuid, p_state text, p_assignee uuid, p_after uuid, p_limit integer) RETURNS TABLE (ticket_id uuid, merchant_id uuid, subject text, state text, assignee uuid)|alphakolect_app|API|all tickets (platform.support.read)|audit: sensitive read|1 to 10
S-06|support.get_staff_ticket(p_session_id uuid, p_ticket_id uuid) RETURNS TABLE (outcome text, ticket jsonb)|alphakolect_app|API|one ticket with notes|audit: sensitive read|1 to 10
S-07|support.assign_ticket(p_session_id uuid, p_ticket_id uuid, p_assignee uuid) RETURNS text|alphakolect_app|API|ticket (platform.support.manage)|assignee|1 to 10, 25
S-08|support.set_status(p_session_id uuid, p_ticket_id uuid, p_status text) RETURNS text|alphakolect_app|API|ticket|status; event|1 to 10, 25, 27
S-09|support.add_internal_note(p_session_id uuid, p_ticket_id uuid, p_body text) RETURNS uuid|alphakolect_app|API|ticket|internal message|1 to 10, 25
S-10|support.publish_announcement(p_session_id uuid, p_title text, p_body text, p_merchant_ids uuid[], p_publish_at timestamptz, p_expires_at timestamptz) RETURNS uuid|alphakolect_app|API|permission|announcement, targets; audit|1 to 10, 25
S-11|support.update_announcement(p_session_id uuid, p_announcement_id uuid, p_title text, p_body text, p_expires_at timestamptz) RETURNS text|alphakolect_app|API|announcement|text, expiry; audit|1 to 10, 25
S-12|support.list_announcements(p_session_id uuid, p_after uuid, p_limit integer) RETURNS TABLE (announcement_id uuid, title text, body text, publish_at timestamptz, expires_at timestamptz)|alphakolect_app|API|platform: all; business: published, unexpired, targeting it|none|1 to 10
S-13|support.set_faq(p_session_id uuid, p_faq_id uuid, p_question text, p_answer text, p_position integer, p_published boolean) RETURNS uuid|alphakolect_app|API|permission|faq; audit|1 to 10, 25
S-14|support.list_faqs(p_session_id uuid) RETURNS TABLE (faq_id uuid, question text, answer text, position integer)|alphakolect_app|API|platform: all; others: published|none|1 to 10
S-15|support.close_resolved(p_batch integer) RETURNS integer|none (owner path)|jobs.run_scheduled_task|resolved tickets|closes after 14 WAT days; events|25, 27
S-16|support.fan_out_announcement(p_announcement_id uuid, p_batch integer) RETURNS integer|none (owner path)|jobs.run_scheduled_task|announcement, targets|one event per business|25, 27
```
