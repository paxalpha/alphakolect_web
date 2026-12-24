-- P10 slice 4: a second person confirms or declines a cancellation. Confirming voids the invoice and, with nothing
-- else owed, restores a restricted business in the same step, as a confirmed payment does. Forward-only.

CREATE FUNCTION billing.decide_cancellation(p_session_id uuid, p_cancellation_id uuid, p_decision text,
  p_ip text DEFAULT NULL, p_user_agent text DEFAULT NULL, p_request_id text DEFAULT NULL)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
  v_merchant uuid;
  v_subscription uuid;
  v_restored uuid;
  v_request billing.invoice_cancellations%ROWTYPE;
  v_invoice billing.invoices%ROWTYPE;
BEGIN
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  SELECT c.merchant_id, i.subscription_id INTO v_merchant, v_subscription
    FROM billing.invoice_cancellations c JOIN billing.invoices i ON i.id = c.invoice_id
   WHERE c.id = p_cancellation_id;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM billing.lock_subscriptions(NULL, ARRAY[v_subscription]);
  IF tenancy.assert_authority(p_session_id, 'platform.billing.verify') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  SELECT * INTO v_request FROM billing.invoice_cancellations c WHERE c.id = p_cancellation_id;
  IF v_request.id IS NULL THEN
    RETURN QUERY SELECT 'not_found';
    RETURN;
  END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('confirmed', 'declined') THEN
    RETURN QUERY SELECT 'invalid';
    RETURN;
  END IF;
  IF v_request.status <> 'requested' THEN
    RETURN QUERY SELECT CASE WHEN v_request.status = p_decision AND v_request.decided_by_identity_id = v_actor_identity
                             THEN 'replayed' ELSE 'already_decided' END;
    RETURN;
  END IF;
  SELECT * INTO v_invoice FROM billing.invoices i WHERE i.id = v_request.invoice_id;
  IF p_decision = 'confirmed' THEN
    IF v_request.requested_by_identity_id = v_actor_identity THEN
      RETURN QUERY SELECT 'same_person';
      RETURN;
    END IF;
    IF v_invoice.status <> 'issued' THEN
      RETURN QUERY SELECT CASE v_invoice.status WHEN 'paid' THEN 'already_paid' ELSE 'not_payable' END;
      RETURN;
    END IF;
    IF EXISTS (SELECT 1 FROM billing.payments p WHERE p.invoice_id = v_invoice.id AND p.status = 'pending') THEN
      RETURN QUERY SELECT 'payment_pending';
      RETURN;
    END IF;
  END IF;
  UPDATE billing.invoice_cancellations
     SET status = p_decision, decided_by_identity_id = v_actor_identity, decided_at = now()
   WHERE id = p_cancellation_id;
  -- Each event named in full: the activity record's guard reads the names from this text.
  IF p_decision = 'confirmed' THEN
    UPDATE billing.invoices SET status = 'void' WHERE id = v_invoice.id;
    IF NOT EXISTS (SELECT 1 FROM billing.invoices i
                    WHERE i.merchant_id = v_invoice.merchant_id AND i.status = 'issued') THEN
      UPDATE billing.subscriptions SET status = 'active', updated_at = now()
       WHERE merchant_id = v_invoice.merchant_id AND status = 'suspended'
      RETURNING id INTO v_restored;
      IF v_restored IS NOT NULL THEN
        INSERT INTO billing.standing_changes
          (merchant_id, subscription_id, restricted, invoice_id, made_by, identity_id)
        VALUES (v_invoice.merchant_id, v_restored, false, v_invoice.id, 'team', v_actor_identity);
        INSERT INTO audit.audit_events
          (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
           ip, user_agent, request_id, summary)
        VALUES (v_invoice.merchant_id, v_actor_identity, 'platform', v_actor, 'billing.restored',
                'billing_invoice', v_invoice.id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
                jsonb_build_object('billingOn', v_invoice.billing_on::text));
      END IF;
    END IF;
    INSERT INTO audit.audit_events
      (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
       ip, user_agent, request_id, summary)
    VALUES (v_invoice.merchant_id, v_actor_identity, 'platform', v_actor, 'billing.invoice_cancelled',
            'billing_invoice', v_invoice.id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
            jsonb_build_object('billingOn', v_invoice.billing_on::text));
  ELSE
    INSERT INTO audit.audit_events
      (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
       ip, user_agent, request_id, summary)
    VALUES (v_invoice.merchant_id, v_actor_identity, 'platform', v_actor, 'billing.cancellation_declined',
            'billing_invoice', v_invoice.id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
            jsonb_build_object('billingOn', v_invoice.billing_on::text));
  END IF;
  RETURN QUERY SELECT 'ok';
END
$fn$;
REVOKE ALL ON FUNCTION billing.decide_cancellation(uuid, uuid, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.decide_cancellation(uuid, uuid, text, text, text, text) TO alphakolect_app;
