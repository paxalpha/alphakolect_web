-- An event that keeps killing its worker is marked dead inside jobs.claim_events, which returns only what it claimed, so
-- nothing was logged. The relay now asks for the events dead that way that it has not yet reported, and logs each.
-- jobs.claim_events is unchanged. Forward-only; earlier migrations untouched.

ALTER TABLE jobs.outbox_events ADD COLUMN dead_reported_at timestamptz(6);

CREATE INDEX outbox_events_unreported_idx ON jobs.outbox_events (terminal_at, id)
  WHERE state = 'dead' AND error_code = 'attempts_exhausted' AND dead_reported_at IS NULL;

-- Each event is handed out once. SKIP LOCKED: two relays never report one event, and neither waits.
CREATE FUNCTION jobs.report_dead_events(p_limit integer)
 RETURNS TABLE(event_id uuid, event_name text, schema_version integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
#variable_conflict use_column
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'JOBS_CLAIM_REJECTED: the limit is 1 to 100' USING ERRCODE = 'check_violation';
  END IF;
  RETURN QUERY
  WITH unreported AS (
    SELECT o.id FROM jobs.outbox_events o
     WHERE o.state = 'dead' AND o.error_code = 'attempts_exhausted' AND o.dead_reported_at IS NULL
     ORDER BY o.terminal_at, o.id
     LIMIT p_limit
       FOR NO KEY UPDATE SKIP LOCKED)
  UPDATE jobs.outbox_events o
     SET dead_reported_at = now()
    FROM unreported
   WHERE o.id = unreported.id
  RETURNING o.id, o.event_name, o.schema_version;
END
$function$;

REVOKE ALL ON FUNCTION jobs.report_dead_events(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.report_dead_events(integer) TO alphakolect_platform;
