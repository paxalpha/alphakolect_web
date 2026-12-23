-- P12 platform services, second slice: the scheduler and the relay's hold and release
-- (docs/architecture/P12_IMPLEMENTATION_PLAN.md §4.7, §20.5, §20.6; P12_FUNCTION_MANIFEST.md rows J-10 to J-12 and J-15
-- to J-17). Only the tasks whose functions exist are listed; each later slice adds its own rows and arms.
--
-- The scheduler connects as alphakolect_core_jobs (created by the role bootstrap, which must be run again before this
-- migration on a cluster made earlier). It may execute three functions and nothing else: claim a due task, run it,
-- record what happened. Hold and release are the database owner's, like every operator command. Forward-only; earlier
-- migrations untouched.

-- A cluster made before this role existed: say what to do, before anything is created.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'alphakolect_core_jobs') THEN
    RAISE EXCEPTION 'the role alphakolect_core_jobs does not exist: run the role bootstrap (packages/db/sql/bootstrap) with its password, then migrate'
      USING ERRCODE = 'undefined_object';
  END IF;
END
$$;

-- ── the allow-list of tasks, changed only by migration ──
CREATE TABLE jobs.task_catalog (
  task              text NOT NULL,
  internal_function text NOT NULL,
  kind              text NOT NULL,
  max_per_run       integer NOT NULL,
  gate              text,
  restriction_class text NOT NULL DEFAULT 'none',
  owner_module      text NOT NULL,
  enabled           boolean NOT NULL DEFAULT true,
  CONSTRAINT task_catalog_pkey PRIMARY KEY (task),
  CONSTRAINT task_catalog_kind_valid CHECK (kind IN ('read', 'state_change', 'destructive')),
  CONSTRAINT task_catalog_bound_valid CHECK (max_per_run BETWEEN 1 AND 5000),
  CONSTRAINT task_catalog_destructive_gated CHECK (kind <> 'destructive' OR gate IS NOT NULL)
);
INSERT INTO jobs.task_catalog (task, internal_function, kind, max_per_run, gate, owner_module) VALUES
  ('jobs.purge_terminal', 'jobs.purge_terminal(integer)', 'destructive', 5000,
   'terminal events past 30 days (dead: 90), relay running', 'jobs'),
  ('jobs.purge_dedupe_keys', 'jobs.purge_dedupe_keys(integer)', 'destructive', 5000,
   'keys past their TTL whose event is gone, relay running', 'jobs'),
  ('jobs.purge_reminder_state', 'jobs.purge_reminder_state()', 'read', 1, NULL, 'audit');

-- ── one schedule row per task ──
CREATE TABLE jobs.schedules (
  task          text NOT NULL,
  every_seconds integer NOT NULL,
  next_run_at   timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  lease_until   timestamptz(6),
  lease_token   uuid,
  last_run_at   timestamptz(6),
  last_result   jsonb,
  CONSTRAINT schedules_pkey PRIMARY KEY (task),
  CONSTRAINT schedules_task_fkey FOREIGN KEY (task) REFERENCES jobs.task_catalog (task)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT schedules_interval_valid CHECK (every_seconds BETWEEN 60 AND 2678400),
  CONSTRAINT schedules_lease_both CHECK ((lease_until IS NULL) = (lease_token IS NULL))
);
INSERT INTO jobs.schedules (task, every_seconds) VALUES
  ('jobs.purge_terminal', 86400),
  ('jobs.purge_dedupe_keys', 86400),
  ('jobs.purge_reminder_state', 86400);

REVOKE ALL ON jobs.task_catalog, jobs.schedules
  FROM PUBLIC, alphakolect_app, alphakolect_worker, alphakolect_readonly, alphakolect_core_jobs;

-- ── why the relay was last held ──
ALTER TABLE jobs.relay_state ADD COLUMN reason text;

-- ── J-16: hold the relay ──
-- Nothing is claimed, completed or purged until a release. The epoch rises, so every lease taken before is void, also
-- after the release. Holding a held relay raises the epoch again. Returns the new epoch.
CREATE FUNCTION jobs.relay_hold(p_reason text)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_reason text := btrim(coalesce(p_reason, ''));
  v_epoch bigint;
BEGIN
  IF v_reason = '' OR length(v_reason) > 200 THEN
    RAISE EXCEPTION 'JOBS_HOLD_REJECTED: give a reason of at most 200 characters' USING ERRCODE = 'check_violation';
  END IF;
  SELECT r.epoch INTO v_epoch FROM jobs.relay_state r WHERE r.id = 1 FOR NO KEY UPDATE;
  UPDATE jobs.relay_state SET state = 'held', epoch = v_epoch + 1, reason = v_reason, changed_at = now() WHERE id = 1;
  RETURN v_epoch + 1;
END
$function$;

-- ── J-17: release the relay ──
-- Only the epoch the operator names, so a release decided before a later hold does nothing ('stale').
CREATE FUNCTION jobs.relay_release(p_epoch bigint)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_epoch bigint;
BEGIN
  SELECT r.epoch INTO v_epoch FROM jobs.relay_state r WHERE r.id = 1 FOR NO KEY UPDATE;
  IF p_epoch IS DISTINCT FROM v_epoch THEN
    RETURN 'stale';
  END IF;
  UPDATE jobs.relay_state SET state = 'running', changed_at = now() WHERE id = 1;
  RETURN 'released';
