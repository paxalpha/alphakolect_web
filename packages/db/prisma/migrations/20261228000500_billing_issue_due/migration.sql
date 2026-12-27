-- P10: the scheduled run of issuing, hourly, so that a date is billed within an hour of starting. It does nothing while
-- switched off. It waits for no lock: a business or subscription somebody holds is taken the next time. The scheduler's
-- function is the one of 20261226001150, with every arm it has, and this one added. Forward-only.

CREATE FUNCTION billing.issue_due(p_batch integer)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_today date := util.wat_date();
  v_merchants uuid[];
  v_sub record;
  v_one record;
  v_count integer := 0;
BEGIN
  IF p_batch IS NULL OR p_batch < 1 OR p_batch > 5000 THEN
    RAISE EXCEPTION 'JOBS_TASK_REJECTED: the batch is 1 to 5000' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT (SELECT a.enabled FROM billing.automatic_issuing a WHERE a.id = 1) THEN
    RETURN 0;
  END IF;
  -- The businesses first, as the button holds them, so that none is deactivated while it is billed.
  v_merchants := ARRAY(
    SELECT m.id FROM tenancy.merchants m
     WHERE EXISTS (SELECT 1 FROM billing.subscriptions s
                    WHERE s.merchant_id = m.id AND s.status <> 'cancelled'
                      AND (s.next_invoice_on <= v_today OR billing.has_waiting_price(s.id)))
     ORDER BY m.id
     LIMIT p_batch
       FOR SHARE SKIP LOCKED);
  FOR v_sub IN
    SELECT s.id FROM billing.subscriptions s
     WHERE s.merchant_id = ANY (v_merchants) AND s.status <> 'cancelled'
       AND (s.next_invoice_on <= v_today OR billing.has_waiting_price(s.id))
     ORDER BY s.id
       FOR NO KEY UPDATE SKIP LOCKED
  LOOP
    SELECT * INTO v_one FROM billing.issue_subscription_locked(v_sub.id, NULL, NULL, NULL, NULL, NULL);
    UPDATE billing.subscriptions s
       SET next_invoice_on = v_one.next_on,
           status = CASE WHEN s.status = 'trial' AND v_one.billed THEN 'active' ELSE s.status END,
           updated_at = now()
     WHERE s.id = v_sub.id;
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END
$fn$;
REVOKE ALL ON FUNCTION billing.issue_due(integer) FROM PUBLIC;

INSERT INTO jobs.task_catalog (task, internal_function, kind, max_per_run, gate, owner_module) VALUES
  ('billing.issue_due', 'billing.issue_due(integer)', 'state_change', 500, NULL, 'billing');
INSERT INTO jobs.schedules (task, every_seconds) VALUES ('billing.issue_due', 3600);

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
    WHEN 'billing.restrict_overdue' THEN
      v_count := billing.restrict_overdue(v_bound);
      IF v_count >= v_bound THEN
        v_outcome := 'bound_reached';
      END IF;
    WHEN 'jobs.purge_reminder_state' THEN
      SELECT q.due, q.copy_awaited, q.copy_waiting_days INTO v_due, v_awaited, v_days FROM jobs.purge_reminder_state() q;
      v_count := v_days;
      v_outcome := CASE WHEN v_days >= 7 THEN 'copy_waiting' WHEN v_awaited THEN 'copy_awaited'
                        WHEN v_due THEN 'purge_due' ELSE 'nothing' END;
    -- Last of the arms: it waits for no lock, so it may follow the ones that write before they are done.
    WHEN 'billing.issue_due' THEN
      v_count := billing.issue_due(v_bound);
      IF v_count >= v_bound THEN
        v_outcome := 'bound_reached';
      END IF;
    ELSE
      RAISE EXCEPTION 'JOBS_TASK_UNKNOWN' USING ERRCODE = 'check_violation';
  END CASE;

  RETURN QUERY SELECT v_outcome, p_subject_id, v_count;
END
$function$;
