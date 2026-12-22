-- P10 step 0a (implementation plan rev 9, section 23.12): shared WAT business calendar.
BEGIN;

CREATE FUNCTION "util"."wat_date"(p_at timestamptz DEFAULT now())
RETURNS date
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT (p_at AT TIME ZONE 'Africa/Lagos')::date
$fn$;

CREATE FUNCTION "util"."wat_midnight"(p_date date)
RETURNS timestamptz
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT p_date::timestamp AT TIME ZONE 'Africa/Lagos'
$fn$;

REVOKE ALL ON FUNCTION "util"."wat_date"(timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION "util"."wat_midnight"(date) FROM PUBLIC;

COMMIT;
