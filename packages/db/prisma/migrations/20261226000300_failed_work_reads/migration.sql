-- The platform team sees background work that has failed: events dead for good, and each scheduled task's last success
-- and last failure. Read-only, each look recorded. An event's payload, subject and dedupe key are never returned: they
-- can hold a customer's details. Of a business, only its id and name. Forward-only; earlier migrations untouched.

INSERT INTO identity.permission_catalog (identifier, scope, grantable, description) VALUES
  ('platform.jobs.read', 'platform', true, 'See background work that failed: dead events and scheduled tasks.');

INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('platform.dead_events_read', 'success', 'sensitive_read', NULL,
   '{"limit": {"type": "integer"}, "continued": {"type": "boolean"}}'),
  ('platform.scheduled_tasks_read', 'success', 'sensitive_read', NULL, '{}');

-- ── dead events, newest first; each page is recorded before it is returned ──
CREATE FUNCTION jobs.list_dead_events(p_session_id uuid, p_before_at timestamptz, p_before_id uuid, p_limit integer, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, id uuid, event_name text, schema_version integer, merchant_id uuid, merchant_name text, error_code text, attempts integer, created_at timestamptz, failed_at timestamptz)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
BEGIN
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::text, NULL::integer, NULL::uuid, NULL::text, NULL::text, NULL::integer, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  IF tenancy.assert_authority(p_session_id, 'platform.jobs.read') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::text, NULL::integer, NULL::uuid, NULL::text, NULL::text, NULL::integer, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (NULL, v_actor_identity, 'platform', v_actor, 'platform.dead_events_read', NULL, NULL, 'success',
          p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('limit', p_limit, 'continued', p_before_id IS NOT NULL));
  RETURN QUERY
  SELECT 'ok', e.id, e.event_name, e.schema_version, e.merchant_id, m.name, e.error_code, e.attempts, e.created_at,
         e.terminal_at
    FROM jobs.outbox_events e LEFT JOIN tenancy.merchants m ON m.id = e.merchant_id
   WHERE e.state = 'dead'
     AND (p_before_at IS NULL OR (e.terminal_at, e.id) < (p_before_at, p_before_id))
   ORDER BY e.terminal_at DESC, e.id DESC
   LIMIT least(greatest(p_limit, 1), 100) + 1;
END
$function$;

-- ── the scheduled tasks; recorded before they are returned ──
-- Overdue: enabled, and due for more than 15 minutes (longer than a lease and several passes). A task that fails on every
-- run becomes overdue, and so does every task when no scheduler runs.
CREATE FUNCTION jobs.list_scheduled_tasks(p_session_id uuid, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, task text, enabled boolean, every_seconds integer, next_run_at timestamptz, last_success_at timestamptz, last_outcome text, last_failure_at timestamptz, last_error_code text, consecutive_failures integer, overdue boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
BEGIN
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::text, NULL::boolean, NULL::integer, NULL::timestamptz, NULL::timestamptz, NULL::text, NULL::timestamptz, NULL::text, NULL::integer, NULL::boolean;
    RETURN;
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  IF tenancy.assert_authority(p_session_id, 'platform.jobs.read') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::text, NULL::boolean, NULL::integer, NULL::timestamptz, NULL::timestamptz, NULL::text, NULL::timestamptz, NULL::text, NULL::integer, NULL::boolean;
    RETURN;
  END IF;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (NULL, v_actor_identity, 'platform', v_actor, 'platform.scheduled_tasks_read', NULL, NULL, 'success',
          p_ip, left(p_user_agent, 512), p_request_id, '{}');
  RETURN QUERY
  SELECT 'ok', s.task, c.enabled, s.every_seconds, s.next_run_at, s.last_run_at, s.last_result ->> 'outcome',
         s.last_failure_at, s.last_error_code, s.consecutive_failures,
         c.enabled AND s.next_run_at < now() - interval '15 minutes'
    FROM jobs.schedules s JOIN jobs.task_catalog c ON c.task = s.task
   ORDER BY s.task;
END
$function$;

REVOKE ALL ON FUNCTION jobs.list_dead_events(uuid, timestamptz, uuid, integer, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION jobs.list_scheduled_tasks(uuid, text, text, text) FROM PUBLIC;
GRANT USAGE ON SCHEMA jobs TO alphakolect_app;
GRANT EXECUTE ON FUNCTION jobs.list_dead_events(uuid, timestamptz, uuid, integer, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION jobs.list_scheduled_tasks(uuid, text, text, text) TO alphakolect_app;
