-- P10 slice 4: the scheduler runs the notice sweep every five minutes, one notice a run; while it says there is more
-- the jobs worker runs it again. It has an entry of its own: it adds outbox events, waiting for their subject's lock,
-- while the announcements task writes notifications itself, and the lock order allows no such wait after that write
-- in one function. Forward-only.

INSERT INTO jobs.task_catalog (task, internal_function, kind, max_per_run, gate, owner_module) VALUES
  ('billing.queue_notices', 'billing.queue_next_notice()', 'state_change', 1, NULL, 'billing');
INSERT INTO jobs.schedules (task, every_seconds) VALUES ('billing.queue_notices', 300);

-- As jobs.run_scheduled_task: the caller's lease, and a task that is switched on.
CREATE FUNCTION jobs.run_notice_task(p_task text, p_lease_token uuid, p_batch integer DEFAULT 100,
  p_subject_id uuid DEFAULT NULL)
RETURNS TABLE (outcome text, subject_id uuid, processed integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
#variable_conflict use_column
DECLARE
  v_token uuid;
  v_until timestamptz;
  v_enabled boolean;
  v_count integer;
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
  IF p_task <> 'billing.queue_notices' THEN
    RAISE EXCEPTION 'JOBS_TASK_UNKNOWN' USING ERRCODE = 'check_violation';
  END IF;
  SELECT c.enabled INTO v_enabled FROM jobs.task_catalog c WHERE c.task = p_task;
  IF NOT v_enabled THEN
    RAISE EXCEPTION 'JOBS_TASK_REJECTED: the task is disabled' USING ERRCODE = 'check_violation';
  END IF;
  v_count := billing.queue_next_notice();
  RETURN QUERY SELECT CASE WHEN v_count > 0 THEN 'bound_reached' ELSE 'done' END, p_subject_id, v_count;
END
$fn$;
REVOKE ALL ON FUNCTION jobs.run_notice_task(text, uuid, integer, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.run_notice_task(text, uuid, integer, uuid) TO alphakolect_core_jobs;
