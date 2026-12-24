-- P10 slice 2: the permissions, activity events and functions of payments. Each takes the caller's session and decides
-- the permission inside (ADR-16). Lock order: the business (2), the actor (1, 3, 7), billing (19). Nothing here posts
-- to the ledger or calls a provider.

INSERT INTO identity.permission_catalog (identifier, scope, grantable, description) VALUES
  ('merchant.subscription.pay', 'merchant', true,
   'Report a payment made to AlphaKolect for an invoice'),
  ('platform.billing.record', 'platform', true,
   'Record a payment a business made outside the app'),
  ('platform.billing.verify', 'platform', true,
   'Confirm or reject a payment somebody else reported or recorded');

INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('billing.payment_submitted', 'success', 'atomic', 'A',
   '{"amountMinor": {"type": "string", "max": 20}, "method": {"type": "string", "max": 16}}'),
  ('billing.payment_confirmed', 'success', 'atomic', 'A', '{"amountMinor": {"type": "string", "max": 20}}'),
  ('billing.payment_rejected', 'success', 'atomic', 'A', '{"reason": {"type": "string", "max": 200}}'),
  ('billing.payment_submitted', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}'),
  ('billing.payment_confirmed', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}'),
  ('billing.payment_rejected', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}'),
  ('platform.billing_payments_read', 'success', 'sensitive_read', NULL,
   '{"limit": {"type": "integer"}, "continued": {"type": "boolean"}}'),
  ('platform.billing_payments_read', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}');

-- The checks and the insert, for a caller that holds the business, the actor and the subscription.
CREATE FUNCTION billing.add_payment_locked(p_merchant_id uuid, p_invoice_id uuid, p_amount_minor bigint, p_method text,
  p_reference text, p_idem_key text, p_identity_id uuid, p_audience text, p_membership_id uuid,
  p_ip text, p_user_agent text, p_request_id text)
RETURNS TABLE (outcome text, id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_reference text := upper(btrim(coalesce(p_reference, '')));
  v_existing billing.payments%ROWTYPE;
  v_invoice billing.invoices%ROWTYPE;
  v_id uuid;
BEGIN
  SELECT * INTO v_existing FROM billing.payments x
   WHERE x.submitted_by_identity_id = p_identity_id AND x.idem_key = p_idem_key;
  IF v_existing.id IS NOT NULL THEN
    IF v_existing.invoice_id = p_invoice_id AND v_existing.amount_minor = p_amount_minor
       AND v_existing.method = p_method AND v_existing.reference = v_reference THEN
      RETURN QUERY SELECT 'replayed', v_existing.id;
    ELSE
      RETURN QUERY SELECT 'key_reused', NULL::uuid;
    END IF;
    RETURN;
  END IF;
  IF p_method IS NULL OR p_method NOT IN ('bank_transfer', 'cash')
     OR p_amount_minor IS NULL OR p_amount_minor < 1
     OR char_length(v_reference) NOT BETWEEN 1 AND 64
     OR coalesce(p_idem_key, '') !~ '^[\x21-\x7e]{1,255}$' THEN
    RETURN QUERY SELECT 'invalid', NULL::uuid;
    RETURN;
  END IF;
  SELECT * INTO v_invoice FROM billing.invoices i WHERE i.id = p_invoice_id AND i.merchant_id = p_merchant_id;
  IF v_invoice.status IS DISTINCT FROM 'issued' THEN
    RETURN QUERY SELECT CASE v_invoice.status WHEN 'paid' THEN 'already_paid' ELSE 'not_payable' END, NULL::uuid;
    RETURN;
  END IF;
  IF p_amount_minor <> v_invoice.amount_minor THEN
    RETURN QUERY SELECT 'amount_mismatch', NULL::uuid;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM billing.payments x WHERE x.invoice_id = p_invoice_id AND x.status = 'pending') THEN
    RETURN QUERY SELECT 'pending_exists', NULL::uuid;
    RETURN;
  END IF;
  -- The contested insert last (L3).
  BEGIN
    INSERT INTO billing.payments
      (merchant_id, invoice_id, amount_minor, method, reference, idem_key, submitted_by_identity_id,
       submitted_by_audience)
    VALUES (p_merchant_id, p_invoice_id, p_amount_minor, p_method, v_reference, p_idem_key, p_identity_id, p_audience)
    RETURNING billing.payments.id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    RETURN QUERY SELECT 'key_reused', NULL::uuid;
    RETURN;
  END;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (p_merchant_id, p_identity_id, p_audience, p_membership_id, 'billing.payment_submitted', 'billing_payment',
          v_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('amountMinor', p_amount_minor::text, 'method', p_method));
  RETURN QUERY SELECT 'ok', v_id;
END
$fn$;
REVOKE ALL ON FUNCTION billing.add_payment_locked(uuid, uuid, bigint, text, text, text, uuid, text, uuid, text, text, text)
  FROM PUBLIC;

CREATE FUNCTION billing.submit_payment(p_session_id uuid, p_invoice_id uuid, p_amount_minor bigint, p_method text,
  p_reference text, p_idem_key text, p_ip text DEFAULT NULL, p_user_agent text DEFAULT NULL,
  p_request_id text DEFAULT NULL)
