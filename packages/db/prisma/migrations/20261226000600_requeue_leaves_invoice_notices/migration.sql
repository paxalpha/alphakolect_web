-- P10: a dead invoice notice is not put back in the queue: the team sends it again from billing. The function is the one
-- of 20261226000500 with that refusal added, as the outcome 'send_again'. Forward-only.

CREATE OR REPLACE FUNCTION jobs.requeue_dead_event(p_session_id uuid, p_event_id uuid, p_reason text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
  v_merchant uuid;
  v_relay text;
  v_state text;
  v_name text;
  v_code text;
  v_quarantined timestamptz;
  v_reason text := btrim(coalesce(p_reason, ''));
BEGIN
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  -- An event's business never changes, so it can be read before the locks.
  SELECT o.merchant_id INTO v_merchant FROM jobs.outbox_events o WHERE o.id = p_event_id;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  IF tenancy.assert_authority(p_session_id, 'platform.jobs.requeue') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  IF char_length(v_reason) NOT BETWEEN 1 AND 200 THEN
    RETURN QUERY SELECT 'invalid';
    RETURN;
  END IF;
  SELECT r.state INTO v_relay FROM jobs.relay_state r WHERE r.id = 1 FOR SHARE;
  SELECT o.state, o.error_code, o.quarantined_at, o.event_name INTO v_state, v_code, v_quarantined, v_name
    FROM jobs.outbox_events o WHERE o.id = p_event_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found';
    RETURN;
  END IF;
  IF v_state <> 'dead' THEN
    RETURN QUERY SELECT 'not_dead';
    RETURN;
  END IF;
  -- P10: an invoice notice is sent again from billing, which keeps each attempt apart. Put back here, one already
  -- recorded as failed would reach the owner and stay failed, and its seven days would never start.
  IF v_name = 'billing.invoice.issued' THEN
    RETURN QUERY SELECT 'send_again';
    RETURN;
  END IF;
  IF v_relay <> 'running' THEN
    RETURN QUERY SELECT 'relay_held';
    RETURN;
  END IF;
  IF v_quarantined IS NOT NULL THEN
    RETURN QUERY SELECT 'quarantined';
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM notifications.notifications n WHERE n.event_id = p_event_id) THEN
    RETURN QUERY SELECT 'delivered';
    RETURN;
  END IF;
  -- Due now with all its attempts again. No lease: whoever held it last can no longer report on it.
  UPDATE jobs.outbox_events
     SET state = 'pending', attempts = 0, due_at = now(), error_code = NULL, terminal_at = NULL, claimed_epoch = NULL,
         dead_reported_at = NULL
   WHERE id = p_event_id;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'platform', v_actor, 'platform.dead_event_requeued', 'outbox_event',
          p_event_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('reason', v_reason, 'errorCode', v_code));
  RETURN QUERY SELECT 'ok';
END
$function$;
