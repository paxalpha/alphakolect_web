-- P10 slice 3: the scheduled restriction of overdue businesses. Safe to run twice: a restricted business is left as
-- it is. The scheduler only restricts; restoring follows a confirmed payment. Forward-only.

-- Owner-only: reached through the scheduler's arm.
CREATE FUNCTION billing.restrict_overdue(p_batch integer)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_due_before date := util.wat_date() - 7;
  v_held uuid[];
  v_sub record;
  v_count integer := 0;
BEGIN
  IF p_batch IS NULL OR p_batch < 1 OR p_batch > 5000 THEN
    RAISE EXCEPTION 'JOBS_TASK_REJECTED: the batch is 1 to 5000' USING ERRCODE = 'check_violation';
  END IF;
  -- Held first, passing over any a payment command holds: nothing is waited for, and those come next time.
  v_held := ARRAY(
    SELECT s.id FROM billing.subscriptions s
     WHERE s.status IN ('trial', 'active')
       AND EXISTS (SELECT 1 FROM billing.invoices i
                    WHERE i.merchant_id = s.merchant_id AND i.status = 'issued' AND i.billing_on < v_due_before)
     ORDER BY s.id
     LIMIT p_batch
       FOR NO KEY UPDATE SKIP LOCKED);
  -- Read again now they are held: a confirmation that committed meanwhile is seen here.
  FOR v_sub IN
    SELECT s.id, s.merchant_id, o.id AS invoice_id, o.billing_on
      FROM billing.subscriptions s
     CROSS JOIN LATERAL (SELECT i.id, i.billing_on FROM billing.invoices i
                          WHERE i.merchant_id = s.merchant_id AND i.status = 'issued' AND i.billing_on < v_due_before
                          ORDER BY i.billing_on, i.id LIMIT 1) o
     WHERE s.id = ANY (v_held)
     ORDER BY s.id
  LOOP
    UPDATE billing.subscriptions SET status = 'suspended', updated_at = now() WHERE id = v_sub.id;
    INSERT INTO billing.standing_changes (merchant_id, subscription_id, restricted, invoice_id, made_by)
    VALUES (v_sub.merchant_id, v_sub.id, true, v_sub.invoice_id, 'schedule');
    INSERT INTO audit.audit_events (merchant_id, action, target_type, target_id, outcome, summary)
    VALUES (v_sub.merchant_id, 'billing.restricted', 'billing_invoice', v_sub.invoice_id::text, 'success',
            jsonb_build_object('billingOn', v_sub.billing_on::text));
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END
$fn$;
REVOKE ALL ON FUNCTION billing.restrict_overdue(integer) FROM PUBLIC;

INSERT INTO jobs.task_catalog (task, internal_function, kind, max_per_run, gate, owner_module) VALUES
  ('billing.restrict_overdue', 'billing.restrict_overdue(integer)', 'state_change', 5000, NULL, 'billing');
INSERT INTO jobs.schedules (task, every_seconds) VALUES ('billing.restrict_overdue', 3600);

-- The scheduler's function as the notices' retention left it, with one arm added.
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
    ELSE
      RAISE EXCEPTION 'JOBS_TASK_UNKNOWN' USING ERRCODE = 'check_violation';
  END CASE;

  RETURN QUERY SELECT v_outcome, p_subject_id, v_count;
END
$function$;
