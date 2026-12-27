-- P12 platform services: what becomes of a finished support ticket (docs/architecture/P12_IMPLEMENTATION_PLAN.md §4.6,
-- §20.5). Two scheduled tasks, daily:
--
-- - support.close_resolved closes a ticket resolved more than 14 days ago: the same limit after which a reply is
--   already refused, so no ticket a business may still answer is closed. One audit event per ticket, with no actor.
--   No notice and no outbox event: the business was told when the ticket was resolved.
-- - support.purge_closed deletes a ticket, with its messages, closed more than 24 months ago. A ticket with an event
--   not yet delivered (pending or dead) is left for a later run. Notices name no ticket and link to none, so none is
--   left pointing at a deleted one; they keep their own retention. Audit events keep theirs and stay.
-- - A hold, set and lifted by the platform team with a reason (a dispute, an investigation), keeps both tasks off a
--   ticket until it is lifted. The business is not told: the two audit events carry no business, so they are in the
--   platform's activity record only.
--
-- Neither writes a notice, so the relay's hold does not apply. Forward-only; earlier migrations untouched.
--
-- The deletion ships switched off in the task catalogue: the scheduler never offers it. Switching it on waits for a
-- written retention policy, a rehearsed restore of a wrongly deleted ticket, monitoring of what each run deleted and
-- the index's build time at volume (docs/mvp/OPERATIONS_RUNBOOK.md §8). The close deletes nothing and is on.

-- ── when a ticket was closed ──
ALTER TABLE support.tickets ADD COLUMN closed_at timestamptz(6);
-- Closed is final: every writer of a ticket refuses a closed one, so its last change was the closing.
UPDATE support.tickets SET closed_at = updated_at WHERE state = 'closed';
ALTER TABLE support.tickets ADD CONSTRAINT tickets_closed_at_valid CHECK ((state = 'closed') = (closed_at IS NOT NULL));
ALTER TABLE support.tickets ADD COLUMN held_at timestamptz(6), ADD COLUMN hold_reason text;
ALTER TABLE support.tickets ADD CONSTRAINT tickets_hold_valid CHECK ((held_at IS NULL) = (hold_reason IS NULL)
  AND (hold_reason IS NULL OR (length(btrim(hold_reason)) >= 1 AND length(btrim(hold_reason)) <= 300 AND hold_reason !~ '[\x00-\x1f\x7f]')));
-- what each task looks for, and nothing else
CREATE INDEX tickets_resolved_due_idx ON support.tickets (resolved_at, id) WHERE state = 'resolved';
CREATE INDEX tickets_closed_due_idx ON support.tickets (closed_at, id) WHERE state = 'closed';
-- The purge looks for a ticket's undelivered events. Only those are indexed: a delivered one, the bulk of the outbox
-- until its own clean-up, is not. Building it holds off writes to the outbox for the time it takes.
CREATE INDEX outbox_events_undelivered_subject_idx ON jobs.outbox_events (subject_ref) WHERE state <> 'dispatched';

INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('support.ticket_closed', 'success', 'atomic', 'A', '{}'),
  ('platform.support_ticket_held', 'success', 'atomic', 'A', '{"reason": {"type": "string", "max": 300}}'),
  ('platform.support_ticket_released', 'success', 'atomic', 'A', '{"reason": {"type": "string", "max": 300}}');

