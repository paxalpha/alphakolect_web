-- P10 slice 1: the permissions, the activity events and the functions of billing. The app holds no privilege on a
-- billing table: every read and command is one of these, called with the caller's session, which takes the business or
-- the platform member from it and decides the permission inside (ADR-16). Dates are WAT (util.wat_date, ADR-11).
-- No function here posts to the ledger or calls a provider. Lock order: the actor (1), the businesses (2), billing (19).
-- Forward-only; earlier migrations untouched.

INSERT INTO identity.permission_catalog (identifier, scope, grantable, description) VALUES
  ('merchant.subscription.read', 'merchant', true,
   'See the subscription: price, trial, billing date, invoices and the amount owed'),
  ('platform.billing.read', 'platform', true,
   'See every business''s billing: state, invoices, amount owed, and what billing would charge'),
  ('platform.billing.prices', 'platform', true,
   'Set new prices and the date they start'),
  ('platform.billing.custom_price', 'platform', true,
   'Set the price of a business with 21 or more agents'),
  ('platform.billing.manage', 'platform', true,
   'Start a business''s subscription and issue the invoices that are due');

INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('billing.price_set', 'success', 'atomic', 'A',
   '{"minAgents": {"type": "integer"}, "maxAgents": {"type": "integer"}, "priceMinor": {"type": "string", "max": 20}, "effectiveFrom": {"type": "string", "max": 10}}'),
  ('billing.subscription_started', 'success', 'atomic', 'A', '{"trialEndsOn": {"type": "string", "max": 10}}'),
  ('billing.custom_price_set', 'success', 'atomic', 'A', '{"priceMinor": {"type": "string", "max": 20}}'),
  ('billing.invoice_issued', 'success', 'atomic', 'A',
   '{"amountMinor": {"type": "string", "max": 20}, "billingOn": {"type": "string", "max": 10}}'),
  ('billing.price_set', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}'),
  ('billing.subscription_started', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}'),
  ('billing.custom_price_set', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}'),
  ('billing.invoice_issued', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}'),
  ('platform.billing_subscriptions_read', 'success', 'sensitive_read', NULL,
   '{"limit": {"type": "integer"}, "continued": {"type": "boolean"}}'),
  ('platform.billing_subscriptions_read', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}'),
  ('platform.billing_invoices_read', 'success', 'sensitive_read', NULL,
   '{"limit": {"type": "integer"}, "continued": {"type": "boolean"}}'),
  ('platform.billing_invoices_read', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}'),
  ('platform.billing_unbilled_read', 'success', 'sensitive_read', NULL,
   '{"limit": {"type": "integer"}, "continued": {"type": "boolean"}}'),
  ('platform.billing_unbilled_read', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}');

-- The same day of the month, a month later: the anchor day, or the month's last day when it is shorter (Q3).
CREATE FUNCTION billing.next_billing_date(p_from date, p_anchor integer)
RETURNS date
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT m.first + least(p_anchor, extract(day FROM (m.first + interval '1 month' - interval '1 day'))::integer) - 1
    FROM (SELECT (date_trunc('month', p_from) + interval '1 month')::date AS first) m
$fn$;

-- Category 19: one sorted acquisition of the subscriptions a command holds (L5; TA-13).
CREATE FUNCTION billing.lock_subscriptions(p_share uuid[], p_no_key_update uuid[])
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_row    record;
  v_locked integer := 0;
BEGIN
  FOR v_row IN
    SELECT x.id, bool_or(x.nku) AS nku
      FROM (SELECT unnest(p_share) AS id, false AS nku
            UNION ALL
            SELECT unnest(p_no_key_update), true) x
     WHERE x.id IS NOT NULL
     GROUP BY x.id
     ORDER BY x.id
  LOOP
    IF v_row.nku THEN
      PERFORM 1 FROM billing.subscriptions t WHERE t.id = v_row.id FOR NO KEY UPDATE;
    ELSE
      PERFORM 1 FROM billing.subscriptions t WHERE t.id = v_row.id FOR SHARE;
    END IF;
    IF FOUND THEN
      v_locked := v_locked + 1;
    END IF;
  END LOOP;
  RETURN v_locked;
