-- P12 platform services, third slice: a person's own notices (P12_FUNCTION_MANIFEST.md N-01 to N-04).
--
-- Every function takes the session and answers only for it: the person, the audience and the business the session
-- validates to now (none for platform staff). Another person's or business's notice is 'not_found'. The application
-- holds no privilege on the table. Only a full session counts: one that may only enrol a second factor answers as no
-- session would, here as in the API. Forward-only; earlier migrations untouched.

GRANT USAGE ON SCHEMA notifications TO alphakolect_app;

-- ── N-01: the list, newest first ──
-- One row more than p_limit when another page follows; p_before_at and p_before_id continue after a row.
CREATE FUNCTION notifications.list_notifications(p_session_id uuid, p_unread_only boolean, p_before_at timestamptz, p_before_id uuid, p_limit integer)
 RETURNS TABLE(id uuid, type text, title text, body text, read_at timestamptz, created_at timestamptz)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT n.id, n.type, n.title, n.body, n.read_at, n.created_at
    FROM identity.validate_session(p_session_id) v
    JOIN notifications.notifications n
      ON n.identity_id = v.identity_id AND n.audience = v.audience AND n.merchant_id IS NOT DISTINCT FROM v.merchant_id
   WHERE v.scope = 'full' AND (NOT coalesce(p_unread_only, false) OR n.read_at IS NULL)
     AND (p_before_at IS NULL OR (n.created_at, n.id) < (p_before_at, p_before_id))
   ORDER BY n.created_at DESC, n.id DESC
   LIMIT least(greatest(p_limit, 1), 100) + 1;
$function$;

-- ── N-02: how many are unread ──
CREATE FUNCTION notifications.unread_count(p_session_id uuid)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT count(*)::integer
    FROM identity.validate_session(p_session_id) v
    JOIN notifications.notifications n
      ON n.identity_id = v.identity_id AND n.audience = v.audience AND n.merchant_id IS NOT DISTINCT FROM v.merchant_id
   WHERE v.scope = 'full' AND n.read_at IS NULL;
$function$;

-- ── N-03: mark one read ──
-- 'read' (also when it already was: the first time is kept), or 'not_found'.
CREATE FUNCTION notifications.mark_read(p_session_id uuid, p_notification_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_count integer;
BEGIN
  UPDATE notifications.notifications n SET read_at = coalesce(n.read_at, now())
    FROM identity.validate_session(p_session_id) v
   WHERE v.scope = 'full' AND n.id = p_notification_id AND n.identity_id = v.identity_id AND n.audience = v.audience
     AND n.merchant_id IS NOT DISTINCT FROM v.merchant_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN CASE WHEN v_count = 1 THEN 'read' ELSE 'not_found' END;
END
$function$;

-- ── N-04: mark all read ──
-- A row another request is writing now is left to it. Returns how many this call marked.
CREATE FUNCTION notifications.mark_all_read(p_session_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_count integer;
BEGIN
  WITH mine AS (
    SELECT n.id FROM notifications.notifications n
      JOIN identity.validate_session(p_session_id) v
        ON n.identity_id = v.identity_id AND n.audience = v.audience AND n.merchant_id IS NOT DISTINCT FROM v.merchant_id
     WHERE v.scope = 'full' AND n.read_at IS NULL
       FOR NO KEY UPDATE OF n SKIP LOCKED)
  UPDATE notifications.notifications n SET read_at = now() FROM mine WHERE n.id = mine.id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END
$function$;

REVOKE ALL ON FUNCTION notifications.list_notifications(uuid, boolean, timestamptz, uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION notifications.unread_count(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION notifications.mark_read(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION notifications.mark_all_read(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION notifications.list_notifications(uuid, boolean, timestamptz, uuid, integer) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION notifications.unread_count(uuid) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION notifications.mark_read(uuid, uuid) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION notifications.mark_all_read(uuid) TO alphakolect_app;
