-- P12 platform services, third slice: in-app notices and the relay's dispatch
-- (docs/architecture/P12_IMPLEMENTATION_PLAN.md §4.1, §4.2, §20.6; P12_FUNCTION_MANIFEST.md J-03). Email, and the routes
-- a person reads their notices with, are later slices.
--
-- The relay connects as alphakolect_platform (created by the role bootstrap, run again first on a cluster made earlier).
-- It claims events, turns each into notices and records that in one call. It never names a person: it names a
-- permission, and the database picks the recipients inside the event's own business (or the platform). Forward-only;
-- earlier migrations untouched.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'alphakolect_platform') THEN
    RAISE EXCEPTION 'the role alphakolect_platform does not exist: run the role bootstrap (packages/db/sql/bootstrap) with its password, then migrate'
      USING ERRCODE = 'undefined_object';
  END IF;
END
$$;

-- ── one notice for one person ──
-- No foreign key to the event: notices outlive its purge.
CREATE TABLE notifications.notifications (
  id          uuid NOT NULL DEFAULT util.uuid_v7(),
  identity_id uuid NOT NULL,
  audience    text NOT NULL,
  merchant_id uuid,
  event_id    uuid NOT NULL,
  rule_id     text NOT NULL,
  type        text NOT NULL,
  title       text NOT NULL,
  body        text NOT NULL,
  read_at     timestamptz(6),
  created_at  timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT notifications_pkey PRIMARY KEY (id),
  CONSTRAINT notifications_once UNIQUE (event_id, rule_id, identity_id),
  CONSTRAINT notifications_identity_fkey FOREIGN KEY (identity_id) REFERENCES identity.identities (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT notifications_merchant_fkey FOREIGN KEY (merchant_id) REFERENCES tenancy.merchants (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT notifications_audience_valid CHECK (audience IN ('merchant', 'platform')),
  CONSTRAINT notifications_scope_matches CHECK ((audience = 'merchant') = (merchant_id IS NOT NULL)),
  CONSTRAINT notifications_title_valid CHECK (length(title) BETWEEN 1 AND 120),
  CONSTRAINT notifications_body_valid CHECK (length(body) BETWEEN 1 AND 500)
);
CREATE INDEX notifications_person_idx ON notifications.notifications (identity_id, created_at, id);
ALTER TABLE notifications.notifications ENABLE ROW LEVEL SECURITY;
CREATE POLICY notifications_app_own_tenant ON notifications.notifications TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
REVOKE ALL ON notifications.notifications
  FROM PUBLIC, alphakolect_app, alphakolect_worker, alphakolect_readonly, alphakolect_core_jobs, alphakolect_platform;

-- ── J-03: record what a claimed event became ──
-- p_notices: [{"ruleId", "permission", "type", "title", "body", "branchId"?}]. Under the caller's current lease (as complete_event),
-- each active member of the event's business who holds the permission gets the notice — for a platform event, each
-- active platform staff member who holds it — once per event, rule and person; then the event is dispatched. A notice
-- about one branch ("branchId", a branch of that business) follows the branch rule of ADR-15: a member limited to a
-- branch gets it only for their own branch, and none once that branch is archived; members of all branches get it. All in one
-- transaction. Returns the number of notices written, or -1 when the claim is stale and nothing changed.
CREATE FUNCTION jobs.record_event_dispatched(p_event_id uuid, p_lease_token uuid, p_notices jsonb)
 RETURNS integer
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
  v_merchant uuid;
  v_scope text;
  v_notice jsonb;
  v_branch uuid;
  v_written integer := 0;
  v_count integer;
BEGIN
  IF p_notices IS NULL OR jsonb_typeof(p_notices) <> 'array' OR jsonb_array_length(p_notices) > 20 THEN
    RAISE EXCEPTION 'JOBS_DISPATCH_REJECTED: give at most 20 notices' USING ERRCODE = 'check_violation';
  END IF;
  SELECT r.state, r.epoch INTO v_state, v_epoch FROM jobs.relay_state r WHERE r.id = 1 FOR SHARE;
  IF v_state <> 'running' THEN
    RAISE EXCEPTION 'JOBS_RELAY_NOT_RUNNING' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  SELECT o.state, o.lease_token, o.lease_until, o.claimed_epoch, o.quarantined_at, o.merchant_id
    INTO v_row_state, v_token, v_until, v_claimed, v_quarantined, v_merchant
    FROM jobs.outbox_events o WHERE o.id = p_event_id FOR NO KEY UPDATE;
  IF NOT FOUND OR v_row_state <> 'pending' OR v_token IS DISTINCT FROM p_lease_token OR p_lease_token IS NULL
     OR v_claimed IS DISTINCT FROM v_epoch OR v_until <= clock_timestamp() OR v_quarantined IS NOT NULL THEN
    RETURN -1;
  END IF;
  v_scope := CASE WHEN v_merchant IS NULL THEN 'platform' ELSE 'merchant' END;

  FOR v_notice IN SELECT n.value FROM jsonb_array_elements(p_notices) AS n LOOP
    PERFORM jobs.assert_payload(
      '{"ruleId": {"type": "string", "required": true, "max": 64},
        "permission": {"type": "string", "required": true, "max": 100},
        "type": {"type": "string", "required": true, "max": 100},
        "title": {"type": "string", "required": true, "max": 120},
        "body": {"type": "string", "required": true, "max": 500},
        "branchId": {"type": "uuid"}}'::jsonb, v_notice);
    v_branch := (v_notice ->> 'branchId')::uuid;
    IF v_branch IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tenancy.branches br
                                             WHERE br.merchant_id = v_merchant AND br.id = v_branch) THEN
      RAISE EXCEPTION 'JOBS_DISPATCH_REJECTED: not a branch of the event''s business' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM identity.permission_catalog c
                    WHERE c.identifier = v_notice ->> 'permission' AND c.scope = v_scope) THEN
      RAISE EXCEPTION 'JOBS_DISPATCH_REJECTED: no such permission for this event' USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO notifications.notifications (identity_id, audience, merchant_id, event_id, rule_id, type, title, body)
    SELECT who.identity_id, v_scope, v_merchant, p_event_id, v_notice ->> 'ruleId', v_notice ->> 'type',
           v_notice ->> 'title', v_notice ->> 'body'
      FROM (
        SELECT mm.identity_id FROM tenancy.merchant_memberships mm
         WHERE v_merchant IS NOT NULL AND mm.merchant_id = v_merchant AND mm.status = 'active'
           AND (v_branch IS NULL OR mm.branch_id IS NULL
                OR (mm.branch_id = v_branch AND EXISTS (
                      SELECT 1 FROM tenancy.branches br
                       WHERE br.merchant_id = v_merchant AND br.id = v_branch AND br.status = 'active')))
           AND v_notice ->> 'permission' = ANY (
                 identity.permissions_of('merchant', 'full', mm.kind, mm.id, mm.merchant_id, mm.role_id))
        UNION
        SELECT pm.identity_id FROM identity.platform_memberships pm
         WHERE v_merchant IS NULL AND pm.status = 'active'
           AND v_notice ->> 'permission' = ANY (
                 identity.permissions_of('platform', 'full', pm.role, pm.id, NULL, NULL))
      ) AS who
    ON CONFLICT (event_id, rule_id, identity_id) DO NOTHING;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    v_written := v_written + v_count;
  END LOOP;

  UPDATE jobs.outbox_events SET state = 'dispatched', terminal_at = now(), lease_until = NULL, lease_token = NULL
   WHERE id = p_event_id;
  RETURN v_written;
END
$function$;

-- ── who may execute ──
-- The relay's three entry points; nothing else of the jobs schema.
REVOKE ALL ON FUNCTION jobs.record_event_dispatched(uuid, uuid, jsonb) FROM PUBLIC;
GRANT USAGE ON SCHEMA jobs TO alphakolect_platform;
GRANT EXECUTE ON FUNCTION jobs.claim_events(integer, integer) TO alphakolect_platform;
GRANT EXECUTE ON FUNCTION jobs.retry_event(uuid, uuid, text) TO alphakolect_platform;
GRANT EXECUTE ON FUNCTION jobs.record_event_dispatched(uuid, uuid, jsonb) TO alphakolect_platform;
