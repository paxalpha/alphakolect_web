-- P10: a band's new price is announced only to businesses with that many active agents today. Forward-only.

CREATE OR REPLACE FUNCTION billing.create_price(p_session_id uuid, p_min_agents integer, p_max_agents integer, p_price_minor bigint,
  p_effective_from date, p_ip text DEFAULT NULL, p_user_agent text DEFAULT NULL, p_request_id text DEFAULT NULL)
RETURNS TABLE (outcome text, id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
  v_gate uuid;
  v_id uuid;
BEGIN
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  IF tenancy.assert_authority(p_session_id, 'platform.billing.prices') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  -- Q8, BR-12.2: a price starts at least 30 days from today, so businesses are told in advance.
  IF p_min_agents IS NULL OR p_max_agents IS NULL OR p_min_agents < 1 OR p_max_agents < p_min_agents
     OR p_max_agents > 20 OR p_price_minor IS NULL OR p_price_minor < 1
     OR p_effective_from IS NULL OR p_effective_from < util.wat_date() + 30 THEN
    RETURN QUERY SELECT 'invalid', NULL::uuid;
    RETURN;
  END IF;
  -- One price change at a time: the first seeded band is the row they queue on, so two overlapping bands cannot both
  -- pass the check below. It is locked by its id; without it nothing would queue, so no price is set.
  SELECT p.id INTO v_gate FROM billing.plans p WHERE p.min_agents = 1 AND p.effective_from = DATE '2026-01-01';
  PERFORM 1 FROM billing.plans p WHERE p.id = v_gate FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'BILLING_PRICE_GATE_MISSING: the first seeded price is not there to lock'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  -- No two bands from the same start date share an agent count.
  IF EXISTS (SELECT 1 FROM billing.plans p WHERE p.effective_from = p_effective_from
                AND p.min_agents <= p_max_agents AND p.max_agents >= p_min_agents) THEN
    RETURN QUERY SELECT 'already_exists', NULL::uuid;
    RETURN;
  END IF;
  INSERT INTO billing.plans (min_agents, max_agents, price_minor, effective_from)
  VALUES (p_min_agents, p_max_agents, p_price_minor, p_effective_from)
  ON CONFLICT (min_agents, effective_from) DO NOTHING
  RETURNING billing.plans.id INTO v_id;
  IF v_id IS NULL THEN
    RETURN QUERY SELECT 'already_exists', NULL::uuid;
    RETURN;
  END IF;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (NULL, v_actor_identity, 'platform', v_actor, 'billing.price_set', 'billing_plan', v_id::text, 'success',
          p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('minAgents', p_min_agents, 'maxAgents', p_max_agents, 'priceMinor', p_price_minor::text,
                             'effectiveFrom', p_effective_from::text));
  -- The sweep tells every subscribed business of a band's price. Those outside the band are marked as needing no notice,
  -- here and once, so the sweep never counts their agents again and growing into the band later tells them nothing old.
  INSERT INTO billing.queued_notices (merchant_id, kind, subject_id)
  SELECT s.merchant_id, 'price_changed', md5(v_id::text || ':' || s.id::text)::uuid
    FROM billing.subscriptions s
   CROSS JOIN LATERAL (SELECT greatest(billing.active_agents(s.merchant_id, util.wat_date()), 1) AS agents) a
   WHERE s.status <> 'cancelled' AND a.agents NOT BETWEEN p_min_agents AND p_max_agents;
  RETURN QUERY SELECT 'ok', v_id;
END
$fn$;
