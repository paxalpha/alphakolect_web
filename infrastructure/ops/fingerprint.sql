-- A missing access list means the owner's default, which a dump may write out in full: both are read as the default.
-- Read-only. One line per item: name|value. Used to compare a restored database with its source
-- (infrastructure/ops/fingerprint.mjs). Row contents appear only as hashes.
SET timezone = 'UTC';
SET default_transaction_read_only = on;

-- Every table: how many rows, and a hash of them all.
SELECT format(
         'SELECT %L, count(*)::text || '' '' || coalesce(md5(string_agg(md5(t::text), '''' ORDER BY md5(t::text))), ''-'') FROM %I.%I AS t',
         'table ' || schemaname || '.' || tablename, schemaname, tablename)
  FROM pg_tables
 WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
 ORDER BY schemaname, tablename
\gexec

SELECT 'sequence ' || schemaname || '.' || sequencename, coalesce(last_value::text, '-')
  FROM pg_sequences
 ORDER BY 1;

SELECT 'function ' || n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
       md5(pg_get_functiondef(p.oid)) || ' ' || p.proowner::regrole::text || ' '
       || (SELECT string_agg(a::text, ',' ORDER BY a::text) FROM unnest(coalesce(p.proacl, acldefault('f', p.proowner))) AS a)
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND p.prokind IN ('f', 'p')
 ORDER BY 1;

SELECT 'relation ' || n.nspname || '.' || c.relname,
       c.relkind::text || ' ' || c.relowner::regrole::text || ' rls=' || c.relrowsecurity::text || ' '
       || (SELECT string_agg(a::text, ',' ORDER BY a::text) FROM unnest(coalesce(c.relacl, acldefault((CASE c.relkind WHEN 'S' THEN 's' ELSE 'r' END)::"char", c.relowner))) AS a)
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast') AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
 ORDER BY 1;

SELECT 'column privileges ' || c.oid::regclass::text || '.' || a.attname,
       (SELECT string_agg(x::text, ',' ORDER BY x::text) FROM unnest(a.attacl) AS x)
  FROM pg_attribute a
  JOIN pg_class c ON c.oid = a.attrelid
 WHERE a.attacl IS NOT NULL
 ORDER BY 1;

SELECT 'schema ' || nspname,
       nspowner::regrole::text || ' '
       || (SELECT string_agg(a::text, ',' ORDER BY a::text) FROM unnest(coalesce(nspacl, acldefault('n', nspowner))) AS a)
  FROM pg_namespace
 WHERE nspname NOT IN ('pg_catalog', 'information_schema') AND nspname NOT LIKE 'pg\_%'
 ORDER BY 1;

SELECT 'default privileges ' || d.defaclrole::regrole::text || ' ' || coalesce(n.nspname, '(all schemas)') || ' '
       || d.defaclobjtype::text,
       (SELECT string_agg(a::text, ',' ORDER BY a::text) FROM unnest(d.defaclacl) AS a)
  FROM pg_default_acl d
  LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
 ORDER BY 1;

SELECT 'database privileges ' || role,
       has_database_privilege(role, current_database(), 'CONNECT')::text || ' '
       || has_database_privilege(role, current_database(), 'CREATE')::text || ' '
       || has_database_privilege(role, current_database(), 'TEMPORARY')::text
  FROM unnest(ARRAY['alphakolect_app', 'alphakolect_migrator', 'alphakolect_readonly', 'alphakolect_worker']) AS role
 ORDER BY 1;

SELECT 'policy ' || schemaname || '.' || tablename || '.' || policyname,
       md5(concat_ws(' ', permissive, roles::text, cmd, qual, with_check))
  FROM pg_policies
 ORDER BY 1;

SELECT 'trigger ' || t.tgrelid::regclass::text || '.' || t.tgname, t.tgenabled::text || ' ' || md5(pg_get_triggerdef(t.oid))
  FROM pg_trigger t
 WHERE NOT t.tgisinternal
 ORDER BY 1;

SELECT 'constraint ' || c.conrelid::regclass::text || '.' || c.conname, md5(pg_get_constraintdef(c.oid))
  FROM pg_constraint c
  JOIN pg_namespace n ON n.oid = c.connamespace
 WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
 ORDER BY 1;

SELECT 'index ' || schemaname || '.' || indexname, md5(indexdef)
  FROM pg_indexes
 WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
 ORDER BY 1;
