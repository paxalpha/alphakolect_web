-- P12 platform services, first slice: the durable outbox (docs/architecture/P12_IMPLEMENTATION_PLAN.md §4.1, §6.5, §12.1;
-- docs/architecture/P12_FUNCTION_MANIFEST.md rows J-01, J-02, J-07, J-13, J-14, and the retry and dead-letter steps the
-- worker needs).
--
-- A domain change that must cause a notification writes an outbox event in the SAME transaction (jobs.enqueue_event):
-- it commits with the change or not at all. A worker claims due events under a lease (jobs.claim_events), and reports
-- each as done (jobs.complete_event) or failed (jobs.retry_event: backoff, then dead after the last attempt). Terminal
-- rows are removed by bounded purges (jobs.purge_terminal, jobs.purge_dedupe_keys).
--
-- - jobs.event_types: the closed catalog. An event name and version not listed here, or a payload field not allowed by
--   its spec, is refused. Nothing is seeded: each producing slice adds its own rows in its own migration.
-- - jobs.relay_state: one row; the relay starts HELD, so nothing is claimed or purged until an operator releases it.
--   The epoch rises on every hold, and a claim carries the epoch it ran under.
-- - jobs.subject_sequences: the dense per-subject counter (first event 1; each next event exactly +1).
-- - jobs.dedupe_keys: one row per accepted event, kept for a TTL after the event row is purged, so a late retry of the
--   same call still returns the original event. The scope is the business, or 'platform': one business's key can never
--   return another's event. The envelope and payload are kept so a replay is compared in full.
-- - jobs.outbox_events: the events and their lease, attempts and state.
--
-- Every function is owner-only: no PUBLIC, application, worker or read-only EXECUTE. The runtime grants arrive with the
-- worker slice. The tables hold no application privilege (the app role reaches them through no function); the two with
-- a business column carry the tenant policy like every tenant table. Forward-only; earlier migrations untouched.

