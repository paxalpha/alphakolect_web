-- P12 platform services, second slice: the scheduler and the relay's hold and release
-- (docs/architecture/P12_IMPLEMENTATION_PLAN.md §4.7, §20.5, §20.6; P12_FUNCTION_MANIFEST.md rows J-10 to J-12 and J-15
-- to J-17). Only the tasks whose functions exist are listed; each later slice adds its own rows and arms.
--
-- The scheduler connects as alphakolect_core_jobs (created by the role bootstrap, which must be run again before this
-- migration on a cluster made earlier). It may execute three functions and nothing else: claim a due task, run it,
-- record what happened. Hold and release are the database owner's, like every operator command. Forward-only; earlier
-- migrations untouched.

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
