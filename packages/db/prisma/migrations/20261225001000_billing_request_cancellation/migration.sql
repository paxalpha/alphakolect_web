-- P10 slice 4: ask for an invoice to be cancelled. A reason is required. A payment waiting to be decided is decided
-- first, so a claim that may be real money is never set aside by a cancellation. Forward-only.

CREATE FUNCTION billing.request_cancellation(p_session_id uuid, p_invoice_id uuid, p_reason text,
  p_ip text DEFAULT NULL, p_user_agent text DEFAULT NULL, p_request_id text DEFAULT NULL)
RETURNS TABLE (outcome text, id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
  v_merchant uuid;
  v_subscription uuid;
  v_invoice billing.invoices%ROWTYPE;
  v_open billing.invoice_cancellations%ROWTYPE;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_id uuid := util.uuid_v7();
BEGIN
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  SELECT i.merchant_id, i.subscription_id INTO v_merchant, v_subscription
    FROM billing.invoices i WHERE i.id = p_invoice_id;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  -- Payments and cancellations of a business queue here, so what is read next is what is acted on.
  PERFORM billing.lock_subscriptions(NULL, ARRAY[v_subscription]);
  IF tenancy.assert_authority(p_session_id, 'platform.billing.record') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  SELECT * INTO v_invoice FROM billing.invoices i WHERE i.id = p_invoice_id;
  IF v_invoice.id IS NULL THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid;
    RETURN;
  END IF;
  IF char_length(v_reason) NOT BETWEEN 1 AND 200 THEN
    RETURN QUERY SELECT 'invalid', NULL::uuid;
    RETURN;
  END IF;
  IF v_invoice.status <> 'issued' THEN
    RETURN QUERY SELECT CASE v_invoice.status WHEN 'paid' THEN 'already_paid' ELSE 'not_payable' END, NULL::uuid;
    RETURN;
  END IF;
  SELECT * INTO v_open FROM billing.invoice_cancellations c
   WHERE c.invoice_id = p_invoice_id AND c.status = 'requested';
  IF v_open.id IS NOT NULL THEN
    RETURN QUERY SELECT CASE WHEN v_open.requested_by_identity_id = v_actor_identity AND v_open.reason = v_reason
                             THEN 'replayed' ELSE 'already_requested' END, v_open.id;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM billing.payments p WHERE p.invoice_id = p_invoice_id AND p.status = 'pending') THEN
    RETURN QUERY SELECT 'payment_pending', NULL::uuid;
    RETURN;
  END IF;
  INSERT INTO billing.invoice_cancellations (id, merchant_id, invoice_id, reason, requested_by_identity_id)
  VALUES (v_id, v_invoice.merchant_id, p_invoice_id, v_reason, v_actor_identity);
  INSERT INTO audit.audit_events
      (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
       ip, user_agent, request_id, summary)
    VALUES (v_invoice.merchant_id, v_actor_identity, 'platform', v_actor, 'billing.cancellation_requested',
            'billing_invoice', p_invoice_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
            jsonb_build_object('billingOn', v_invoice.billing_on::text, 'reason', v_reason));
  RETURN QUERY SELECT 'ok', v_id;
END
$fn$;
REVOKE ALL ON FUNCTION billing.request_cancellation(uuid, uuid, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.request_cancellation(uuid, uuid, text, text, text, text) TO alphakolect_app;
