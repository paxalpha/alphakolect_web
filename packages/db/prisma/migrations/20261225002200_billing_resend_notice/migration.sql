-- P10: the team sends an invoice's notice again after it failed or reached nobody. The seven days run from when the new
-- one is shown. Forward-only.

CREATE FUNCTION billing.resend_notice(p_session_id uuid, p_invoice_id uuid, p_ip text DEFAULT NULL,
  p_user_agent text DEFAULT NULL, p_request_id text DEFAULT NULL)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
  v_merchant uuid;
  v_subscription uuid;
  v_invoice billing.invoices%ROWTYPE;
  v_attempt integer;
  v_ref text;
  v_event uuid;
BEGIN
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  SELECT i.merchant_id, i.subscription_id INTO v_merchant, v_subscription
    FROM billing.invoices i WHERE i.id = p_invoice_id;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  -- Two presses, and a payment being decided, queue here.
  PERFORM billing.lock_subscriptions(NULL, ARRAY[v_subscription]);
  IF tenancy.assert_authority(p_session_id, 'platform.billing.manage') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  SELECT * INTO v_invoice FROM billing.invoices i WHERE i.id = p_invoice_id;
  IF v_invoice.id IS NULL THEN
    RETURN QUERY SELECT 'not_found';
    RETURN;
  END IF;
  IF v_invoice.status <> 'issued' THEN
    RETURN QUERY SELECT 'not_payable';
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM tenancy.merchant_memberships mm
                  WHERE mm.merchant_id = v_invoice.merchant_id AND mm.kind = 'owner' AND mm.status = 'active') THEN
    RETURN QUERY SELECT 'no_owner';
    RETURN;
  END IF;
  IF billing.notice_state(p_invoice_id) NOT IN ('failed', 'nobody') THEN
    RETURN QUERY SELECT 'not_failed';
    RETURN;
  END IF;
  v_attempt := 1 + coalesce((SELECT max(r.attempt) FROM billing.notice_resends r
                              WHERE r.invoice_id = p_invoice_id), 1);
  -- a subject of its own, so that nothing about the earlier attempt is needed
  v_ref := 'billing:invoice_issued:' || p_invoice_id || ':' || v_attempt;
  SELECT e.event_id INTO v_event
    FROM jobs.enqueue_event('billing.invoice.issued', 1, v_invoice.merchant_id, v_ref, 1, v_ref, util.wat_date(),
                            '{}'::jsonb) e;
  INSERT INTO billing.notice_resends (merchant_id, invoice_id, attempt, event_id, requested_by_identity_id)
  VALUES (v_invoice.merchant_id, p_invoice_id, v_attempt, v_event, v_actor_identity);
  INSERT INTO audit.audit_events
      (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
       ip, user_agent, request_id, summary)
    VALUES (v_invoice.merchant_id, v_actor_identity, 'platform', v_actor, 'billing.notice_resent',
            'billing_invoice', p_invoice_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
            jsonb_build_object('billingOn', v_invoice.billing_on::text, 'attempt', v_attempt));
  RETURN QUERY SELECT 'ok';
END
$fn$;
REVOKE ALL ON FUNCTION billing.resend_notice(uuid, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.resend_notice(uuid, uuid, text, text, text) TO alphakolect_app;