-- ── the closed catalog ──
CREATE TABLE jobs.event_types (
  name            text NOT NULL,
  schema_version  integer NOT NULL,
  scope           text NOT NULL,
  owner_module    text NOT NULL,
  -- {"<field>": {"type": "string" | "integer" | "boolean" | "uuid", "required": true | false, "max": <string length>}}
  payload_spec    jsonb NOT NULL,
  dedupe_ttl_days integer NOT NULL DEFAULT 400,
  created_at      timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT event_types_pkey PRIMARY KEY (name, schema_version),
  CONSTRAINT event_types_name_valid CHECK (name ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$' AND name !~ '\.v[0-9]+$'),
  CONSTRAINT event_types_version_valid CHECK (schema_version >= 1),
  CONSTRAINT event_types_scope_valid CHECK (scope IN ('tenant', 'platform')),
  CONSTRAINT event_types_owner_valid CHECK (owner_module ~ '^[a-z][a-z0-9_]{1,31}$'),
  CONSTRAINT event_types_spec_object CHECK (jsonb_typeof(payload_spec) = 'object'),
  CONSTRAINT event_types_ttl_valid CHECK (dedupe_ttl_days BETWEEN 1 AND 3650)
);

-- ── the relay's one row ──
CREATE TABLE jobs.relay_state (
  id         smallint NOT NULL DEFAULT 1,
  state      text NOT NULL DEFAULT 'held',
  epoch      bigint NOT NULL DEFAULT 1,
  changed_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT relay_state_pkey PRIMARY KEY (id),
  CONSTRAINT relay_state_one_row CHECK (id = 1),
  CONSTRAINT relay_state_state_valid CHECK (state IN ('held', 'recovering', 'running')),
  CONSTRAINT relay_state_epoch_valid CHECK (epoch >= 1)
);
INSERT INTO jobs.relay_state (id) VALUES (1);

-- ── the dense per-subject counter ──
-- subject_key is '<business id>:<subject_ref>' or 'platform:<subject_ref>': a business id is a fixed-length uuid, so the
-- prefix cannot be confused with 'platform'.
CREATE TABLE jobs.subject_sequences (
  subject_key   text NOT NULL,
  last_sequence integer NOT NULL,
  CONSTRAINT subject_sequences_pkey PRIMARY KEY (subject_key),
  CONSTRAINT subject_sequences_sequence_valid CHECK (last_sequence >= 1)
);

-- ── the events ──
CREATE TABLE jobs.outbox_events (
  id             uuid NOT NULL DEFAULT util.uuid_v7(),
  event_name     text NOT NULL,
  schema_version integer NOT NULL,
  merchant_id    uuid,
  subject_ref    text NOT NULL,
  sequence       integer NOT NULL,
  dedupe_key     text NOT NULL,
  occurred_on    date NOT NULL,
  payload        jsonb NOT NULL,
  state          text NOT NULL DEFAULT 'pending',
  attempts       integer NOT NULL DEFAULT 0,
  due_at         timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  lease_until    timestamptz(6),
  lease_token    uuid,
  created_epoch  bigint NOT NULL,
  claimed_epoch  bigint,
  error_code     text,
  created_at     timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  terminal_at    timestamptz(6),
  -- Set by the recovery after a restore (§21.2, J02-E1): work not cleared for processing. Never claimed while set.
  quarantined_at timestamptz(6),
  CONSTRAINT outbox_events_pkey PRIMARY KEY (id),
  CONSTRAINT outbox_events_type_fkey FOREIGN KEY (event_name, schema_version)
    REFERENCES jobs.event_types (name, schema_version) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT outbox_events_merchant_fkey FOREIGN KEY (merchant_id) REFERENCES tenancy.merchants (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT outbox_events_subject_valid CHECK (subject_ref ~ '^[\x21-\x7e]{1,200}$'),
  CONSTRAINT outbox_events_dedupe_valid CHECK (dedupe_key ~ '^[\x21-\x7e]{1,200}$'),
  CONSTRAINT outbox_events_sequence_valid CHECK (sequence >= 1),
  CONSTRAINT outbox_events_payload_object CHECK (jsonb_typeof(payload) = 'object'),
  CONSTRAINT outbox_events_state_valid CHECK (state IN ('pending', 'dispatched', 'dead')),
  CONSTRAINT outbox_events_attempts_valid CHECK (attempts >= 0),
  CONSTRAINT outbox_events_lease_both CHECK ((lease_until IS NULL) = (lease_token IS NULL)),
  CONSTRAINT outbox_events_lease_epoch CHECK (lease_token IS NULL OR claimed_epoch IS NOT NULL),
  CONSTRAINT outbox_events_terminal_consistent CHECK ((state <> 'pending') = (terminal_at IS NOT NULL)),
  CONSTRAINT outbox_events_terminal_unleased CHECK (state = 'pending' OR lease_token IS NULL),
  CONSTRAINT outbox_events_dead_has_code CHECK (state <> 'dead' OR error_code IS NOT NULL),
  CONSTRAINT outbox_events_error_code_valid CHECK (error_code IS NULL OR error_code ~ '^[a-z][a-z0-9_]{1,63}$')
);
CREATE INDEX outbox_events_due_idx ON jobs.outbox_events (due_at, id) WHERE state = 'pending';
CREATE INDEX outbox_events_terminal_idx ON jobs.outbox_events (terminal_at, id) WHERE state <> 'pending';

-- ── the dedupe keys ──
-- No foreign key to the event: the key outlives the row (purge), and a purge of one never cascades into the other.
CREATE TABLE jobs.dedupe_keys (
  event_id       uuid NOT NULL,
  scope_key      text NOT NULL,
  merchant_id    uuid,
  event_name     text NOT NULL,
  schema_version integer NOT NULL,
  dedupe_key     text NOT NULL,
  subject_ref    text NOT NULL,
  sequence       integer NOT NULL,
  occurred_on    date NOT NULL,
  payload        jsonb NOT NULL,
  created_at     timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at     timestamptz(6) NOT NULL,
  CONSTRAINT dedupe_keys_pkey PRIMARY KEY (event_id),
  -- The two scopes in one constraint: a business's keys never meet another's, and the platform's are its own.
  CONSTRAINT dedupe_keys_scoped_key UNIQUE (scope_key, event_name, schema_version, dedupe_key),
  CONSTRAINT dedupe_keys_merchant_fkey FOREIGN KEY (merchant_id) REFERENCES tenancy.merchants (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT dedupe_keys_scope_matches CHECK (scope_key = coalesce(merchant_id::text, 'platform')),
  CONSTRAINT dedupe_keys_expiry_valid CHECK (expires_at > created_at)
);
CREATE INDEX dedupe_keys_expiry_idx ON jobs.dedupe_keys (expires_at, event_id);

-- ── privileges ──
ALTER TABLE jobs.outbox_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs.dedupe_keys ENABLE ROW LEVEL SECURITY;
CREATE POLICY outbox_events_app_own_tenant ON jobs.outbox_events TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
CREATE POLICY dedupe_keys_app_own_tenant ON jobs.dedupe_keys TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
REVOKE ALL ON jobs.event_types, jobs.relay_state, jobs.subject_sequences, jobs.outbox_events, jobs.dedupe_keys
  FROM PUBLIC, alphakolect_app, alphakolect_worker, alphakolect_readonly;

-- ── the payload check: the catalog's spec, field by field ──
-- A payload is a JSON object whose every field is allowed by the spec and has its type, and which has every required
-- field. Errors name the field, never its value (a value can be personal).
CREATE FUNCTION jobs.assert_payload(p_spec jsonb, p_payload jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_key text;
  v_value jsonb;
  v_field jsonb;
  v_type text;
  v_max integer;
  v_number numeric;
BEGIN
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'JOBS_PAYLOAD_REJECTED: the payload must be an object' USING ERRCODE = 'check_violation';
  END IF;
  FOR v_key, v_value IN SELECT e.key, e.value FROM jsonb_each(p_payload) AS e LOOP
    v_field := p_spec -> v_key;
    IF v_field IS NULL THEN
      RAISE EXCEPTION 'JOBS_PAYLOAD_REJECTED: field % is not allowed', v_key USING ERRCODE = 'check_violation';
    END IF;
    v_type := v_field ->> 'type';
    v_max := coalesce((v_field ->> 'max')::integer, 200);
    IF v_type = 'string' THEN
      IF jsonb_typeof(v_value) <> 'string' OR length(v_value #>> '{}') > v_max THEN
        RAISE EXCEPTION 'JOBS_PAYLOAD_REJECTED: field % is not a string of at most % characters', v_key, v_max
          USING ERRCODE = 'check_violation';
      END IF;
    ELSIF v_type = 'integer' THEN
      -- a whole number by value: 1 and 1.0 are equal in jsonb, so both are accepted (§12.1.2)
      IF jsonb_typeof(v_value) <> 'number' THEN
        RAISE EXCEPTION 'JOBS_PAYLOAD_REJECTED: field % is not an integer', v_key USING ERRCODE = 'check_violation';
      END IF;
      v_number := (v_value #>> '{}')::numeric;
      IF v_number <> trunc(v_number) OR abs(v_number) > 999999999999999 THEN
        RAISE EXCEPTION 'JOBS_PAYLOAD_REJECTED: field % is not an integer', v_key USING ERRCODE = 'check_violation';
      END IF;
    ELSIF v_type = 'boolean' THEN
      IF jsonb_typeof(v_value) <> 'boolean' THEN
        RAISE EXCEPTION 'JOBS_PAYLOAD_REJECTED: field % is not a boolean', v_key USING ERRCODE = 'check_violation';
      END IF;
    ELSIF v_type = 'uuid' THEN
      IF jsonb_typeof(v_value) <> 'string'
         OR (v_value #>> '{}') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        RAISE EXCEPTION 'JOBS_PAYLOAD_REJECTED: field % is not a uuid', v_key USING ERRCODE = 'check_violation';
      END IF;
    ELSE
      RAISE EXCEPTION 'JOBS_PAYLOAD_REJECTED: field % has no known type', v_key USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  FOR v_key, v_field IN SELECT e.key, e.value FROM jsonb_each(p_spec) AS e LOOP
    IF (v_field ->> 'required') = 'true' AND NOT (p_payload ? v_key) THEN
      RAISE EXCEPTION 'JOBS_PAYLOAD_REJECTED: field % is required', v_key USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
END
$function$;

-- ── J-01: write an event in the caller's transaction ──
-- The producer's own definer function calls this as the last statement of its transaction, with the business taken from
-- the subject row it has locked. Outcomes: 'enqueued', or 'duplicate' (the same call again: the original event id).
-- The same key with different content raises JOBS_DEDUPE_PAYLOAD_CONFLICT. A sequence that is not the subject's next
-- one is refused (JOBS_SEQUENCE_REJECTED): the first is 1, and there are no gaps, repeats or regressions.
-- Lock order (§6.5): category 27 only and last: the subject's counter row (locked if it exists), then the dedupe read
-- (no lock), then the writes: counter, dedupe key, event. Concurrent producers of one subject serialize on the
-- producer's own subject-row lock, taken before this call. EVERY producer must take that lock: without it, two first
-- events of a subject have no counter row to meet on, the second waits on the counter's key and is refused with
-- JOBS_ENQUEUE_RETRY (SQLSTATE 40001): nothing of it is kept, and running the whole producer transaction again gives
-- 'duplicate' for the same event (or the sequence refusal for a different one).
CREATE FUNCTION jobs.enqueue_event(p_event_name text, p_schema_version integer, p_merchant_id uuid, p_subject_ref text, p_sequence integer, p_dedupe_key text, p_occurred_on date, p_payload jsonb)
 RETURNS TABLE(event_id uuid, outcome text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_type_scope text;
  v_type_spec jsonb;
  v_type_ttl integer;
  v_scope text;
  v_subject_key text;
  v_last integer;
  v_counter_exists boolean;
  v_session text := nullif(current_setting('app.merchant_id', true), '');
  v_prior_id uuid;
  v_prior_subject text;
  v_prior_sequence integer;
  v_prior_on date;
  v_prior_payload jsonb;
  v_id uuid := util.uuid_v7();
  v_claimed uuid;
BEGIN
  IF p_event_name IS NULL OR p_schema_version IS NULL OR p_subject_ref IS NULL OR p_sequence IS NULL
     OR p_dedupe_key IS NULL OR p_occurred_on IS NULL OR p_payload IS NULL THEN
    RAISE EXCEPTION 'JOBS_ENQUEUE_REJECTED: an argument is missing' USING ERRCODE = 'check_violation';
  END IF;
  IF p_event_name ~ '\.v[0-9]+$' THEN
    RAISE EXCEPTION 'JOBS_ENQUEUE_REJECTED: the event name carries a version suffix' USING ERRCODE = 'check_violation';
  END IF;
  IF p_subject_ref !~ '^[\x21-\x7e]{1,200}$' OR p_dedupe_key !~ '^[\x21-\x7e]{1,200}$' THEN
    RAISE EXCEPTION 'JOBS_ENQUEUE_REJECTED: a subject reference or key is malformed' USING ERRCODE = 'check_violation';
  END IF;

  SELECT t.scope, t.payload_spec, t.dedupe_ttl_days INTO v_type_scope, v_type_spec, v_type_ttl
    FROM jobs.event_types t WHERE t.name = p_event_name AND t.schema_version = p_schema_version;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'JOBS_ENQUEUE_REJECTED: unknown event or version' USING ERRCODE = 'check_violation';
  END IF;
  -- A business's event names its business; a platform event names none. A null business alone grants nothing.
  IF (v_type_scope = 'tenant') <> (p_merchant_id IS NOT NULL) THEN
    RAISE EXCEPTION 'JOBS_ENQUEUE_REJECTED: the business does not fit the event''s scope' USING ERRCODE = 'check_violation';
  END IF;
  -- When the call runs under a business's session, the event is that business's: never another's.
  IF v_session IS NOT NULL AND (p_merchant_id IS NULL OR v_session <> p_merchant_id::text) THEN
    RAISE EXCEPTION 'JOBS_ENQUEUE_REJECTED: the business differs from the session''s' USING ERRCODE = 'check_violation';
  END IF;
  IF p_payload ? 'merchantId' AND (p_merchant_id IS NULL OR (p_payload ->> 'merchantId') IS DISTINCT FROM p_merchant_id::text) THEN
    RAISE EXCEPTION 'JOBS_ENQUEUE_REJECTED: the payload names another business' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM jobs.assert_payload(v_type_spec, p_payload);

  v_scope := coalesce(p_merchant_id::text, 'platform');
  v_subject_key := v_scope || ':' || p_subject_ref;

  -- Category 27: the counter row first, then the replay read, then the writes.
  SELECT s.last_sequence INTO v_last FROM jobs.subject_sequences s WHERE s.subject_key = v_subject_key
    FOR NO KEY UPDATE;
  v_counter_exists := FOUND;

  SELECT d.event_id, d.subject_ref, d.sequence, d.occurred_on, d.payload
    INTO v_prior_id, v_prior_subject, v_prior_sequence, v_prior_on, v_prior_payload
    FROM jobs.dedupe_keys d
   WHERE d.scope_key = v_scope AND d.event_name = p_event_name AND d.schema_version = p_schema_version
     AND d.dedupe_key = p_dedupe_key;
  IF FOUND THEN
    IF v_prior_subject = p_subject_ref AND v_prior_sequence = p_sequence AND v_prior_on = p_occurred_on
       AND v_prior_payload = p_payload THEN
      RETURN QUERY SELECT v_prior_id, 'duplicate'::text;
      RETURN;
    END IF;
    RAISE EXCEPTION 'JOBS_DEDUPE_PAYLOAD_CONFLICT' USING ERRCODE = 'unique_violation';
  END IF;

  IF v_counter_exists THEN
    IF p_sequence <> v_last + 1 THEN
      RAISE EXCEPTION 'JOBS_SEQUENCE_REJECTED: not the subject''s next sequence' USING ERRCODE = 'check_violation';
    END IF;
    UPDATE jobs.subject_sequences SET last_sequence = p_sequence WHERE subject_key = v_subject_key;
  ELSE
    IF p_sequence <> 1 THEN
      RAISE EXCEPTION 'JOBS_SEQUENCE_REJECTED: the first sequence of a subject is 1' USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO jobs.subject_sequences (subject_key, last_sequence) VALUES (v_subject_key, 1)
      ON CONFLICT (subject_key) DO NOTHING;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'JOBS_ENQUEUE_RETRY: another transaction wrote this subject''s first event; run it again'
        USING ERRCODE = 'serialization_failure';
    END IF;
  END IF;

  INSERT INTO jobs.dedupe_keys (event_id, scope_key, merchant_id, event_name, schema_version, dedupe_key, subject_ref,
                                sequence, occurred_on, payload, expires_at)
  VALUES (v_id, v_scope, p_merchant_id, p_event_name, p_schema_version, p_dedupe_key, p_subject_ref, p_sequence,
          p_occurred_on, p_payload, now() + make_interval(days => v_type_ttl))
  ON CONFLICT (scope_key, event_name, schema_version, dedupe_key) DO NOTHING
  RETURNING dedupe_keys.event_id INTO v_claimed;
  IF v_claimed IS NULL THEN
    -- Another transaction committed the same key first: a collision on the key's constraint, translated. The raise rolls
    -- the producer, the counter and this call back together.
    RAISE EXCEPTION 'JOBS_DEDUPE_PAYLOAD_CONFLICT' USING ERRCODE = 'unique_violation';
  END IF;

  INSERT INTO jobs.outbox_events (id, event_name, schema_version, merchant_id, subject_ref, sequence, dedupe_key,
                                  occurred_on, payload, created_epoch)
  VALUES (v_id, p_event_name, p_schema_version, p_merchant_id, p_subject_ref, p_sequence, p_dedupe_key, p_occurred_on,
          p_payload, (SELECT r.epoch FROM jobs.relay_state r WHERE r.id = 1));

  RETURN QUERY SELECT v_id, 'enqueued'::text;
END
$function$;

-- ── J-07: the relay's state and epoch ──
CREATE FUNCTION jobs.relay_state()
 RETURNS TABLE(epoch bigint, state text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
#variable_conflict use_column
BEGIN
  RETURN QUERY SELECT r.epoch, r.state FROM jobs.relay_state r WHERE r.id = 1 FOR SHARE;
END
$function$;

-- ── J-02: claim due events under a lease ──
-- Only while the relay runs (category 26 shared; a hold takes the conflicting lock, so it cannot race a claim). Rows
-- already out of attempts are dead-lettered first, so a poison event that kills its worker every time ends. Then up to
-- p_limit due, unleased (or lease-expired, or leased under an earlier epoch) pending rows are leased: a fresh token, the
-- running epoch, the lease end, one more attempt. SKIP LOCKED: two claimers never get one row, and neither waits.
CREATE FUNCTION jobs.claim_events(p_limit integer, p_lease_seconds integer)
 RETURNS TABLE(event_id uuid, lease_token uuid, event_name text, schema_version integer, merchant_id uuid, subject_ref text, sequence integer, payload jsonb, occurred_on date)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_state text;
  v_epoch bigint;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'JOBS_CLAIM_REJECTED: the limit is 1 to 100' USING ERRCODE = 'check_violation';
  END IF;
  IF p_lease_seconds IS NULL OR p_lease_seconds < 1 OR p_lease_seconds > 300 THEN
    RAISE EXCEPTION 'JOBS_CLAIM_REJECTED: the lease is 1 to 300 seconds' USING ERRCODE = 'check_violation';
  END IF;
  SELECT r.state, r.epoch INTO v_state, v_epoch FROM jobs.relay_state r WHERE r.id = 1 FOR SHARE;
  IF v_state <> 'running' THEN
    RAISE EXCEPTION 'JOBS_RELAY_NOT_RUNNING' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  WITH spent AS (
    SELECT o.id FROM jobs.outbox_events o
     WHERE o.state = 'pending' AND o.quarantined_at IS NULL AND o.attempts >= 6
       AND (o.lease_until IS NULL OR o.lease_until <= now() OR o.claimed_epoch < v_epoch)
     ORDER BY o.due_at, o.id
     LIMIT p_limit
       FOR NO KEY UPDATE SKIP LOCKED)
  UPDATE jobs.outbox_events o
     SET state = 'dead', error_code = 'attempts_exhausted', terminal_at = now(), lease_until = NULL, lease_token = NULL
    FROM spent
   WHERE o.id = spent.id;

  RETURN QUERY
  WITH due AS (
    SELECT o.id FROM jobs.outbox_events o
     WHERE o.state = 'pending' AND o.quarantined_at IS NULL AND o.attempts < 6 AND o.due_at <= now()
       AND (o.lease_until IS NULL OR o.lease_until <= now() OR o.claimed_epoch < v_epoch)
     ORDER BY o.due_at, o.id
     LIMIT p_limit
       FOR NO KEY UPDATE SKIP LOCKED)
  UPDATE jobs.outbox_events o
     SET lease_until = now() + make_interval(secs => p_lease_seconds), lease_token = util.uuid_v7(),
         claimed_epoch = v_epoch, attempts = o.attempts + 1
    FROM due
   WHERE o.id = due.id
  RETURNING o.id, o.lease_token, o.event_name, o.schema_version, o.merchant_id, o.subject_ref, o.sequence, o.payload,
            o.occurred_on;
END
$function$;

-- ── a claimed event is done ──
-- 'dispatched' when the caller still holds the current lease (running relay, the claim's epoch is the running epoch, the
-- token matches, the lease has not ended); 'stale' otherwise, and nothing changes: another worker may hold the event.
CREATE FUNCTION jobs.complete_event(p_event_id uuid, p_lease_token uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_state text;
  v_epoch bigint;
  v_row_state text;
  v_token uuid;
  v_until timestamptz;
  v_claimed bigint;
  v_quarantined timestamptz;
BEGIN
  SELECT r.state, r.epoch INTO v_state, v_epoch FROM jobs.relay_state r WHERE r.id = 1 FOR SHARE;
  IF v_state <> 'running' THEN
    RAISE EXCEPTION 'JOBS_RELAY_NOT_RUNNING' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  SELECT o.state, o.lease_token, o.lease_until, o.claimed_epoch, o.quarantined_at
    INTO v_row_state, v_token, v_until, v_claimed, v_quarantined
    FROM jobs.outbox_events o WHERE o.id = p_event_id FOR NO KEY UPDATE;
  IF NOT FOUND OR v_row_state <> 'pending' OR v_token IS DISTINCT FROM p_lease_token OR p_lease_token IS NULL
     OR v_claimed IS DISTINCT FROM v_epoch OR v_until <= clock_timestamp() OR v_quarantined IS NOT NULL THEN
    RETURN 'stale';
  END IF;
  UPDATE jobs.outbox_events SET state = 'dispatched', terminal_at = now(), lease_until = NULL, lease_token = NULL
   WHERE id = p_event_id;
  RETURN 'dispatched';
END
$function$;

-- ── a claimed event failed: back off, or dead-letter ──
-- p_error_code is a code (never free text, which can echo an address or a link). The backoff after attempt n is 30 s,
-- 2 min, 10 min, 1 h, 6 h, spread by up to 20% either way; after the sixth attempt the event is 'dead', kept for 90 days.
-- Outcomes: 'retry', 'dead', 'stale' (as complete_event).
CREATE FUNCTION jobs.retry_event(p_event_id uuid, p_lease_token uuid, p_error_code text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_state text;
  v_epoch bigint;
  v_row_state text;
  v_token uuid;
  v_until timestamptz;
  v_claimed bigint;
  v_attempts integer;
  v_quarantined timestamptz;
  v_backoff integer[] := ARRAY[30, 120, 600, 3600, 21600];
BEGIN
  IF p_error_code IS NULL OR p_error_code !~ '^[a-z][a-z0-9_]{1,63}$' THEN
    RAISE EXCEPTION 'JOBS_RETRY_REJECTED: the error must be a code' USING ERRCODE = 'check_violation';
  END IF;
  SELECT r.state, r.epoch INTO v_state, v_epoch FROM jobs.relay_state r WHERE r.id = 1 FOR SHARE;
  IF v_state <> 'running' THEN
    RAISE EXCEPTION 'JOBS_RELAY_NOT_RUNNING' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  SELECT o.state, o.lease_token, o.lease_until, o.claimed_epoch, o.attempts, o.quarantined_at
    INTO v_row_state, v_token, v_until, v_claimed, v_attempts, v_quarantined
    FROM jobs.outbox_events o WHERE o.id = p_event_id FOR NO KEY UPDATE;
  IF NOT FOUND OR v_row_state <> 'pending' OR v_token IS DISTINCT FROM p_lease_token OR p_lease_token IS NULL
     OR v_claimed IS DISTINCT FROM v_epoch OR v_until <= clock_timestamp() OR v_quarantined IS NOT NULL THEN
    RETURN 'stale';
  END IF;
  IF v_attempts >= 6 THEN
    UPDATE jobs.outbox_events
       SET state = 'dead', error_code = p_error_code, terminal_at = now(), lease_until = NULL, lease_token = NULL
     WHERE id = p_event_id;
    RETURN 'dead';
  END IF;
  UPDATE jobs.outbox_events
     SET error_code = p_error_code, lease_until = NULL, lease_token = NULL,
         due_at = now() + make_interval(secs => v_backoff[v_attempts] * (0.8 + random() * 0.4))
   WHERE id = p_event_id;
  RETURN 'retry';
END
$function$;

-- ── J-13: remove terminal events past retention ──
-- 'dispatched' after 30 days, 'dead' after 90, at most p_batch (1 to 5000) per call; pending, leased and held rows are
-- never touched. Only while the relay runs. Returns the count.
CREATE FUNCTION jobs.purge_terminal(p_batch integer)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_state text;
  v_count integer;
BEGIN
  IF p_batch IS NULL OR p_batch < 1 OR p_batch > 5000 THEN
    RAISE EXCEPTION 'JOBS_PURGE_REJECTED: the batch is 1 to 5000' USING ERRCODE = 'check_violation';
  END IF;
  SELECT r.state INTO v_state FROM jobs.relay_state r WHERE r.id = 1 FOR SHARE;
  IF v_state <> 'running' THEN
    RAISE EXCEPTION 'JOBS_RELAY_NOT_RUNNING' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  WITH gone AS (
    SELECT o.id FROM jobs.outbox_events o
     WHERE (o.state = 'dispatched' AND o.terminal_at < now() - interval '30 days')
        OR (o.state = 'dead' AND o.terminal_at < now() - interval '90 days')
     ORDER BY o.terminal_at, o.id
     LIMIT p_batch
       FOR NO KEY UPDATE SKIP LOCKED)
  DELETE FROM jobs.outbox_events o USING gone WHERE o.id = gone.id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END
$function$;

-- ── J-14: remove expired dedupe keys whose event row is gone ──
-- A key is kept at least until its TTL has passed AND its event has been purged, so a replay after the event's purge
-- still finds the original. At most p_batch (1 to 5000). Only while the relay runs. Returns the count.
CREATE FUNCTION jobs.purge_dedupe_keys(p_batch integer)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_state text;
  v_count integer;
BEGIN
  IF p_batch IS NULL OR p_batch < 1 OR p_batch > 5000 THEN
    RAISE EXCEPTION 'JOBS_PURGE_REJECTED: the batch is 1 to 5000' USING ERRCODE = 'check_violation';
  END IF;
  SELECT r.state INTO v_state FROM jobs.relay_state r WHERE r.id = 1 FOR SHARE;
  IF v_state <> 'running' THEN
    RAISE EXCEPTION 'JOBS_RELAY_NOT_RUNNING' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  WITH gone AS (
    SELECT d.event_id FROM jobs.dedupe_keys d
     WHERE d.expires_at < now() AND NOT EXISTS (SELECT 1 FROM jobs.outbox_events o WHERE o.id = d.event_id)
     ORDER BY d.expires_at, d.event_id
     LIMIT p_batch
       FOR NO KEY UPDATE SKIP LOCKED)
  DELETE FROM jobs.dedupe_keys d USING gone WHERE d.event_id = gone.event_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END
$function$;

-- Owner-only: no PUBLIC and no role gets EXECUTE (the default privileges already withhold it; stated here).
REVOKE ALL ON FUNCTION jobs.assert_payload(jsonb, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION jobs.enqueue_event(text, integer, uuid, text, integer, text, date, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION jobs.relay_state() FROM PUBLIC;
REVOKE ALL ON FUNCTION jobs.claim_events(integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION jobs.complete_event(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION jobs.retry_event(uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION jobs.purge_terminal(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION jobs.purge_dedupe_keys(integer) FROM PUBLIC;
