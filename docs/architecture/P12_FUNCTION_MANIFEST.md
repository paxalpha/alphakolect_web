# P12 function manifest

**Status: proposal for P15's matrix and the independent reviewer, 4 December 2026. Nothing here is built or granted.** This is P12's single list of every database function it defines. Where a parameter list or return shape in `P12_IMPLEMENTATION_PLAN.md` differs, **this file governs**; behaviour stays with the plan. A signature is fixed by the migration that creates it; any later change is a reviewed revision of this file. Generated from one list, so the counts and role sets at the end cannot drift from the rows.

## Facts that apply to every row

| Fact | Value |
|---|---|
| Owner | `alphakolect_migrator` |
| Security context | `SECURITY DEFINER`, `LANGUAGE plpgsql`, `SET search_path TO 'pg_catalog', 'pg_temp'` (as P9's functions), `REVOKE ALL ... FROM PUBLIC` |
| Grant path | a role name: `GRANT EXECUTE` to exactly that role. `none (owner path)`: no grant; only a migrator-owned definer function reaches it |
| Roles | `alphakolect_app` (API), `alphakolect_worker` (payments: **no P12 function**), `alphakolect_platform` (relay, mail, storage), `alphakolect_core_jobs` (scheduler); `alphakolect_operator` and `alphakolect_monitor` are proposed names |
| API rows | take the session, re-validate it and call `assert_authority`; locks `1 to 10` are that check's. **N-05 is the one exception:** the delivery webhook has no session; the API calls it only after verifying the signature |
| When granted | only after P15's matrix is approved, in a reviewed migration |
| Tests on every row | T1: every role but the grantee, a fresh role and `PUBLIC` are denied, directly and through `SET ROLE`; T2: catalogue (`prosecdef`, owner, `search_path`, `proacl` exactly the grant path); T3 (API rows): authority, permission and cross-business cases; T4: the lock-order guard matches the locks column (not evidence until P-25 is resolved) |

**Batch 1.** J-01, J-02, J-07, J-13 and J-14 only. All five are owner-only, with no PUBLIC or runtime EXECUTE. Future grant columns and the role counts below describe the later design. J-03–J-06 delivery paths, completion and retries, scheduler wiring, and J-16–J-18 operator hold, release and restore are deferred. See P12 plan §12.1.2 for bounds, lock modes and activation gates.

## A. `jobs`: outbox, relay and delivery

| # | Function and return | Caller | Runtime role / grant path | Data read | State changed | Lock categories | Row-specific tests |
|---|---|---|---|---|---|---|---|
| J-01 | `jobs.enqueue_event(p_event_name text, p_schema_version integer, p_merchant_id uuid, p_subject_ref text, p_sequence integer, p_dedupe_key text, p_occurred_on date, p_payload jsonb) RETURNS TABLE (event_id uuid, outcome text)` | trusted owner-only test producer; later approved producer definers | none (owner path) | catalog, scoped subject and dedupe keys | atomic event, dedupe, sequence | 27 last: existing counter NKU and non-locking dedupe read; counter change, dedupe insert, outbox insert (§12.1.2) | tenant/platform namespaces, identical replay, conflict rollback and concurrent first event |
| J-02 | `jobs.claim_events(p_limit integer, p_lease_seconds integer) RETURNS TABLE (event_id uuid, lease_token uuid, event_name text, schema_version integer, merchant_id uuid, subject_ref text, sequence integer, payload jsonb, occurred_on date)` | owner-only test harness in Batch 1 | none (owner path); later platform subject to P15 review | relay state and due outbox rows | lease token, expiry, epoch and attempt count | 26:S, then 27 `SKIP LOCKED` | batch 1–100; lease 1–300 seconds; exclusive claims, epoch/hold and stale token |
| J-03 | `jobs.record_event_dispatched(p_event_id uuid, p_lease_token uuid, p_deliveries jsonb) RETURNS integer` | relay pass | `alphakolect_platform` | relay state, the claimed event, `jobs.event_types` | creates deliveries and in-app rows; marks the event dispatched | 26:S then 27 then 28 | verify current lease under lock (§20.2); a repeat creates no second delivery |
| J-04 | `jobs.claim_deliveries(p_limit integer, p_lease_seconds integer) RETURNS TABLE (delivery_id uuid, lease_token uuid, channel text, template_id text, template_version integer, recipient text, params jsonb, idempotency_key text)` | delivery pass | `alphakolect_platform` | `notifications.deliveries`, `notifications.suppressions` | sets lease; drops superseded rows | 26:S, 28 `SKIP LOCKED` | supersession by the catalog list; suppressed address never returned |
| J-05 | `jobs.record_delivery_result(p_delivery_id uuid, p_lease_token uuid, p_outcome text, p_provider_message_id text, p_error_code text) RETURNS text` | delivery pass | `alphakolect_platform` | relay state and the claimed delivery | accepted, rejected, unknown or dead; codes only | 26:S then 28 | verify current lease under lock (§20.2); unknown outcome follows the template's duplicate policy; no free text stored |
| J-06 | `jobs.resolve_recipients(p_event_id uuid, p_lease_token uuid) RETURNS TABLE (identity_id uuid, address text)` | relay pass, during dispatch | `alphakolect_platform` | calls `notifications.resolve_recipients` for the claimed event's own business | none | none (plain reads) | wrong token refused; nothing for another business |
| J-07 | `jobs.relay_state() RETURNS TABLE (epoch bigint, state text)` | owner-only test harness in Batch 1 | none (owner path); later approved platform/operator read | relay state and epoch only | none | 26:S | read only; no PUBLIC or runtime access in Batch 1 |
| J-08 | `jobs.claim_document_work(p_kind text, p_lease_seconds integer) RETURNS TABLE (document_id uuid, lease_token uuid, object_key text, purpose text, declared_type text, declared_size bigint)` | document pass (holds the storage credential) | `alphakolect_platform` | calls `documents.claim_validation` or `documents.claim_erasure` by `p_kind` (`validate`, `erase`) | sets lease | 24 `SKIP LOCKED` | unknown kind raises |
| J-09 | `jobs.record_document_work(p_kind text, p_document_id uuid, p_lease_token uuid, p_result jsonb) RETURNS text` | document pass | `alphakolect_platform` | calls `documents.record_validation` or `documents.record_erased` | document state; enqueues the rejection event | 24, 27 | a row is `erased` or `expired` only after the object deletion is reported |

## B. `jobs`: scheduler (core jobs), operator and API

| # | Function and return | Caller | Runtime role / grant path | Data read | State changed | Lock categories | Row-specific tests |
|---|---|---|---|---|---|---|---|
| J-10 | `jobs.claim_schedule(p_lease_seconds integer) RETURNS TABLE (task text, lease_token uuid)` | scheduler pass | `alphakolect_core_jobs` | `jobs.schedules`, `jobs.task_catalog` | sets lease | 26 `SKIP LOCKED` | a disabled row is never claimed; `alphakolect_platform` denied |
| J-11 | `jobs.run_scheduled_task(p_task text, p_lease_token uuid, p_batch integer DEFAULT 100, p_subject_id uuid DEFAULT NULL) RETURNS TABLE (outcome text, subject_id uuid, processed integer)` | scheduler pass | `alphakolect_core_jobs` | `jobs.task_catalog`, `jobs.schedules`, `jobs.schedule_run_subjects` | runs one catalog task through a static `CASE`; records listed subjects | 26, then the task's own | `CASE` equals rows both ways; `least(p_batch, max_per_run)`; unlisted or disabled task, wrong token, unlisted subject refused; no dynamic SQL; `alphakolect_platform` denied |
| J-12 | `jobs.record_schedule_run(p_task text, p_lease_token uuid, p_result jsonb) RETURNS void` | scheduler pass | `alphakolect_core_jobs` | `jobs.schedules` | run record (counts and codes only), `next_run_at` | 26 | a result holding an id, a name or an amount is refused |
| J-13 | `jobs.purge_terminal(p_batch integer) RETURNS integer` | owner-only test harness in Batch 1; later scheduler subject to activation review | none (owner path) | relay state and eligible terminal outbox rows only | deletes at most 5,000 terminal outbox rows past retention | 26:S then 27 | pending, claimed, held and recovery rows untouched; no automatic execution |
| J-14 | `jobs.purge_dedupe_keys(p_batch integer) RETURNS integer` | owner-only test harness in Batch 1; later scheduler subject to activation review | none (owner path) | relay state, dedupe keys and outbox existence | deletes at most 5,000 expired keys whose outbox row is absent | 26:S then 27 | independent TTL and replay evidence; refuses during hold; no automatic execution |
| J-15 | `jobs.purge_reminder_state() RETURNS TABLE (due boolean, copy_awaited boolean, copy_waiting_days integer)` | `jobs.run_scheduled_task` | none (owner path) | P5's purge request and handover rows (read only) | enqueues the reminder events | 27 | edits no P5 row; deletes nothing |
| J-16 | `jobs.relay_hold(p_reason text) RETURNS bigint` | operator procedure | `alphakolect_operator` | `jobs.relay_state` | holds the relay, raises the epoch | 26 | no runtime or API role may call |
| J-17 | `jobs.relay_release(p_epoch bigint) RETURNS text` | operator procedure | `alphakolect_operator` | `jobs.relay_state` | releases the named epoch | 26 | a stale epoch refused |
| J-18 | `jobs.reconcile_after_restore(p_restored_to timestamptz, p_sent_keys jsonb) RETURNS TABLE (reconciled integer, released integer, held integer)` | operator procedure | `alphakolect_operator` | outbox, dedupe keys, deliveries | re-creates dedupe keys; marks sent; releases or holds by template policy | 26, 27, 28 | restore test: no second send of a `hold` template |
| J-19 | `jobs.relay_health() RETURNS TABLE (measure text, value bigint)` | platform-staff route; monitor | `alphakolect_app`; `alphakolect_monitor` (proposed) | counts and ages only; no argument selects a business | none | none | returns no identifier |
| J-20 | `jobs.requeue_delivery(p_session_id uuid, p_delivery_id uuid) RETURNS text` | platform-staff route (`platform.notifications.operate`) | `alphakolect_app` | the dead delivery | re-queues it; audit event | 1 to 10, 28 | without the permission refused; the only requeue path |

## C. `notifications`

| # | Function and return | Caller | Runtime role / grant path | Data read | State changed | Lock categories | Row-specific tests |
|---|---|---|---|---|---|---|---|
| N-01 | `notifications.list_notifications(p_session_id uuid, p_unread_only boolean, p_after uuid, p_limit integer) RETURNS TABLE (id uuid, type text, title text, body text, created_at timestamptz, read_at timestamptz)` | API | `alphakolect_app` | own rows | none | 1 to 10 | own rows only |
| N-02 | `notifications.unread_count(p_session_id uuid) RETURNS integer` | API | `alphakolect_app` | own rows | none | 1 to 10 | T1 to T4 |
| N-03 | `notifications.mark_read(p_session_id uuid, p_notification_id uuid) RETURNS text` | API | `alphakolect_app` | own row | `read_at` | 1 to 10, 28 | another person's id: `not_found` |
| N-04 | `notifications.mark_all_read(p_session_id uuid) RETURNS integer` | API | `alphakolect_app` | own rows | `read_at` | 1 to 10, 28 | T1 to T4 |
| N-05 | `notifications.record_provider_event(p_provider text, p_provider_message_id text, p_kind text, p_occurred_at timestamptz, p_raw bytea) RETURNS text` | webhook route, after the signature is verified | `alphakolect_app` | the delivery by provider message id | delivery state, suppression, raw event | 28 | no regression of state; orphan counted; idempotent |
| N-06 | `notifications.resolve_recipients(p_event_id uuid) RETURNS TABLE (identity_id uuid, address text)` | `jobs.resolve_recipients` | none (owner path) | memberships and permissions of the event's business | none | none | ids and addresses only |

## D. `documents`

Gated: document features stay off until storage is chosen. No identity purpose is enabled.

| # | Function and return | Caller | Runtime role / grant path | Data read | State changed | Lock categories | Row-specific tests |
|---|---|---|---|---|---|---|---|
| D-01 | `documents.request_upload(p_session_id uuid, p_purpose text, p_file_name text, p_content_type text, p_declared_size bigint, p_sha256 text) RETURNS TABLE (outcome text, document_id uuid, object_key text, expires_at timestamptz)` | API | `alphakolect_app` | purposes, own open uploads | `pending_upload` row | 1 to 10, 24 | disabled or unknown purpose refused before a row; caps |
| D-02 | `documents.complete_upload(p_session_id uuid, p_document_id uuid) RETURNS text` | API | `alphakolect_app` | own row | `uploaded` | 1 to 10, 24 | twice is harmless |
| D-03 | `documents.issue_access(p_session_id uuid, p_document_id uuid) RETURNS TABLE (outcome text, object_key text, content_type text, file_name text, ttl_seconds integer)` | API | `alphakolect_app` | row and purpose read rule | audit event; sensitive read for platform staff | 1 to 10, 24:S | cross-business `not_found`; one event per issue |
| D-04 | `documents.get_document(p_session_id uuid, p_document_id uuid) RETURNS TABLE (outcome text, purpose text, state text, scan_status text, reason_code text)` | API | `alphakolect_app` | own row | none | 1 to 10 | no object key returned |
| D-05 | `documents.register_system_document(p_merchant_id uuid, p_purpose text, p_object_key text, p_content_type text, p_size bigint, p_sha256 text) RETURNS uuid` | a producer definer function (P10's invoice) | none (owner path) | purposes | an `uploaded` row for validation | 24 | system-only purposes; merchant from the producer's locked row |
| D-06 | `documents.claim_validation(p_limit integer, p_lease_seconds integer) RETURNS TABLE (document_id uuid, lease_token uuid, object_key text, purpose text, declared_type text, declared_size bigint)` | `jobs.claim_document_work` | none (owner path) | uploaded rows | lease | 24 `SKIP LOCKED` | T1 to T4 |
| D-07 | `documents.record_validation(p_document_id uuid, p_lease_token uuid, p_result jsonb) RETURNS text` | `jobs.record_document_work` | none (owner path) | the claimed row | `available` or `rejected`; rejection event | 24, 27 | byte-level fixtures |
| D-08 | `documents.claim_erasure(p_limit integer, p_lease_seconds integer) RETURNS TABLE (document_id uuid, lease_token uuid, object_key text)` | `jobs.claim_document_work` | none (owner path) | `erasing` and `expiring` rows | lease | 24 `SKIP LOCKED` | T1 to T4 |
| D-09 | `documents.record_erased(p_document_id uuid, p_lease_token uuid) RETURNS text` | `jobs.record_document_work` | none (owner path) | the claimed row | `erased` or `expired` | 24 | never before the object is gone |
| D-10 | `documents.expire_uploads(p_batch integer) RETURNS integer` | `jobs.run_scheduled_task` | none (owner path) | stale `pending_upload` and `uploaded` rows | **marks** `expiring` | 24 | never `available`; bounded; counted |

## E. `kyc`

No identity data. K-01 to K-03 are called only by P9's definer functions.

| # | Function and return | Caller | Runtime role / grant path | Data read | State changed | Lock categories | Row-specific tests |
|---|---|---|---|---|---|---|---|
| K-01 | `kyc.decide_outflow(p_merchant_id uuid, p_operation_class text, p_amount_minor bigint, p_order_ref text) RETURNS TABLE (outcome text, limit_name text, reservation_id uuid, policy_version uuid)` | P9 order creation | none (owner path) | tier, usage | reservation and usage | 22 | CT-1 to CT-8, CT-11 to CT-13 |
| K-02 | `kyc.settle_outflow(p_order_ref text, p_outcome text) RETURNS text` | P9 order completion | none (owner path) | reservation | use or release | 22 | CT-7, CT-8 |
| K-03 | `kyc.record_inflow(p_merchant_id uuid, p_amount_minor bigint, p_balance_after_minor bigint, p_event_ref text) RETURNS text` | P9 credit path | none (owner path) | tier, usage | usage, `over_limit` flag, event | 22, 27 | CT-9, CT-10; never refuses |
| K-04 | `kyc.policy_status(p_session_id uuid) RETURNS TABLE (tier_code text, tier_version uuid, over_limit boolean, limits jsonb, used jsonb)` | API | `alphakolect_app` | own business | none | 1 to 10 | own business only |
| K-05 | `kyc.create_request(p_session_id uuid, p_target_tier text) RETURNS TABLE (outcome text, request_id uuid)` | API | `alphakolect_app` | own business, tiers | draft | 1 to 10, 22 | one open request |
| K-06 | `kyc.update_request(p_session_id uuid, p_request_id uuid, p_items jsonb) RETURNS text` | API | `alphakolect_app` | own request, requirements | items | 1 to 10, 22 | disabled purpose refused |
| K-07 | `kyc.submit_request(p_session_id uuid, p_request_id uuid) RETURNS text` | API | `alphakolect_app` | own request | state; event | 1 to 10, 22, 27 | illegal transition refused |
| K-08 | `kyc.withdraw_request(p_session_id uuid, p_request_id uuid) RETURNS text` | API | `alphakolect_app` | own request | state | 1 to 10, 22 | T1 to T4 |
| K-09 | `kyc.list_requests(p_session_id uuid, p_state text, p_after uuid, p_limit integer) RETURNS TABLE (request_id uuid, merchant_id uuid, target_tier text, state text, submitted_at timestamptz)` | API | `alphakolect_app` | requests (`platform.kyc.read`) | audit: sensitive read | 1 to 10 | permission matrix |
| K-10 | `kyc.get_request(p_session_id uuid, p_request_id uuid) RETURNS TABLE (outcome text, request jsonb)` | API | `alphakolect_app` | one request (`platform.kyc.read`) | audit: sensitive read | 1 to 10 | one event per read |
| K-11 | `kyc.claim_request(p_session_id uuid, p_request_id uuid) RETURNS text` | API | `alphakolect_app` | request | `in_review`, lease | 1 to 10, 22 | one reviewer; not the requester |
| K-12 | `kyc.approve_request(p_session_id uuid, p_request_id uuid, p_note text) RETURNS text` | API | `alphakolect_app` | request, tiers | tier assigned (calls `kyc.assign_tier`); event | 1 to 10, 22, 27 | self-review refused |
| K-13 | `kyc.reject_request(p_session_id uuid, p_request_id uuid, p_reason_code text, p_note text) RETURNS text` | API | `alphakolect_app` | request | state; event | 1 to 10, 22, 27 | T1 to T4 |
| K-14 | `kyc.request_information(p_session_id uuid, p_request_id uuid, p_reason_code text, p_note text) RETURNS text` | API | `alphakolect_app` | request | `needs_info`; event | 1 to 10, 22, 27 | T1 to T4 |
| K-15 | `kyc.list_tiers(p_session_id uuid) RETURNS TABLE (code text, name text, rank integer, version uuid, limits jsonb)` | API | `alphakolect_app` | tiers | none | 1 to 10 | T1 to T4 |
| K-16 | `kyc.set_tier(p_session_id uuid, p_code text, p_name text, p_rank integer, p_limits jsonb) RETURNS uuid` | API | `alphakolect_app` | tiers (`platform.kyc.tiers.manage`) | a new version; audit | 1 to 10, 22 | old versions unchanged |
| K-17 | `kyc.clear_flag(p_session_id uuid, p_merchant_id uuid, p_note text) RETURNS text` | API | `alphakolect_app` | subject tier (`platform.kyc.review`) | flag cleared; audit | 1 to 10, 22, 27 | T1 to T4 |
| K-18 | `kyc.assign_tier(p_merchant_id uuid, p_tier_version uuid, p_by_identity uuid, p_reason_code text) RETURNS text` | `kyc.approve_request` | none (owner path) | subject tier | assignment and history; audit | 22 | no direct caller |
| K-19 | `kyc.run_scheduled(p_task text, p_batch integer) RETURNS TABLE (task text, outcome text, processed integer)` | `jobs.run_scheduled_task` | none (owner path) | usage, reservations, requests | through K-20 and K-21 | 22, 27 | the one KYC entry point; no ids returned |
| K-20 | `kyc.recheck_usage(p_batch integer) RETURNS integer` | `kyc.run_scheduled` | none (owner path) | usage, reservations | mismatch event | 22:S, 27 | planted mismatch found once |
| K-21 | `kyc.release_stale_reviews(p_batch integer) RETURNS integer` | `kyc.run_scheduled` | none (owner path) | requests in review | returns to queue | 22 | only idle over 24 h |

## F. `support`

| # | Function and return | Caller | Runtime role / grant path | Data read | State changed | Lock categories | Row-specific tests |
|---|---|---|---|---|---|---|---|
| S-01 | `support.open_ticket(p_session_id uuid, p_category text, p_subject text, p_body text, p_document_ids uuid[]) RETURNS TABLE (outcome text, ticket_id uuid)` | API | `alphakolect_app` | own business | ticket, message; event | 1 to 10, 25, 27 | caps; attachments of the right purpose |
| S-02 | `support.add_message(p_session_id uuid, p_ticket_id uuid, p_body text, p_document_ids uuid[]) RETURNS TABLE (outcome text, message_id uuid)` | API | `alphakolect_app` | ticket | message, status; event | 1 to 10, 25, 27 | closed ticket refused |
| S-03 | `support.list_tickets(p_session_id uuid, p_state text, p_after uuid, p_limit integer) RETURNS TABLE (ticket_id uuid, subject text, state text, updated_at timestamptz)` | API | `alphakolect_app` | own business | none | 1 to 10 | T1 to T4 |
| S-04 | `support.get_ticket(p_session_id uuid, p_ticket_id uuid) RETURNS TABLE (outcome text, ticket jsonb)` | API | `alphakolect_app` | own ticket, no internal notes | none | 1 to 10 | zero internal rows |
| S-05 | `support.list_staff_tickets(p_session_id uuid, p_state text, p_assignee uuid, p_after uuid, p_limit integer) RETURNS TABLE (ticket_id uuid, merchant_id uuid, subject text, state text, assignee uuid)` | API | `alphakolect_app` | all tickets (`platform.support.read`) | audit: sensitive read | 1 to 10 | T1 to T4 |
| S-06 | `support.get_staff_ticket(p_session_id uuid, p_ticket_id uuid) RETURNS TABLE (outcome text, ticket jsonb)` | API | `alphakolect_app` | one ticket with notes | audit: sensitive read | 1 to 10 | T1 to T4 |
| S-07 | `support.assign_ticket(p_session_id uuid, p_ticket_id uuid, p_assignee uuid) RETURNS text` | API | `alphakolect_app` | ticket (`platform.support.manage`) | assignee | 1 to 10, 25 | T1 to T4 |
| S-08 | `support.set_status(p_session_id uuid, p_ticket_id uuid, p_status text) RETURNS text` | API | `alphakolect_app` | ticket | status; event | 1 to 10, 25, 27 | illegal transition refused |
| S-09 | `support.add_internal_note(p_session_id uuid, p_ticket_id uuid, p_body text) RETURNS uuid` | API | `alphakolect_app` | ticket | internal message | 1 to 10, 25 | T1 to T4 |
| S-10 | `support.publish_announcement(p_session_id uuid, p_title text, p_body text, p_merchant_ids uuid[], p_publish_at timestamptz, p_expires_at timestamptz) RETURNS uuid` | API | `alphakolect_app` | permission | announcement, targets; audit | 1 to 10, 25 | T1 to T4 |
| S-11 | `support.update_announcement(p_session_id uuid, p_announcement_id uuid, p_title text, p_body text, p_expires_at timestamptz) RETURNS text` | API | `alphakolect_app` | announcement | text, expiry; audit | 1 to 10, 25 | T1 to T4 |
| S-12 | `support.list_announcements(p_session_id uuid, p_after uuid, p_limit integer) RETURNS TABLE (announcement_id uuid, title text, body text, publish_at timestamptz, expires_at timestamptz)` | API | `alphakolect_app` | platform: all; business: published, unexpired, targeting it | none | 1 to 10 | audience filter |
| S-13 | `support.set_faq(p_session_id uuid, p_faq_id uuid, p_question text, p_answer text, p_position integer, p_published boolean) RETURNS uuid` | API | `alphakolect_app` | permission | faq; audit | 1 to 10, 25 | T1 to T4 |
| S-14 | `support.list_faqs(p_session_id uuid) RETURNS TABLE (faq_id uuid, question text, answer text, position integer)` | API | `alphakolect_app` | platform: all; others: published | none | 1 to 10 | T1 to T4 |
| S-15 | `support.close_resolved(p_batch integer) RETURNS integer` | `jobs.run_scheduled_task` | none (owner path) | resolved tickets | closes after 14 WAT days; events | 25, 27 | never reopens |
| S-16 | `support.fan_out_announcement(p_announcement_id uuid, p_batch integer) RETURNS integer` | `jobs.run_scheduled_task` | none (owner path) | announcement, targets | one event per business | 25, 27 | rerun is a no-op |

## Role sets (computed from the rows)

| Role | Executable P12 functions | Count |
|---|---|---|
| `alphakolect_worker` | **none** | 0 |
| `alphakolect_platform` | J-02, J-03, J-04, J-05, J-06, J-07, J-08, J-09 | 8 |
| `alphakolect_core_jobs` | J-10, J-11, J-12 | 3 |
| `alphakolect_app` | J-19, J-20, N-01, N-02, N-03, N-04, N-05, D-01, D-02, D-03, D-04, K-04, K-05, K-06, K-07, K-08, K-09, K-10, K-11, K-12, K-13, K-14, K-15, K-16, K-17, S-01, S-02, S-03, S-04, S-05, S-06, S-07, S-08, S-09, S-10, S-11, S-12, S-13, S-14 | 39 |
| `alphakolect_operator` (proposed) | J-07, J-16, J-17, J-18 | 4 |
| `alphakolect_monitor` (proposed) | J-19 | 1 |
| no role (owner path only) | J-01, J-13, J-14, J-15, N-06, D-05, D-06, D-07, D-08, D-09, D-10, K-01, K-02, K-03, K-18, K-19, K-20, K-21, S-15, S-16 | 20 |

**Total: 73 functions.** `alphakolect_readonly` executes none and reads no P12 table.

## Not in this list

- P11's `investments.*` and `loans.*` and P6's `ledger.*`: other phases' rows. P12's only link is that `jobs.run_scheduled_task` calls `investments.list_due_maturities`, `investments.mature_investment` and `loans.verify_balances` on the owner path (plan 20.3, 20.5).
- Trigger functions, if a migration needs one: added here in the same commit.
- A customer-anonymisation erasure function: no customer-owned document purpose is enabled, so none exists; it arrives with the first such purpose.
- Any identity-collection function: none exists and none is planned (plan 1.1).
