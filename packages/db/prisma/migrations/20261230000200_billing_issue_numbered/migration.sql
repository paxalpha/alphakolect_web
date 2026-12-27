-- P10: issuing gives each invoice the next number. The button and the scheduled run hold the counter, hand out numbers
-- as invoices are made, and move it on by as many as were made. The functions are as they were, with that.
-- Forward-only.

DROP FUNCTION billing.issue_subscription_locked(uuid, uuid, uuid, text, text, text);
CREATE FUNCTION billing.issue_subscription_locked(p_subscription_id uuid, p_actor_identity uuid,
  p_actor_membership uuid, p_ip text, p_user_agent text, p_request_id text, p_next_number bigint)
RETURNS TABLE (issued integer, unbilled integer, next_on date, billed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_today date := util.wat_date();
  v_sub record;
  v_wait record;
  v_on date;
  v_following date;
  v_moment timestamptz;
  v_reason text;
  v_agents integer;
  v_price bigint;
  v_invoice uuid;
  v_issued integer := 0;
  v_unbilled integer := 0;
  v_billed boolean := false;
BEGIN
  SELECT s.id, s.merchant_id, s.anchor_day, s.next_invoice_on, s.created_at INTO v_sub
    FROM billing.subscriptions s WHERE s.id = p_subscription_id;

  -- dates that waited for a price, now that one may be set
  FOR v_wait IN
    SELECT d.billing_on FROM billing.periods d
     WHERE d.subscription_id = v_sub.id AND d.outcome = 'unbilled' AND d.reason = 'awaiting_price'
       AND NOT EXISTS (SELECT 1 FROM billing.invoices i
                        WHERE i.subscription_id = d.subscription_id AND i.billing_on = d.billing_on)
     ORDER BY d.billing_on
  LOOP
    v_price := NULL;
    v_agents := billing.active_agents(v_sub.merchant_id, v_wait.billing_on);
    IF v_agents >= 21 THEN
      SELECT c.price_minor INTO v_price FROM billing.custom_prices c
       WHERE c.subscription_id = v_sub.id ORDER BY c.set_at DESC, c.id DESC LIMIT 1;
    ELSE
      SELECT p.price_minor INTO v_price FROM billing.plans p
       WHERE p.min_agents <= greatest(v_agents, 1) AND p.max_agents >= greatest(v_agents, 1)
         AND p.effective_from <= v_wait.billing_on
       ORDER BY p.effective_from DESC LIMIT 1;
    END IF;
    IF v_price IS NOT NULL THEN
      v_invoice := NULL;
      INSERT INTO billing.invoices (merchant_id, subscription_id, billing_on, period_end, agents_counted, amount_minor,
        number)
      VALUES (v_sub.merchant_id, v_sub.id, v_wait.billing_on,
              billing.next_billing_date(v_wait.billing_on, v_sub.anchor_day) - 1, v_agents, v_price, p_next_number + v_issued)
      ON CONFLICT (subscription_id, billing_on) DO NOTHING
      RETURNING billing.invoices.id INTO v_invoice;
      IF v_invoice IS NOT NULL THEN
        v_issued := v_issued + 1;
        v_billed := true;
        INSERT INTO audit.audit_events
          (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id,
           outcome, ip, user_agent, request_id, summary)
        VALUES (v_sub.merchant_id, p_actor_identity,
                CASE WHEN p_actor_identity IS NOT NULL THEN 'platform' END, p_actor_membership,
                'billing.invoice_issued', 'billing_invoice', v_invoice::text, 'success', p_ip,
                left(p_user_agent, 512), p_request_id,
                jsonb_build_object('amountMinor', v_price::text, 'billingOn', v_wait.billing_on::text));
      END IF;
    END IF;
  END LOOP;

  v_on := v_sub.next_invoice_on;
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
      INSERT INTO billing.invoices (merchant_id, subscription_id, billing_on, period_end, agents_counted, amount_minor,
        number)
      VALUES (v_sub.merchant_id, v_sub.id, v_on, v_following - 1, v_agents, v_price, p_next_number + v_issued)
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
        VALUES (v_sub.merchant_id, p_actor_identity,
                CASE WHEN p_actor_identity IS NOT NULL THEN 'platform' END, p_actor_membership, 'billing.invoice_issued',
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
  RETURN QUERY SELECT v_issued, v_unbilled, v_on, v_billed;
END
$fn$;
REVOKE ALL ON FUNCTION billing.issue_subscription_locked(uuid, uuid, uuid, text, text, text, bigint) FROM PUBLIC;

CREATE OR REPLACE FUNCTION billing.issue_invoices(p_session_id uuid,
  p_ip text DEFAULT NULL, p_user_agent text DEFAULT NULL, p_request_id text DEFAULT NULL)
RETURNS TABLE (outcome text, issued integer, unbilled integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
  v_today date := util.wat_date();
  v_sub record;
  v_one record;
  v_issued integer := 0;
  v_unbilled integer := 0;
  v_due uuid[];
  v_last bigint;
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
                  WHERE s.status <> 'cancelled' AND (s.next_invoice_on <= v_today OR billing.has_waiting_price(s.id)));
  PERFORM tenancy.lock_merchants(
    ARRAY(SELECT s.merchant_id FROM billing.subscriptions s WHERE s.id = ANY (v_due)), NULL);
  PERFORM billing.lock_subscriptions(NULL, v_due);
  -- the number series, held before anything is written
  SELECT c.last_number INTO v_last FROM billing.invoice_counter c WHERE c.id = 1 FOR NO KEY UPDATE;
  IF tenancy.assert_authority(p_session_id, 'platform.billing.manage') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', 0, 0;
    RETURN;
  END IF;
  -- Read after the locks: a second caller waits, then finds the dates already moved on.
  FOR v_sub IN
    SELECT s.id FROM billing.subscriptions s
     WHERE s.id = ANY (v_due) AND s.status <> 'cancelled'
       AND (s.next_invoice_on <= v_today OR billing.has_waiting_price(s.id))
     ORDER BY s.id
  LOOP
    SELECT * INTO v_one
      FROM billing.issue_subscription_locked(v_sub.id, v_actor_identity, v_actor, p_ip, p_user_agent, p_request_id,
                                             v_last + 1 + v_issued);
    v_issued := v_issued + v_one.issued;
    v_unbilled := v_unbilled + v_one.unbilled;
    -- The trial ends with the first invoice; an unbilled date leaves it as it was.
    UPDATE billing.subscriptions s
       SET next_invoice_on = v_one.next_on,
           status = CASE WHEN s.status = 'trial' AND v_one.billed THEN 'active' ELSE s.status END,
           updated_at = now()
     WHERE s.id = v_sub.id;
  END LOOP;
  UPDATE billing.invoice_counter SET last_number = v_last + v_issued WHERE id = 1;
  RETURN QUERY SELECT 'ok', v_issued, v_unbilled;
END
$fn$;

CREATE OR REPLACE FUNCTION billing.issue_due(p_batch integer)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_today date := util.wat_date();
  v_merchants uuid[];
  v_sub record;
  v_one record;
  v_count integer := 0;
  v_last bigint;
  v_issued integer := 0;
BEGIN
  IF p_batch IS NULL OR p_batch < 1 OR p_batch > 5000 THEN
    RAISE EXCEPTION 'JOBS_TASK_REJECTED: the batch is 1 to 5000' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT (SELECT a.enabled FROM billing.automatic_issuing a WHERE a.id = 1) THEN
    RETURN 0;
  END IF;
  -- the number series; held by the button or another run, the next hour will do
  SELECT c.last_number INTO v_last FROM billing.invoice_counter c WHERE c.id = 1 FOR NO KEY UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;
  -- The businesses first, as the button holds them, so that none is deactivated while it is billed.
  v_merchants := ARRAY(
    SELECT m.id FROM tenancy.merchants m
     WHERE EXISTS (SELECT 1 FROM billing.subscriptions s
                    WHERE s.merchant_id = m.id AND s.status <> 'cancelled'
                      AND (s.next_invoice_on <= v_today OR billing.has_waiting_price(s.id)))
     ORDER BY m.id
     LIMIT p_batch
       FOR SHARE SKIP LOCKED);
  FOR v_sub IN
    SELECT s.id FROM billing.subscriptions s
     WHERE s.merchant_id = ANY (v_merchants) AND s.status <> 'cancelled'
       AND (s.next_invoice_on <= v_today OR billing.has_waiting_price(s.id))
     ORDER BY s.id
       FOR NO KEY UPDATE SKIP LOCKED
  LOOP
    SELECT * INTO v_one FROM billing.issue_subscription_locked(v_sub.id, NULL, NULL, NULL, NULL, NULL,
                                                                     v_last + 1 + v_issued);
    v_issued := v_issued + v_one.issued;
    UPDATE billing.subscriptions s
       SET next_invoice_on = v_one.next_on,
           status = CASE WHEN s.status = 'trial' AND v_one.billed THEN 'active' ELSE s.status END,
           updated_at = now()
     WHERE s.id = v_sub.id;
    v_count := v_count + 1;
  END LOOP;
  IF v_issued > 0 THEN
    UPDATE billing.invoice_counter SET last_number = v_last + v_issued WHERE id = 1;
  END IF;
  RETURN v_count;
END
$fn$;
