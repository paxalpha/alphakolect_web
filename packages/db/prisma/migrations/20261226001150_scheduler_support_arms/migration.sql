-- 20261225000200 replaced the scheduler's function without the two ticket tasks of 20261224020400, which runs before
-- it: on a fresh database both arms would be gone without an error. This is that function as it stands, with the two
-- arms back. Nothing else changes: deletion stays switched off in the task catalog.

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
    ELSE
      RAISE EXCEPTION 'JOBS_TASK_UNKNOWN' USING ERRCODE = 'check_violation';
  END CASE;

  RETURN QUERY SELECT v_outcome, p_subject_id, v_count;
END
$function$;