END
$function$;

-- ── J-15: is the audit purge due, and is a report copy awaited ──
-- Reads only; the purge itself stays an operator command on the operator's machine (§4.7). 'due' from the first weekday
-- of the month in Lagos for seven days, so a scheduler that was down that day still says it. A public holiday counts as
-- a weekday.
CREATE FUNCTION jobs.purge_reminder_state()
 RETURNS TABLE(due boolean, copy_awaited boolean, copy_waiting_days integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_today date := (now() AT TIME ZONE 'Africa/Lagos')::date;
  v_first date;
BEGIN
  v_first := date_trunc('month', v_today)::date;
  v_first := v_first + CASE extract(isodow FROM v_first)::integer WHEN 6 THEN 2 WHEN 7 THEN 1 ELSE 0 END;
  RETURN QUERY SELECT
    v_today BETWEEN v_first AND v_first + 6,
    EXISTS (SELECT 1 FROM audit.purge_report_requests q WHERE q.state = 'open'),
    coalesce((SELECT floor(extract(epoch FROM now() - min(p.confirmed_at)) / 86400)::integer
                FROM audit.purge_reports p
               WHERE p.delivered_at IS NULL AND p.withdrawn_at IS NULL AND p.lost_at IS NULL), 0);
END
$function$;

-- ── J-10: claim one due task ──
-- SKIP LOCKED: two schedulers never hold one task, and neither waits. An expired lease is claimed again.
CREATE FUNCTION jobs.claim_schedule(p_lease_seconds integer)
 RETURNS TABLE(task text, lease_token uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
#variable_conflict use_column
BEGIN
  IF p_lease_seconds IS NULL OR p_lease_seconds < 1 OR p_lease_seconds > 900 THEN
    RAISE EXCEPTION 'JOBS_CLAIM_REJECTED: the lease is 1 to 900 seconds' USING ERRCODE = 'check_violation';
  END IF;
  RETURN QUERY
  WITH due AS (
    SELECT s.task FROM jobs.schedules s JOIN jobs.task_catalog c ON c.task = s.task
     WHERE c.enabled AND s.next_run_at <= now() AND (s.lease_until IS NULL OR s.lease_until <= now())
     ORDER BY s.next_run_at, s.task
     LIMIT 1
       FOR NO KEY UPDATE OF s SKIP LOCKED)
  UPDATE jobs.schedules s
     SET lease_until = now() + make_interval(secs => p_lease_seconds), lease_token = util.uuid_v7()
    FROM due
   WHERE s.task = due.task
  RETURNING s.task, s.lease_token;
END
$function$;

-- ── J-11: run the claimed task ──
-- The caller names a task and its lease, a batch and (for a later per-subject task) a subject: never a predicate, a row
-- list or a function. The bound is the smaller of the batch and the catalog's. Each task is one arm; a row with no arm is
-- refused. Outcomes: 'done', 'bound_reached', 'relay_held', 'nothing', 'purge_due', 'copy_awaited', 'copy_waiting' (seven
-- days or more without the owner's receipt), 'stale' (the lease is not the caller's).
CREATE FUNCTION jobs.run_scheduled_task(p_task text, p_lease_token uuid, p_batch integer DEFAULT 100, p_subject_id uuid DEFAULT NULL)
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

-- ── J-12: record the run and schedule the next ──
-- A result is an outcome code and a count: an id, a name or an amount is refused by the closed shape.
CREATE FUNCTION jobs.record_schedule_run(p_task text, p_lease_token uuid, p_result jsonb)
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
     SET last_run_at = now(), last_result = p_result,
         -- A run that reached its bound has more to do: again in a minute, or a backlog would only grow.
         next_run_at = now() + make_interval(secs => CASE WHEN p_result ->> 'outcome' = 'bound_reached' THEN 60
                                                          ELSE v_every END),
         lease_until = NULL, lease_token = NULL
   WHERE task = p_task;
END
$function$;

-- ── who may execute ──
-- Owner-only unless granted here.
REVOKE ALL ON FUNCTION jobs.relay_hold(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION jobs.relay_release(bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION jobs.purge_reminder_state() FROM PUBLIC;
REVOKE ALL ON FUNCTION jobs.claim_schedule(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION jobs.run_scheduled_task(text, uuid, integer, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION jobs.record_schedule_run(text, uuid, jsonb) FROM PUBLIC;
GRANT USAGE ON SCHEMA jobs TO alphakolect_core_jobs;
GRANT EXECUTE ON FUNCTION jobs.claim_schedule(integer) TO alphakolect_core_jobs;
GRANT EXECUTE ON FUNCTION jobs.run_scheduled_task(text, uuid, integer, uuid) TO alphakolect_core_jobs;
GRANT EXECUTE ON FUNCTION jobs.record_schedule_run(text, uuid, jsonb) TO alphakolect_core_jobs;
