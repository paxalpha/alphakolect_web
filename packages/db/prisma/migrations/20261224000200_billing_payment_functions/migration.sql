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
CREATE FUNCTION billing.add_payment(p_merchant_id uuid, p_invoice_id uuid, p_amount_minor bigint, p_method text,
  p_reference text, p_idem_key text, p_identity_id uuid, p_audience text, p_membership_id uuid,
  p_ip text, p_user_agent text, p_request_id text)
RETURNS TABLE (outcome text, id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_reference text := btrim(coalesce(p_reference, ''));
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
REVOKE ALL ON FUNCTION billing.add_payment(uuid, uuid, bigint, text, text, text, uuid, text, uuid, text, text, text)
  FROM PUBLIC;