END
$fn$;
REVOKE ALL ON FUNCTION billing.lock_subscriptions(uuid[], uuid[]) FROM PUBLIC;

-- BR-10.6a and its note: the agents who signed in to the mobile app, or recorded a collection, in the 15 days before the
-- billing date (the fifteenth day itself does not count, and neither does the billing date).
CREATE FUNCTION billing.active_agents(p_merchant_id uuid, p_billing_on date)
RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT count(*)::integer
    FROM tenancy.merchant_memberships mm
   WHERE mm.merchant_id = p_merchant_id AND mm.kind = 'agent'
     AND (EXISTS (SELECT 1 FROM identity.sessions s
                   WHERE s.merchant_membership_id = mm.id AND s.audience = 'agent'
                     AND s.created_at > util.wat_midnight(p_billing_on - 15)
                     AND s.created_at < util.wat_midnight(p_billing_on))
       OR EXISTS (SELECT 1 FROM savings.collections c
                   WHERE c.merchant_id = p_merchant_id AND c.agent_membership_id = mm.id
                     AND c.created_at > util.wat_midnight(p_billing_on - 15)
                     AND c.created_at < util.wat_midnight(p_billing_on)))
$fn$;

CREATE FUNCTION billing.platform_list_plans(p_session_id uuid)
RETURNS TABLE (id uuid, min_agents integer, max_agents integer, price_minor bigint, effective_from date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT p.id, p.min_agents, p.max_agents, p.price_minor, p.effective_from
    FROM identity.session_authority(p_session_id) s
    CROSS JOIN billing.plans p
   WHERE s.audience = 'platform' AND 'platform.billing.read' = ANY (s.permissions)
   ORDER BY p.effective_from DESC, p.min_agents;
$fn$;

CREATE FUNCTION billing.create_price(p_session_id uuid, p_min_agents integer, p_max_agents integer, p_price_minor bigint,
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
  RETURN QUERY SELECT 'ok', v_id;
END
$fn$;

CREATE FUNCTION billing.start_subscription(p_session_id uuid, p_merchant_id uuid,
  p_ip text DEFAULT NULL, p_user_agent text DEFAULT NULL, p_request_id text DEFAULT NULL)
RETURNS TABLE (outcome text, id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
  v_created timestamptz;
  v_status text;
  v_verified timestamptz;
  v_today date := util.wat_date();
  v_trial_ends date;
  v_next date;
  v_id uuid;
BEGIN
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  SELECT m.created_at, m.status INTO v_created, v_status FROM tenancy.merchants m WHERE m.id = p_merchant_id FOR SHARE;
  IF tenancy.assert_authority(p_session_id, 'platform.billing.manage') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  IF v_status IS NULL THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid;
    RETURN;
  END IF;
  -- Only a business that confirmed its email is real (BR-2.2), and a deactivated one is not billed (G1).
  SELECT i.email_verified_at INTO v_verified
    FROM tenancy.merchant_memberships mm JOIN identity.identities i ON i.id = mm.identity_id
   WHERE mm.merchant_id = p_merchant_id AND mm.kind = 'owner';
  IF v_status <> 'active' OR v_verified IS NULL THEN
    RETURN QUERY SELECT 'invalid_status', NULL::uuid;
    RETURN;
  END IF;
  -- Q1 and BR-2.5's note: 90 days from the day the email was confirmed. Q12: nothing is billed back.
  v_trial_ends := util.wat_date(greatest(v_created, v_verified)) + 90;
  v_next := greatest(v_trial_ends, v_today);
  INSERT INTO billing.subscriptions (merchant_id, status, trial_ends_on, anchor_day, next_invoice_on)
  VALUES (p_merchant_id, CASE WHEN v_trial_ends > v_today THEN 'trial' ELSE 'active' END, v_trial_ends,
          extract(day FROM v_next)::integer, v_next)
  ON CONFLICT (merchant_id) DO NOTHING
  RETURNING billing.subscriptions.id INTO v_id;
  IF v_id IS NULL THEN
    RETURN QUERY SELECT 'already_exists', NULL::uuid;
    RETURN;
  END IF;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (p_merchant_id, v_actor_identity, 'platform', v_actor, 'billing.subscription_started', 'billing_subscription',
          v_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('trialEndsOn', v_trial_ends::text));
  RETURN QUERY SELECT 'ok', v_id;
END
$fn$;

CREATE FUNCTION billing.set_custom_price(p_session_id uuid, p_merchant_id uuid, p_price_minor bigint,
  p_ip text DEFAULT NULL, p_user_agent text DEFAULT NULL, p_request_id text DEFAULT NULL)
RETURNS TABLE (outcome text, id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
  v_id uuid;
BEGIN
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  SELECT s.id INTO v_id FROM billing.subscriptions s WHERE s.merchant_id = p_merchant_id FOR NO KEY UPDATE;
  IF tenancy.assert_authority(p_session_id, 'platform.billing.custom_price') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  IF v_id IS NULL THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid;
    RETURN;
  END IF;
  IF p_price_minor IS NULL OR p_price_minor < 1 THEN
    RETURN QUERY SELECT 'invalid', NULL::uuid;
    RETURN;
  END IF;
  INSERT INTO billing.custom_prices (merchant_id, subscription_id, price_minor) VALUES (p_merchant_id, v_id, p_price_minor);
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (p_merchant_id, v_actor_identity, 'platform', v_actor, 'billing.custom_price_set', 'billing_subscription',
          v_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('priceMinor', p_price_minor::text));
  RETURN QUERY SELECT 'ok', v_id;
END
$fn$;

-- Decide every billing date that is due today or earlier. Repeating it decides nothing again: one row for a business
-- and date. However late it runs, a date is decided by what was true at its decision moment: the start of the day in
-- WAT, except a first date on the day the subscription started, which is decided at the start itself. A business
-- deactivated then is not billed (G1), nor one with 21 or more agents and no custom price set by then (F3).
CREATE FUNCTION billing.issue_invoices(p_session_id uuid,
  p_ip text DEFAULT NULL, p_user_agent text DEFAULT NULL, p_request_id text DEFAULT NULL)
RETURNS TABLE (outcome text, issued integer, unbilled integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
  v_today date := util.wat_date();
  v_sub record;
  v_on date;
  v_following date;
  v_moment timestamptz;
  v_reason text;
  v_agents integer;
  v_price bigint;
  v_invoice uuid;
  v_issued integer := 0;
  v_unbilled integer := 0;
  v_billed boolean;
  v_due uuid[];
BEGIN
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'forbidden', 0, 0;
    RETURN;
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  -- The due subscriptions are fixed here: one started while this runs waits for the next call, and none is billed
  -- without being held.
  v_due := ARRAY(SELECT s.id FROM billing.subscriptions s
                  WHERE s.next_invoice_on <= v_today AND s.status <> 'cancelled');
  PERFORM tenancy.lock_merchants(
    ARRAY(SELECT s.merchant_id FROM billing.subscriptions s WHERE s.id = ANY (v_due)), NULL);
  PERFORM billing.lock_subscriptions(NULL, v_due);
  IF tenancy.assert_authority(p_session_id, 'platform.billing.manage') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', 0, 0;
    RETURN;
  END IF;
  -- Read after the locks: a second caller waits, then finds the dates already moved on.
  FOR v_sub IN
    SELECT s.id, s.merchant_id, s.anchor_day, s.next_invoice_on, s.created_at
      FROM billing.subscriptions s
     WHERE s.id = ANY (v_due) AND s.next_invoice_on <= v_today AND s.status <> 'cancelled'
     ORDER BY s.id
  LOOP
    v_on := v_sub.next_invoice_on;
    v_billed := false;
    WHILE v_on <= v_today LOOP
      v_following := billing.next_billing_date(v_on, v_sub.anchor_day);
      v_moment := CASE WHEN v_on = util.wat_date(v_sub.created_at) THEN v_sub.created_at
                       ELSE util.wat_midnight(v_on) END;
      v_reason := NULL;
      v_price := NULL;
      v_agents := 0;
      IF coalesce((SELECT h.deactivated FROM billing.lifecycle_history h
                    WHERE h.merchant_id = v_sub.merchant_id AND h.changed_at <= v_moment
                    ORDER BY h.changed_at DESC, h.id DESC LIMIT 1), false) THEN
        v_reason := 'deactivated';
      ELSE
        v_agents := billing.active_agents(v_sub.merchant_id, v_on);
        IF v_agents >= 21 THEN
          SELECT c.price_minor INTO v_price FROM billing.custom_prices c
           WHERE c.subscription_id = v_sub.id AND c.set_at < v_moment
           ORDER BY c.set_at DESC, c.id DESC LIMIT 1;
        ELSE
          -- Q4: with no active agent the lowest band.
          SELECT p.price_minor INTO v_price FROM billing.plans p
           WHERE p.min_agents <= greatest(v_agents, 1) AND p.max_agents >= greatest(v_agents, 1)
             AND p.effective_from <= v_on
           ORDER BY p.effective_from DESC LIMIT 1;
        END IF;
        IF v_price IS NULL THEN
          v_reason := 'awaiting_price';
        END IF;
      END IF;

      IF v_reason IS NULL THEN
        v_invoice := NULL;
        INSERT INTO billing.invoices (merchant_id, subscription_id, billing_on, period_end, agents_counted, amount_minor)
        VALUES (v_sub.merchant_id, v_sub.id, v_on, v_following - 1, v_agents, v_price)
        ON CONFLICT (subscription_id, billing_on) DO NOTHING
        RETURNING billing.invoices.id INTO v_invoice;
        IF v_invoice IS NOT NULL THEN
          v_issued := v_issued + 1;
          v_billed := true;
          INSERT INTO billing.periods (merchant_id, subscription_id, billing_on, outcome, invoice_id, decided_as_of)
          VALUES (v_sub.merchant_id, v_sub.id, v_on, 'invoiced', v_invoice, v_moment)
          ON CONFLICT (subscription_id, billing_on) DO NOTHING;
          INSERT INTO audit.audit_events
            (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id,
             outcome, ip, user_agent, request_id, summary)
          VALUES (v_sub.merchant_id, v_actor_identity, 'platform', v_actor, 'billing.invoice_issued',
                  'billing_invoice', v_invoice::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
                  jsonb_build_object('amountMinor', v_price::text, 'billingOn', v_on::text));
        END IF;
      ELSE
        INSERT INTO billing.periods (merchant_id, subscription_id, billing_on, outcome, reason, decided_as_of)
        VALUES (v_sub.merchant_id, v_sub.id, v_on, 'unbilled', v_reason, v_moment)
        ON CONFLICT (subscription_id, billing_on) DO NOTHING;
        v_unbilled := v_unbilled + 1;
      END IF;
      v_on := v_following;
    END LOOP;
    -- The trial ends with the first invoice; an unbilled date leaves it as it was.
    UPDATE billing.subscriptions s
       SET next_invoice_on = v_on,
           status = CASE WHEN s.status = 'trial' AND v_billed THEN 'active' ELSE s.status END,
           updated_at = now()
     WHERE s.id = v_sub.id;
  END LOOP;
  RETURN QUERY SELECT 'ok', v_issued, v_unbilled;
END
$fn$;

CREATE FUNCTION billing.platform_list_subscriptions(p_session_id uuid, p_limit integer,
  p_after_created_at timestamptz DEFAULT NULL, p_after_id uuid DEFAULT NULL,
  p_ip text DEFAULT NULL, p_user_agent text DEFAULT NULL, p_request_id text DEFAULT NULL)
RETURNS TABLE (outcome text, id uuid, merchant_id uuid, merchant_name text, status text, trial_ends_on date,
  next_invoice_on date, custom_price_minor bigint, owed_minor bigint, created_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'page size out of range' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF (p_after_created_at IS NULL) <> (p_after_id IS NULL) THEN
    RAISE EXCEPTION 'a cursor position has both its timestamp and its id' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::uuid, NULL::text, NULL::text, NULL::date, NULL::date,
                        NULL::bigint, NULL::bigint, NULL::timestamptz;
    RETURN;
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  IF tenancy.assert_authority(p_session_id, 'platform.billing.read') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::uuid, NULL::text, NULL::text, NULL::date, NULL::date,
                        NULL::bigint, NULL::bigint, NULL::timestamptz;
    RETURN;
  END IF;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (NULL, v_actor_identity, 'platform', v_actor, 'platform.billing_subscriptions_read', NULL, NULL, 'success',
          p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('limit', p_limit, 'continued', p_after_id IS NOT NULL));
  RETURN QUERY
  SELECT 'ok', s.id, s.merchant_id, m.name, s.status, s.trial_ends_on, s.next_invoice_on,
         (SELECT c.price_minor FROM billing.custom_prices c
           WHERE c.subscription_id = s.id ORDER BY c.set_at DESC, c.id DESC LIMIT 1),
         coalesce((SELECT sum(i.amount_minor) FROM billing.invoices i
                    WHERE i.merchant_id = s.merchant_id AND i.status = 'issued'), 0)::bigint,
         s.created_at
    FROM billing.subscriptions s JOIN tenancy.merchants m ON m.id = s.merchant_id
   WHERE p_after_id IS NULL OR (s.created_at, s.id) < (p_after_created_at, p_after_id)
   ORDER BY s.created_at DESC, s.id DESC
   LIMIT p_limit + 1;
END
$fn$;

CREATE FUNCTION billing.platform_list_invoices(p_session_id uuid, p_limit integer,
  p_after_created_at timestamptz DEFAULT NULL, p_after_id uuid DEFAULT NULL,
  p_ip text DEFAULT NULL, p_user_agent text DEFAULT NULL, p_request_id text DEFAULT NULL)
RETURNS TABLE (outcome text, id uuid, merchant_id uuid, merchant_name text, billing_on date, period_end date,
  agents_counted integer, amount_minor bigint, status text, created_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'page size out of range' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF (p_after_created_at IS NULL) <> (p_after_id IS NULL) THEN
    RAISE EXCEPTION 'a cursor position has both its timestamp and its id' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::uuid, NULL::text, NULL::date, NULL::date, NULL::integer,
                        NULL::bigint, NULL::text, NULL::timestamptz;
    RETURN;
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  IF tenancy.assert_authority(p_session_id, 'platform.billing.read') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::uuid, NULL::text, NULL::date, NULL::date, NULL::integer,
                        NULL::bigint, NULL::text, NULL::timestamptz;
    RETURN;
  END IF;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (NULL, v_actor_identity, 'platform', v_actor, 'platform.billing_invoices_read', NULL, NULL, 'success',
          p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('limit', p_limit, 'continued', p_after_id IS NOT NULL));
  RETURN QUERY
  SELECT 'ok', i.id, i.merchant_id, m.name, i.billing_on, i.period_end, i.agents_counted, i.amount_minor, i.status,
         i.created_at
    FROM billing.invoices i JOIN tenancy.merchants m ON m.id = i.merchant_id
   WHERE p_after_id IS NULL OR (i.created_at, i.id) < (p_after_created_at, p_after_id)
   ORDER BY i.created_at DESC, i.id DESC
   LIMIT p_limit + 1;
END
$fn$;

-- The dates that gave no invoice, and why (F3, G1): where a business awaiting its price is found (Q9).
CREATE FUNCTION billing.platform_list_unbilled(p_session_id uuid, p_limit integer,
  p_after_created_at timestamptz DEFAULT NULL, p_after_id uuid DEFAULT NULL,
  p_ip text DEFAULT NULL, p_user_agent text DEFAULT NULL, p_request_id text DEFAULT NULL)
RETURNS TABLE (outcome text, id uuid, merchant_id uuid, merchant_name text, billing_on date, reason text,
  created_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'page size out of range' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF (p_after_created_at IS NULL) <> (p_after_id IS NULL) THEN
    RAISE EXCEPTION 'a cursor position has both its timestamp and its id' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::uuid, NULL::text, NULL::date, NULL::text, NULL::timestamptz;
    RETURN;
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  IF tenancy.assert_authority(p_session_id, 'platform.billing.read') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::uuid, NULL::text, NULL::date, NULL::text, NULL::timestamptz;
    RETURN;
  END IF;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (NULL, v_actor_identity, 'platform', v_actor, 'platform.billing_unbilled_read', NULL, NULL, 'success',
          p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('limit', p_limit, 'continued', p_after_id IS NOT NULL));
  RETURN QUERY
  SELECT 'ok', d.id, d.merchant_id, m.name, d.billing_on, d.reason, d.created_at
    FROM billing.periods d JOIN tenancy.merchants m ON m.id = d.merchant_id
   WHERE d.outcome = 'unbilled' AND (p_after_id IS NULL OR (d.created_at, d.id) < (p_after_created_at, p_after_id))
   ORDER BY d.created_at DESC, d.id DESC
   LIMIT p_limit + 1;
END
$fn$;

CREATE FUNCTION billing.merchant_subscription(p_session_id uuid)
RETURNS TABLE (status text, trial_ends_on date, next_invoice_on date, owed_minor bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT b.status, b.trial_ends_on, b.next_invoice_on,
         coalesce((SELECT sum(i.amount_minor) FROM billing.invoices i
                    WHERE i.merchant_id = b.merchant_id AND i.status = 'issued'), 0)::bigint
    FROM identity.session_authority(p_session_id) s
    JOIN billing.subscriptions b ON b.merchant_id = s.merchant_id
   WHERE s.audience = 'merchant' AND 'merchant.subscription.read' = ANY (s.permissions);
$fn$;

CREATE FUNCTION billing.merchant_invoices(p_session_id uuid, p_limit integer,
  p_after_created_at timestamptz DEFAULT NULL, p_after_id uuid DEFAULT NULL)
RETURNS TABLE (id uuid, billing_on date, period_end date, agents_counted integer, amount_minor bigint, status text,
  created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT i.id, i.billing_on, i.period_end, i.agents_counted, i.amount_minor, i.status, i.created_at
    FROM identity.session_authority(p_session_id) s
    JOIN billing.invoices i ON i.merchant_id = s.merchant_id
   WHERE s.audience = 'merchant' AND 'merchant.subscription.read' = ANY (s.permissions)
     AND (p_after_id IS NULL OR (i.created_at, i.id) < (p_after_created_at, p_after_id))
   ORDER BY i.created_at DESC, i.id DESC
   LIMIT least(greatest(p_limit, 1), 100) + 1;
$fn$;

REVOKE ALL ON FUNCTION billing.next_billing_date(date, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION billing.active_agents(uuid, date) FROM PUBLIC;
REVOKE ALL ON FUNCTION billing.platform_list_plans(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION billing.create_price(uuid, integer, integer, bigint, date, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION billing.start_subscription(uuid, uuid, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION billing.set_custom_price(uuid, uuid, bigint, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION billing.issue_invoices(uuid, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION billing.platform_list_subscriptions(uuid, integer, timestamptz, uuid, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION billing.platform_list_invoices(uuid, integer, timestamptz, uuid, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION billing.platform_list_unbilled(uuid, integer, timestamptz, uuid, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION billing.merchant_subscription(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION billing.merchant_invoices(uuid, integer, timestamptz, uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION billing.platform_list_plans(uuid) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION billing.create_price(uuid, integer, integer, bigint, date, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION billing.start_subscription(uuid, uuid, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION billing.set_custom_price(uuid, uuid, bigint, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION billing.issue_invoices(uuid, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION billing.platform_list_subscriptions(uuid, integer, timestamptz, uuid, text, text, text)
  TO alphakolect_app;
GRANT EXECUTE ON FUNCTION billing.platform_list_invoices(uuid, integer, timestamptz, uuid, text, text, text)
  TO alphakolect_app;
GRANT EXECUTE ON FUNCTION billing.platform_list_unbilled(uuid, integer, timestamptz, uuid, text, text, text)
  TO alphakolect_app;
GRANT EXECUTE ON FUNCTION billing.merchant_subscription(uuid) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION billing.merchant_invoices(uuid, integer, timestamptz, uuid) TO alphakolect_app;

-- P4's lifecycle function, unchanged but for the history row each change now writes (G1).
CREATE OR REPLACE FUNCTION tenancy.set_merchant_status(p_session_id uuid, p_merchant_id uuid, p_action text, p_reason text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, status text, actor_identity_id uuid, actor_membership_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_actor_identity uuid;
  v_actor_membership uuid;
  v_owner_verified boolean;
  v_owner uuid;
  v_status text;
  v_found boolean;
  v_new text;
  v_reason text := btrim(p_reason);
BEGIN
  IF p_action NOT IN ('deactivate', 'reactivate') THEN
    RAISE EXCEPTION 'unknown lifecycle action' USING ERRCODE = 'check_violation';
  END IF;

  -- Unlocked lookup (§7.2): the session's platform membership (the actor). Then the footprint — the actor (S, category
  -- 1, first), the merchant (NKU), the owner's identity (S) — and the authority, from the resolver, under those locks.
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor_membership
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor_identity IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::text, NULL::uuid, NULL::uuid;
    RETURN;
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor_membership], NULL);
  SELECT m.status INTO v_status FROM tenancy.merchants m WHERE m.id = p_merchant_id FOR NO KEY UPDATE;
  v_found := FOUND;
  -- The owner's verification decides where a reactivation lands (BR-2.2). With the merchant held, its owner cannot
  -- change (an ownership transfer locks the merchant first): the owner's identity is locked after it, by id.
  SELECT mm.identity_id INTO v_owner FROM tenancy.merchant_memberships mm
   WHERE mm.merchant_id = p_merchant_id AND mm.kind = 'owner';
  SELECT i.email_verified_at IS NOT NULL INTO v_owner_verified FROM identity.identities i
   WHERE i.id = v_owner FOR SHARE;
  IF tenancy.assert_authority(p_session_id, 'platform.merchants.lifecycle') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::text, NULL::uuid, NULL::uuid;
    RETURN;
  END IF;
  IF NOT v_found THEN
    RETURN QUERY SELECT 'not_found', NULL::text, v_actor_identity, v_actor_membership;
    RETURN;
  END IF;

  IF p_action = 'deactivate' THEN
    IF v_status NOT IN ('active', 'pending_verification') THEN
      RETURN QUERY SELECT 'invalid_transition', v_status, v_actor_identity, v_actor_membership;
      RETURN;
    END IF;
    IF v_reason IS NULL OR char_length(v_reason) NOT BETWEEN 1 AND 500 THEN
      RETURN QUERY SELECT 'invalid_reason', v_status, v_actor_identity, v_actor_membership;
      RETURN;
    END IF;
    v_new := 'deactivated';
    UPDATE tenancy.merchants
       SET status = v_new, deactivated_at = now(), deactivation_reason = v_reason, updated_at = now()
     WHERE id = p_merchant_id;
    INSERT INTO billing.lifecycle_history (merchant_id, deactivated) VALUES (p_merchant_id, true);
    INSERT INTO audit.audit_events
      (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
       ip, user_agent, request_id, summary)
    VALUES (p_merchant_id, v_actor_identity, 'platform', v_actor_membership, 'platform.merchant_deactivated',
            'merchant', p_merchant_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
            jsonb_build_object('status', v_new, 'reason', v_reason));
  ELSE
    IF v_status <> 'deactivated' THEN
      RETURN QUERY SELECT 'invalid_transition', v_status, v_actor_identity, v_actor_membership;
      RETURN;
    END IF;
    -- Never verifies anything: an unverified owner's business goes back to pending_verification (BR-2.2).
    v_new := CASE WHEN coalesce(v_owner_verified, false) THEN 'active' ELSE 'pending_verification' END;
    UPDATE tenancy.merchants
       SET status = v_new, deactivated_at = NULL, deactivation_reason = NULL, updated_at = now()
     WHERE id = p_merchant_id;
    INSERT INTO billing.lifecycle_history (merchant_id, deactivated) VALUES (p_merchant_id, false);
    INSERT INTO audit.audit_events
      (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
       ip, user_agent, request_id, summary)
    VALUES (p_merchant_id, v_actor_identity, 'platform', v_actor_membership, 'platform.merchant_reactivated',
            'merchant', p_merchant_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
            jsonb_build_object('status', v_new));
  END IF;

  RETURN QUERY SELECT 'ok', v_new, v_actor_identity, v_actor_membership;
END
$function$;