-- ── setting and lifting a hold ──
-- A closed ticket can be held too: that is what keeps it from the purge. Nothing the business sees changes.
CREATE FUNCTION support.set_hold(p_session_id uuid, p_ticket_id uuid, p_held boolean, p_reason text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
  v_held boolean;
  v_reason text := btrim(p_reason);
BEGIN
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN 'forbidden';
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  IF tenancy.assert_authority(p_session_id, 'platform.support.manage') <> 'ok' THEN
    RETURN 'forbidden';
  END IF;
  IF p_held IS NULL OR v_reason IS NULL OR length(v_reason) NOT BETWEEN 1 AND 300 THEN
    RAISE EXCEPTION 'SUPPORT_HOLD_REJECTED: say whether to hold, and why' USING ERRCODE = 'check_violation';
  END IF;
  SELECT t.held_at IS NOT NULL INTO v_held FROM support.tickets t WHERE t.id = p_ticket_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF v_held = p_held THEN
    RETURN 'not_allowed';
  END IF;

  UPDATE support.tickets
     SET held_at = CASE WHEN p_held THEN now() END, hold_reason = CASE WHEN p_held THEN v_reason END
   WHERE id = p_ticket_id;
  IF p_held THEN
    INSERT INTO audit.audit_events
      (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
       ip, user_agent, request_id, summary)
    VALUES (NULL, v_actor_identity, 'platform', v_actor, 'platform.support_ticket_held', 'support_ticket',
            p_ticket_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
            jsonb_build_object('reason', v_reason));
  ELSE
    INSERT INTO audit.audit_events
      (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
       ip, user_agent, request_id, summary)
    VALUES (NULL, v_actor_identity, 'platform', v_actor, 'platform.support_ticket_released', 'support_ticket',
            p_ticket_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
            jsonb_build_object('reason', v_reason));
  END IF;
  RETURN 'ok';
END
$function$;
REVOKE ALL ON FUNCTION support.set_hold(uuid, uuid, boolean, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION support.set_hold(uuid, uuid, boolean, text, text, text, text) TO alphakolect_app;

-- ── S-08 again: closing records when ──
CREATE OR REPLACE FUNCTION support.set_status(p_session_id uuid, p_ticket_id uuid, p_status text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
  v_merchant uuid;
  v_branch uuid;
  v_state text;
  v_sequence integer;
BEGIN
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN 'forbidden';
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  IF tenancy.assert_authority(p_session_id, 'platform.support.manage') <> 'ok' THEN
    RETURN 'forbidden';
  END IF;
  SELECT t.merchant_id, t.branch_id, t.state, t.tenant_sequence INTO v_merchant, v_branch, v_state, v_sequence
    FROM support.tickets t WHERE t.id = p_ticket_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF NOT ((v_state = 'open' AND p_status IN ('in_progress', 'waiting_on_business', 'resolved'))
       OR (v_state = 'in_progress' AND p_status IN ('waiting_on_business', 'resolved'))
       OR (v_state = 'waiting_on_business' AND p_status IN ('in_progress', 'resolved'))
       OR (v_state = 'resolved' AND p_status IN ('in_progress', 'closed'))) THEN
    RETURN 'not_allowed';
  END IF;

  UPDATE support.tickets
     SET state = p_status, tenant_sequence = v_sequence + 1, updated_at = now(),
         resolved_at = CASE WHEN p_status = 'resolved' THEN now() WHEN p_status = 'closed' THEN resolved_at END,
         closed_at = CASE WHEN p_status = 'closed' THEN now() END
   WHERE id = p_ticket_id;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'platform', v_actor, 'platform.support_ticket_status_changed', 'support_ticket',
          p_ticket_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('from', v_state, 'to', p_status));
  PERFORM jobs.enqueue_event('support.ticket.status_changed', 1, v_merchant, 'ticket:' || p_ticket_id, v_sequence + 1,
                             'ticket:' || p_ticket_id || ':' || (v_sequence + 1),
                             (now() AT TIME ZONE 'Africa/Lagos')::date,
                             jsonb_strip_nulls(jsonb_build_object('ticketId', p_ticket_id, 'branchId', v_branch)));
  RETURN 'ok';
END
$function$;

-- ── the automatic close ──
-- Owner-only: reached through the scheduler's arm. At most p_batch (1 to 1000) per call; returns the count. A ticket
-- another transaction holds (a reply arriving) is skipped, and one reopened meanwhile no longer matches.
CREATE FUNCTION support.close_resolved(p_batch integer)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_count integer;
BEGIN
  IF p_batch IS NULL OR p_batch < 1 OR p_batch > 1000 THEN
    RAISE EXCEPTION 'JOBS_TASK_REJECTED: the batch is 1 to 1000' USING ERRCODE = 'check_violation';
  END IF;
  WITH due AS (
    SELECT t.id FROM support.tickets t
     WHERE t.state = 'resolved' AND t.resolved_at < now() - interval '14 days' AND t.held_at IS NULL
     ORDER BY t.resolved_at, t.id
     LIMIT p_batch
       FOR NO KEY UPDATE SKIP LOCKED),
  closed AS (
    UPDATE support.tickets t SET state = 'closed', closed_at = now(), updated_at = now()
      FROM due WHERE t.id = due.id
    RETURNING t.id, t.merchant_id)
  INSERT INTO audit.audit_events (merchant_id, action, target_type, target_id, outcome, summary)
  SELECT c.merchant_id, 'support.ticket_closed', 'support_ticket', c.id::text, 'success', '{}'::jsonb FROM closed c;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END
$function$;
REVOKE ALL ON FUNCTION support.close_resolved(integer) FROM PUBLIC;

-- ── the retention purge ──
-- Owner-only, as above. The tickets are held first, then their messages. A ticket someone holds is skipped, and so
-- is one with any message someone holds: it goes whole, in a later run, so no delete waits and none is half done. No
-- message can join a held ticket, as every writer of one holds its ticket first.
CREATE FUNCTION support.purge_closed(p_batch integer)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_ids uuid[];
  v_merchants uuid[];
  v_messages uuid[];
  v_count integer := 0;
BEGIN
  IF p_batch IS NULL OR p_batch < 1 OR p_batch > 1000 THEN
    RAISE EXCEPTION 'JOBS_PURGE_REJECTED: the batch is 1 to 1000' USING ERRCODE = 'check_violation';
  END IF;
  SELECT array_agg(due.id), array_agg(due.merchant_id) INTO v_ids, v_merchants FROM (
    SELECT t.id, t.merchant_id FROM support.tickets t
     WHERE t.state = 'closed' AND t.closed_at < now() - interval '24 months' AND t.held_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM jobs.outbox_events e
                        WHERE e.subject_ref = 'ticket:' || t.id AND e.state <> 'dispatched')
     ORDER BY t.closed_at, t.id
     LIMIT p_batch
       FOR NO KEY UPDATE SKIP LOCKED) due;
  IF v_ids IS NULL THEN
    RETURN 0;
  END IF;
  SELECT array_agg(held.id) INTO v_messages FROM (
    SELECT g.id FROM support.messages g
     WHERE g.merchant_id = ANY (v_merchants) AND g.ticket_id = ANY (v_ids)
       FOR NO KEY UPDATE SKIP LOCKED) held;
  -- leave out every ticket with a message not obtained
  v_ids := ARRAY(
    SELECT unnest(v_ids)
    EXCEPT
    SELECT g.ticket_id FROM support.messages g
      LEFT JOIN unnest(v_messages) AS held ON held = g.id
     WHERE g.merchant_id = ANY (v_merchants) AND g.ticket_id = ANY (v_ids) AND held IS NULL);
  DELETE FROM support.messages g WHERE g.merchant_id = ANY (v_merchants) AND g.ticket_id = ANY (v_ids);
  DELETE FROM support.tickets t WHERE t.id = ANY (v_ids);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END
$function$;
REVOKE ALL ON FUNCTION support.purge_closed(integer) FROM PUBLIC;

-- ── what the next purge would delete ──
-- For the platform team to look before it runs: counts only, with no business, ticket or word in them, so the look is
-- not recorded. Of the tickets closed long enough ago: those the purge would delete, with their messages; those a hold
-- keeps; and those waiting on an undelivered event. A ticket someone holds locked at the moment of a run cannot be
-- known beforehand. No row unless the caller may read support.
CREATE FUNCTION support.count_purgeable(p_session_id uuid)
 RETURNS TABLE(tickets bigint, messages bigint, held bigint, awaiting_delivery bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT count(DISTINCT d.id) FILTER (WHERE NOT d.held AND NOT d.waiting),
         count(g.id) FILTER (WHERE NOT d.held AND NOT d.waiting),
         count(DISTINCT d.id) FILTER (WHERE d.held),
         count(DISTINCT d.id) FILTER (WHERE NOT d.held AND d.waiting)
    FROM identity.session_authority(p_session_id) s
    LEFT JOIN LATERAL (
      SELECT t.id, t.merchant_id, t.held_at IS NOT NULL AS held,
             EXISTS (SELECT 1 FROM jobs.outbox_events e
                      WHERE e.subject_ref = 'ticket:' || t.id AND e.state <> 'dispatched') AS waiting
        FROM support.tickets t
       WHERE t.state = 'closed' AND t.closed_at < now() - interval '24 months') d ON true
    LEFT JOIN support.messages g ON g.merchant_id = d.merchant_id AND g.ticket_id = d.id
   WHERE s.audience = 'platform' AND s.scope = 'full' AND 'platform.support.read' = ANY (s.permissions)
   GROUP BY s.audience;
$function$;
REVOKE ALL ON FUNCTION support.count_purgeable(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION support.count_purgeable(uuid) TO alphakolect_app;

INSERT INTO jobs.task_catalog (task, internal_function, kind, max_per_run, gate, owner_module, enabled) VALUES
  ('support.close_resolved', 'support.close_resolved(integer)', 'state_change', 1000,
   'tickets resolved more than 14 days ago', 'support', true),
  ('support.purge_closed', 'support.purge_closed(integer)', 'destructive', 1000,
   'tickets closed more than 24 months ago, with every event delivered', 'support', false);
INSERT INTO jobs.schedules (task, every_seconds) VALUES
  ('support.close_resolved', 86400), ('support.purge_closed', 86400);

-- ── J-11 again, with the two new arms; its grant is unchanged ──
CREATE OR REPLACE FUNCTION jobs.run_scheduled_task(p_task text, p_lease_token uuid, p_batch integer DEFAULT 100, p_subject_id uuid DEFAULT NULL)
 RETURNS TABLE(outcome text, subject_id uuid, processed integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_token uuid;
  v_until timestamptz;
  v_max integer;
  v_enabled boolean;
  v_bound integer;
  v_state text;
  v_count integer := 0;
  v_outcome text := 'done';
  v_due boolean;
  v_awaited boolean;
  v_days integer;
BEGIN
  IF p_batch IS NULL OR p_batch < 1 THEN
    RAISE EXCEPTION 'JOBS_TASK_REJECTED: the batch is at least 1' USING ERRCODE = 'check_violation';
  END IF;
  SELECT s.lease_token, s.lease_until INTO v_token, v_until FROM jobs.schedules s WHERE s.task = p_task
    FOR NO KEY UPDATE;
  IF NOT FOUND OR p_lease_token IS NULL OR v_token IS DISTINCT FROM p_lease_token OR v_until <= clock_timestamp() THEN
    RETURN QUERY SELECT 'stale'::text, NULL::uuid, 0;
    RETURN;
  END IF;
  SELECT c.max_per_run, c.enabled INTO v_max, v_enabled FROM jobs.task_catalog c WHERE c.task = p_task;
  IF NOT v_enabled THEN
    RAISE EXCEPTION 'JOBS_TASK_REJECTED: the task is disabled' USING ERRCODE = 'check_violation';
  END IF;
  v_bound := least(p_batch, v_max);

  CASE p_task
    WHEN 'jobs.purge_terminal', 'jobs.purge_dedupe_keys' THEN
      SELECT r.state INTO v_state FROM jobs.relay_state r WHERE r.id = 1 FOR SHARE;
      IF v_state <> 'running' THEN
        v_outcome := 'relay_held';
      ELSE
        IF p_task = 'jobs.purge_terminal' THEN
          v_count := jobs.purge_terminal(v_bound);
        ELSE
          v_count := jobs.purge_dedupe_keys(v_bound);
        END IF;
        IF v_count >= v_bound THEN
          v_outcome := 'bound_reached';
        END IF;
      END IF;
    WHEN 'support.fan_out_announcements' THEN
      SELECT r.state INTO v_state FROM jobs.relay_state r WHERE r.id = 1 FOR SHARE;
      IF v_state <> 'running' THEN
        v_outcome := 'relay_held';
      ELSE
        v_count := support.fan_out_announcements(v_bound);
        IF v_count >= v_bound THEN
          v_outcome := 'bound_reached';
        END IF;
      END IF;
    -- neither writes a notice or an event, so neither waits on the relay's hold
    WHEN 'support.close_resolved' THEN
      v_count := support.close_resolved(v_bound);
      IF v_count >= v_bound THEN
        v_outcome := 'bound_reached';
      END IF;
    WHEN 'support.purge_closed' THEN
      v_count := support.purge_closed(v_bound);
      IF v_count >= v_bound THEN
        v_outcome := 'bound_reached';
      END IF;
    WHEN 'notifications.purge_old' THEN
      v_count := notifications.purge_old(v_bound);
      IF v_count >= v_bound THEN
        v_outcome := 'bound_reached';
      END IF;
    WHEN 'jobs.purge_reminder_state' THEN
      SELECT q.due, q.copy_awaited, q.copy_waiting_days INTO v_due, v_awaited, v_days FROM jobs.purge_reminder_state() q;
      v_count := v_days;
      v_outcome := CASE WHEN v_days >= 7 THEN 'copy_waiting' WHEN v_awaited THEN 'copy_awaited'
                        WHEN v_due THEN 'purge_due' ELSE 'nothing' END;
    ELSE
      RAISE EXCEPTION 'JOBS_TASK_UNKNOWN' USING ERRCODE = 'check_violation';
  END CASE;

  RETURN QUERY SELECT v_outcome, p_subject_id, v_count;
END
$function$;
