-- P10 slice 4: a restoration is recorded in one place, for a confirmed payment and a confirmed cancellation alike.
-- The caller holds the business's subscription and has just made it active; this only adds the two records. The
-- payment decision is slice 3's with its two inserts moved here. Forward-only.

CREATE FUNCTION billing.record_restoration_locked(p_merchant_id uuid, p_subscription_id uuid, p_invoice_id uuid,
  p_identity_id uuid, p_membership_id uuid, p_ip text, p_user_agent text, p_request_id text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  INSERT INTO billing.standing_changes (merchant_id, subscription_id, restricted, invoice_id, made_by, identity_id)
  VALUES (p_merchant_id, p_subscription_id, false, p_invoice_id, 'team', p_identity_id);
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (p_merchant_id, p_identity_id, 'platform', p_membership_id, 'billing.restored',
          'billing_invoice', p_invoice_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('billingOn',
            (SELECT i.billing_on::text FROM billing.invoices i WHERE i.id = p_invoice_id)));
END
$fn$;
REVOKE ALL ON FUNCTION billing.record_restoration_locked(uuid, uuid, uuid, uuid, uuid, text, text, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION billing.decide_payment(p_session_id uuid, p_payment_id uuid, p_decision text, p_reason text,
  p_ip text DEFAULT NULL, p_user_agent text DEFAULT NULL, p_request_id text DEFAULT NULL)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_restored uuid;
  v_actor uuid;
  v_actor_identity uuid;
  v_merchant uuid;
  v_subscription uuid;
  v_payment billing.payments%ROWTYPE;
  v_reason text := btrim(coalesce(p_reason, ''));
BEGIN
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  SELECT x.merchant_id, i.subscription_id INTO v_merchant, v_subscription
    FROM billing.payments x JOIN billing.invoices i ON i.id = x.invoice_id WHERE x.id = p_payment_id;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  -- Every payment command of a business queues here, so the payment read next is the one decided on.
  PERFORM billing.lock_subscriptions(NULL, ARRAY[v_subscription]);
  IF tenancy.assert_authority(p_session_id, 'platform.billing.verify') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  SELECT * INTO v_payment FROM billing.payments x WHERE x.id = p_payment_id;
  IF v_payment.id IS NULL THEN
    RETURN QUERY SELECT 'not_found';
    RETURN;
  END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('confirmed', 'rejected') THEN
    RETURN QUERY SELECT 'invalid';
    RETURN;
  END IF;
  IF v_payment.status <> 'pending' THEN
    RETURN QUERY SELECT CASE WHEN v_payment.status = p_decision AND v_payment.decided_by_identity_id = v_actor_identity
                             THEN 'replayed' ELSE 'already_decided' END;
    RETURN;
  END IF;
  IF v_payment.submitted_by_identity_id = v_actor_identity THEN
    RETURN QUERY SELECT 'same_person';
    RETURN;
  END IF;
  IF p_decision = 'rejected' AND char_length(v_reason) NOT BETWEEN 1 AND 200 THEN
    RETURN QUERY SELECT 'invalid';
    RETURN;
  END IF;
  IF p_decision = 'confirmed' AND EXISTS (
       SELECT 1 FROM billing.payments x WHERE x.status = 'confirmed' AND x.reference = v_payment.reference)
  THEN
    RETURN QUERY SELECT 'reference_used';
    RETURN;
  END IF;
  BEGIN
    UPDATE billing.payments
       SET status = p_decision, decided_by_identity_id = v_actor_identity, decided_at = now(),
           rejection_reason = CASE WHEN p_decision = 'rejected' THEN v_reason END
     WHERE id = p_payment_id;
  EXCEPTION WHEN unique_violation THEN
    RETURN QUERY SELECT 'reference_used';
    RETURN;
  END;
  -- Each event named in full: the activity record's guard reads the names from this text.
  IF p_decision = 'confirmed' THEN
    UPDATE billing.invoices SET status = 'paid' WHERE id = v_payment.invoice_id;
    -- BR-10.5, Q5: with everything owed now paid, a restricted business is restored in the same step. Its
    -- subscription is held, so no other confirmation and no scheduled restriction runs beside this.
    IF NOT EXISTS (SELECT 1 FROM billing.invoices i
                    WHERE i.merchant_id = v_payment.merchant_id AND i.status = 'issued') THEN
      UPDATE billing.subscriptions SET status = 'active', updated_at = now()
       WHERE merchant_id = v_payment.merchant_id AND status = 'suspended'
      RETURNING id INTO v_restored;
      IF v_restored IS NOT NULL THEN
        PERFORM billing.record_restoration_locked(v_payment.merchant_id, v_restored, v_payment.invoice_id,
          v_actor_identity, v_actor, p_ip, p_user_agent, p_request_id);
      END IF;
    END IF;
    INSERT INTO audit.audit_events
      (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
       ip, user_agent, request_id, summary)
    VALUES (v_payment.merchant_id, v_actor_identity, 'platform', v_actor, 'billing.payment_confirmed',
            'billing_payment', p_payment_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
            jsonb_build_object('amountMinor', v_payment.amount_minor::text));
  ELSE
    INSERT INTO audit.audit_events
      (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
       ip, user_agent, request_id, summary)
    VALUES (v_payment.merchant_id, v_actor_identity, 'platform', v_actor, 'billing.payment_rejected',
            'billing_payment', p_payment_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
            jsonb_build_object('reason', v_reason));
  END IF;
  RETURN QUERY SELECT 'ok';
END
$fn$;
