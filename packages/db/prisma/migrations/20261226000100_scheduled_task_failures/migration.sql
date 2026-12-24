-- A scheduled task that fails must be visible: until now only a success was recorded, so a task failing on every run
-- kept showing its last success. Retry and the lease are unchanged: a failed task keeps its lease, and is claimed again
-- when the lease ends. Forward-only; earlier migrations untouched.

ALTER TABLE jobs.schedules
  ADD COLUMN last_failure_at      timestamptz(6),
  ADD COLUMN last_error_code      text,
  ADD COLUMN consecutive_failures integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT schedules_error_code_valid CHECK (last_error_code IS NULL OR last_error_code ~ '^[a-z][a-z0-9_]{1,63}$'),
  ADD CONSTRAINT schedules_failures_valid CHECK (consecutive_failures >= 0);

-- ── a claimed task failed ──
-- A code, never a message (which can quote a row). Only the holder of the current lease; the lease and the next run are
-- left as they are.
CREATE FUNCTION jobs.record_schedule_failure(p_task text, p_lease_token uuid, p_error_code text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_token uuid;
BEGIN
  IF p_error_code IS NULL OR p_error_code !~ '^[a-z][a-z0-9_]{1,63}$' THEN
    RAISE EXCEPTION 'JOBS_PAYLOAD_REJECTED: the error must be a code' USING ERRCODE = 'check_violation';
  END IF;
  SELECT s.lease_token INTO v_token FROM jobs.schedules s WHERE s.task = p_task FOR NO KEY UPDATE;
  IF NOT FOUND OR p_lease_token IS NULL OR v_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'JOBS_SCHEDULE_STALE' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  UPDATE jobs.schedules
     SET last_failure_at = now(), last_error_code = p_error_code, consecutive_failures = consecutive_failures + 1
   WHERE task = p_task;
END
$function$;

-- ── J-12, as before, and a success ends the run of failures ──
CREATE OR REPLACE FUNCTION jobs.record_schedule_run(p_task text, p_lease_token uuid, p_result jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_token uuid;
  v_every integer;
BEGIN
  PERFORM jobs.assert_payload(
    '{"outcome": {"type": "string", "required": true, "max": 40}, "processed": {"type": "integer"}}'::jsonb, p_result);
  IF (p_result ->> 'outcome') !~ '^[a-z][a-z_]{1,39}$' THEN
    RAISE EXCEPTION 'JOBS_PAYLOAD_REJECTED: the outcome must be a code' USING ERRCODE = 'check_violation';
  END IF;
  SELECT s.lease_token, s.every_seconds INTO v_token, v_every FROM jobs.schedules s WHERE s.task = p_task
    FOR NO KEY UPDATE;
  IF NOT FOUND OR p_lease_token IS NULL OR v_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'JOBS_SCHEDULE_STALE' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  UPDATE jobs.schedules
     SET last_run_at = now(), last_result = p_result, consecutive_failures = 0,
         -- A run that reached its bound has more to do: again in a minute, or a backlog would only grow.
         next_run_at = now() + make_interval(secs => CASE WHEN p_result ->> 'outcome' = 'bound_reached' THEN 60
                                                          ELSE v_every END),
         lease_until = NULL, lease_token = NULL
   WHERE task = p_task;
END
$function$;

REVOKE ALL ON FUNCTION jobs.record_schedule_failure(text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.record_schedule_failure(text, uuid, text) TO alphakolect_core_jobs;