RETURNS TABLE (outcome text, id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_merchant uuid;
  v_actor uuid;
  v_actor_identity uuid;
  v_actor_role uuid;
  v_subscription uuid;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  SELECT i.subscription_id INTO v_subscription
    FROM billing.invoices i WHERE i.id = p_invoice_id AND i.merchant_id = v_merchant;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM billing.lock_subscriptions(NULL, ARRAY[v_subscription]);
  IF tenancy.assert_authority(p_session_id, 'merchant.subscription.pay') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  IF v_subscription IS NULL THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid;
    RETURN;
  END IF;
  RETURN QUERY SELECT * FROM billing.add_payment_locked(v_merchant, p_invoice_id, p_amount_minor, p_method, p_reference,
    p_idem_key, v_actor_identity, 'merchant', v_actor, p_ip, p_user_agent, p_request_id);
END
$fn$;
REVOKE ALL ON FUNCTION billing.submit_payment(uuid, uuid, bigint, text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.submit_payment(uuid, uuid, bigint, text, text, text, text, text, text)
  TO alphakolect_app;

CREATE FUNCTION billing.record_payment(p_session_id uuid, p_invoice_id uuid, p_amount_minor bigint, p_method text,
  p_reference text, p_idem_key text, p_ip text DEFAULT NULL, p_user_agent text DEFAULT NULL,
  p_request_id text DEFAULT NULL)
RETURNS TABLE (outcome text, id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
  v_merchant uuid;
  v_subscription uuid;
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
  PERFORM billing.lock_subscriptions(NULL, ARRAY[v_subscription]);
  IF tenancy.assert_authority(p_session_id, 'platform.billing.record') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid;
    RETURN;
  END IF;
  RETURN QUERY SELECT * FROM billing.add_payment_locked(v_merchant, p_invoice_id, p_amount_minor, p_method, p_reference,
    p_idem_key, v_actor_identity, 'platform', v_actor, p_ip, p_user_agent, p_request_id);
END
$fn$;
REVOKE ALL ON FUNCTION billing.record_payment(uuid, uuid, bigint, text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.record_payment(uuid, uuid, bigint, text, text, text, text, text, text)
  TO alphakolect_app;

CREATE FUNCTION billing.decide_payment(p_session_id uuid, p_payment_id uuid, p_decision text, p_reason text,
  p_ip text DEFAULT NULL, p_user_agent text DEFAULT NULL, p_request_id text DEFAULT NULL)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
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
REVOKE ALL ON FUNCTION billing.decide_payment(uuid, uuid, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.decide_payment(uuid, uuid, text, text, text, text, text) TO alphakolect_app;

CREATE FUNCTION billing.merchant_payments(p_session_id uuid, p_limit integer,
  p_after_created_at timestamptz DEFAULT NULL, p_after_id uuid DEFAULT NULL)
RETURNS TABLE (id uuid, invoice_id uuid, billing_on date, amount_minor bigint, method text, reference text, status text,
  rejection_reason text, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT p.id, p.invoice_id, i.billing_on, p.amount_minor, p.method, p.reference, p.status, p.rejection_reason,
         p.submitted_at
    FROM identity.session_authority(p_session_id) s
    JOIN billing.payments p ON p.merchant_id = s.merchant_id
    JOIN billing.invoices i ON i.id = p.invoice_id AND i.merchant_id = s.merchant_id
   WHERE s.audience = 'merchant' AND 'merchant.subscription.read' = ANY (s.permissions)
     AND (p_after_id IS NULL OR (p.submitted_at, p.id) < (p_after_created_at, p_after_id))
   ORDER BY p.submitted_at DESC, p.id DESC
   LIMIT least(greatest(p_limit, 1), 100) + 1;
$fn$;
REVOKE ALL ON FUNCTION billing.merchant_payments(uuid, integer, timestamptz, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.merchant_payments(uuid, integer, timestamptz, uuid) TO alphakolect_app;

CREATE FUNCTION billing.platform_list_payments(p_session_id uuid, p_limit integer,
  p_after_created_at timestamptz DEFAULT NULL, p_after_id uuid DEFAULT NULL,
  p_ip text DEFAULT NULL, p_user_agent text DEFAULT NULL, p_request_id text DEFAULT NULL)
RETURNS TABLE (outcome text, id uuid, merchant_id uuid, merchant_name text, invoice_id uuid, billing_on date,
  amount_minor bigint, method text, reference text, status text, rejection_reason text, submitted_by_you boolean,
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
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::uuid, NULL::text, NULL::uuid, NULL::date, NULL::bigint,
                        NULL::text, NULL::text, NULL::text, NULL::text, NULL::boolean, NULL::timestamptz;
    RETURN;
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  IF tenancy.assert_authority(p_session_id, 'platform.billing.read') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::uuid, NULL::text, NULL::uuid, NULL::date, NULL::bigint,
                        NULL::text, NULL::text, NULL::text, NULL::text, NULL::boolean, NULL::timestamptz;
    RETURN;
  END IF;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (NULL, v_actor_identity, 'platform', v_actor, 'platform.billing_payments_read', NULL, NULL, 'success',
          p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('limit', p_limit, 'continued', p_after_id IS NOT NULL));
  RETURN QUERY
  SELECT 'ok', p.id, p.merchant_id, m.name, p.invoice_id, i.billing_on, p.amount_minor, p.method, p.reference, p.status,
         p.rejection_reason, p.submitted_by_identity_id = v_actor_identity, p.submitted_at
    FROM billing.payments p
    JOIN billing.invoices i ON i.id = p.invoice_id
    JOIN tenancy.merchants m ON m.id = p.merchant_id
   WHERE p_after_id IS NULL OR (p.submitted_at, p.id) < (p_after_created_at, p_after_id)
   ORDER BY p.submitted_at DESC, p.id DESC
   LIMIT p_limit + 1;
END
$fn$;
REVOKE ALL ON FUNCTION billing.platform_list_payments(uuid, integer, timestamptz, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.platform_list_payments(uuid, integer, timestamptz, uuid, text, text, text)
  TO alphakolect_app;
