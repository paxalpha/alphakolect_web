-- A claimed task's failure reported twice under one lease is one failure: the count of failures in a row counted each
-- report. The lease that was reported is remembered; a new claim has a new token. Forward-only; earlier migrations
-- untouched.

ALTER TABLE jobs.schedules ADD COLUMN failed_lease_token uuid;

CREATE OR REPLACE FUNCTION jobs.record_schedule_failure(p_task text, p_lease_token uuid, p_error_code text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_token uuid;
  v_reported uuid;
BEGIN
  IF p_error_code IS NULL OR p_error_code !~ '^[a-z][a-z0-9_]{1,63}$' THEN
    RAISE EXCEPTION 'JOBS_PAYLOAD_REJECTED: the error must be a code' USING ERRCODE = 'check_violation';
  END IF;
  SELECT s.lease_token, s.failed_lease_token INTO v_token, v_reported
    FROM jobs.schedules s WHERE s.task = p_task FOR NO KEY UPDATE;
  IF NOT FOUND OR p_lease_token IS NULL OR v_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'JOBS_SCHEDULE_STALE' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  -- The same claim again (a caller that did not learn its first report was kept): already counted.
  IF v_reported = p_lease_token THEN
    RETURN;
  END IF;
  UPDATE jobs.schedules
     SET last_failure_at = now(), last_error_code = p_error_code, consecutive_failures = consecutive_failures + 1,
         failed_lease_token = p_lease_token
   WHERE task = p_task;
END
$function$;
