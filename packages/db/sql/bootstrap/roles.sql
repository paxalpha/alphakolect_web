-- Cluster-level database roles (TARGET_ARCHITECTURE §19, ADR-6).
--
-- Run ONCE per PostgreSQL cluster (and again to rotate passwords), BEFORE migrations, as a superuser, or, where the
-- service gives none (a managed database), as its administrator: a role with CREATEROLE and CREATEDB.
-- Idempotent: creates the roles if missing, otherwise re-applies attributes and passwords.
--
-- Passwords are read from session settings so they never appear in this file:
--   alphakolect.migrator_password, alphakolect.app_password, alphakolect.worker_password,
--   alphakolect.readonly_password, alphakolect.core_jobs_password, alphakolect.platform_password
-- (bootstrap.psql sets them from psql variables; the test harness sets them with set_config()).
--
--   alphakolect_migrator  owns every schema/table/function; applies migrations. Not a superuser.
--   alphakolect_app       the API's role: data access only, row-level security always applies
--                         (NOBYPASSRLS, never a table owner). Per-table grants come from migrations.
--   alphakolect_worker    the background worker's role (P9-R1): only the worker's functions, which act on what
--                         a provider confirmed. The API cannot call them; the worker cannot call the API's.
--   alphakolect_core_jobs the scheduler's role (P12 §20.6): only the schedule entry points. No table, no API function.
--   alphakolect_platform  the relay's role (P12 §20.6): claim, record and retry events. No table, no API function.
--   alphakolect_readonly  reporting/support: SELECT only (grants and policies come from migrations).

DO $$
DECLARE
  r record;
  -- Only a superuser may so much as name SUPERUSER, REPLICATION or BYPASSRLS in ALTER ROLE, even to refuse them.
  is_super boolean := (SELECT rolsuper FROM pg_roles WHERE rolname = current_user);
BEGIN
  FOR r IN
    SELECT *
    FROM (VALUES
      ('alphakolect_migrator', current_setting('alphakolect.migrator_password', true)),
      ('alphakolect_app',      current_setting('alphakolect.app_password', true)),
      ('alphakolect_worker',   current_setting('alphakolect.worker_password', true)),
      ('alphakolect_readonly', current_setting('alphakolect.readonly_password', true)),
      ('alphakolect_core_jobs', current_setting('alphakolect.core_jobs_password', true)),
      ('alphakolect_platform', current_setting('alphakolect.platform_password', true))
    ) AS t(role_name, role_password)
  LOOP
    IF coalesce(length(r.role_password), 0) < 16 THEN
      RAISE EXCEPTION 'A password of at least 16 characters is required for role %', r.role_name;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r.role_name) THEN
      EXECUTE format('CREATE ROLE %I', r.role_name);
    END IF;

    -- Same attributes for all of them: can log in, nothing else.
    EXECUTE format(
      CASE WHEN is_super
        THEN 'ALTER ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L'
        ELSE 'ALTER ROLE %I LOGIN NOCREATEDB NOCREATEROLE PASSWORD %L'
      END,
      r.role_name, r.role_password
    );
    -- What an administrator without superuser cannot take away, it must not find.
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r.role_name AND (rolsuper OR rolreplication OR rolbypassrls)) THEN
      RAISE EXCEPTION 'Role % is a superuser, may replicate or bypasses row security: a superuser must take that away', r.role_name;
    END IF;
  END LOOP;
END
$$;

-- The background roles belong to no role, and no role belongs to them (P9 §16.4 condition 9). The block above re-applies attributes and
-- passwords but removes no membership that already exists, and a membership (pg_read_all_data, a login role granted to it, anything)
-- would give it more than its functions. Each is revoked, by the grantor that made it, so a re-run of this file restores the
-- state a fresh cluster has. The other roles are not touched here.
DO $$
DECLARE
  m record;
BEGIN
  FOR m IN
    SELECT granted.rolname AS granted_role, member.rolname AS member_role, grantor.rolname AS grantor_role
      FROM pg_auth_members am
      JOIN pg_roles granted ON granted.oid = am.roleid
      JOIN pg_roles member ON member.oid = am.member
      JOIN pg_roles grantor ON grantor.oid = am.grantor
     WHERE (granted.rolname IN ('alphakolect_worker', 'alphakolect_core_jobs', 'alphakolect_platform')
        OR member.rolname IN ('alphakolect_worker', 'alphakolect_core_jobs', 'alphakolect_platform'))
       -- PostgreSQL gives whoever creates a role the right to administer it, and nothing of the role itself. Where there
       -- is no superuser the database's administrator holds that, and only a superuser could take it away.
       AND NOT (am.admin_option AND NOT am.inherit_option AND NOT am.set_option AND member.rolcreaterole)
  LOOP
    EXECUTE format('REVOKE %I FROM %I GRANTED BY %I', m.granted_role, m.member_role, m.grantor_role);
    RAISE NOTICE 'Revoked a membership of a background role (role %, member %)', m.granted_role, m.member_role;
  END LOOP;
END
$$;
