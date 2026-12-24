-- P10 slice 4 (review 77.1): the relay's dispatch keeps that an invoice notice was shown, in the same transaction that
-- writes the notification. The function is the support tickets' one (20261224020100, with allBranchesOnly) with that
-- call added. A later replacement of it, here or merged from another branch, keeps the call. Forward-only.

CREATE OR REPLACE FUNCTION jobs.record_event_dispatched(p_event_id uuid, p_lease_token uuid, p_notices jsonb)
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
  v_all_branches_only boolean;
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
        "branchId": {"type": "uuid"},
        "allBranchesOnly": {"type": "boolean"}}'::jsonb, v_notice);
    v_branch := (v_notice ->> 'branchId')::uuid;
    v_all_branches_only := coalesce((v_notice ->> 'allBranchesOnly')::boolean, false);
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
           AND (NOT v_all_branches_only OR mm.branch_id IS NULL)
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

  -- P10: what the owner was shown is kept with the notice itself, so neither can be without the other.
  IF v_merchant IS NOT NULL THEN
    PERFORM billing.record_notice_shown_locked(p_event_id);
  END IF;

  UPDATE jobs.outbox_events SET state = 'dispatched', terminal_at = now(), lease_until = NULL, lease_token = NULL
   WHERE id = p_event_id;
  RETURN v_written;
END
$function$;
