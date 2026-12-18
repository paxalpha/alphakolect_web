-- Sandbox refund state lives beside, and independently of, the checkout journal.
BEGIN;

ALTER TABLE payments.test_checkout_intents
  ADD COLUMN refund_reservation_version bigint NOT NULL DEFAULT 0;

CREATE TABLE payments.test_checkout_refunds (
  id uuid PRIMARY KEY DEFAULT util.uuid_v7(),
  merchant_id uuid NOT NULL,
  intent_id uuid NOT NULL,
  actor_identity_id uuid NOT NULL REFERENCES identity.identities(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  request_digest text NOT NULL CHECK (request_digest ~ '^[0-9a-f]{64}$'),
  amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 1 AND 10000000000000),
  currency text NOT NULL CHECK (currency = 'NGN'),
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 500),
  provider_refund_id bigint CHECK (provider_refund_id > 0),
  provider_updated_at timestamptz CHECK (
    provider_updated_at > '-infinity'::timestamptz AND provider_updated_at < 'infinity'::timestamptz
  ),
  status text NOT NULL CHECK (status IN (
    'requested', 'dispatching', 'submitted', 'pending', 'processing', 'needs-attention', 'failed', 'processed'
  )),
  accounting_status text NOT NULL CHECK (
    (status = 'processed' AND accounting_status IN ('pending', 'posted')) OR
    (status <> 'processed' AND accounting_status = 'none')
  ),
  version integer NOT NULL CHECK (version >= 0),
  created_at timestamptz NOT NULL,
  CONSTRAINT test_checkout_refunds_merchant_id_id_key UNIQUE (merchant_id, id),
  CONSTRAINT test_checkout_refunds_request_key UNIQUE (merchant_id, actor_identity_id, request_digest),
  CONSTRAINT test_checkout_refunds_intent_fkey FOREIGN KEY (merchant_id, intent_id)
    REFERENCES payments.test_checkout_intents (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT test_checkout_refunds_provider_evidence CHECK (
    (status IN ('requested', 'dispatching', 'submitted')) = (provider_refund_id IS NULL)
    AND (provider_refund_id IS NULL) = (provider_updated_at IS NULL)
  )
);

CREATE INDEX test_checkout_refunds_intent_idx ON payments.test_checkout_refunds (merchant_id, intent_id);
-- A provider ID cannot be an FK target. Binding it preserves the NO KEY UPDATE row-lock discipline.
CREATE UNIQUE INDEX test_checkout_refunds_provider_id_key
  ON payments.test_checkout_refunds (provider_refund_id) WHERE provider_refund_id IS NOT NULL;

CREATE TABLE payments.test_checkout_refund_events (
  id uuid PRIMARY KEY DEFAULT util.uuid_v7(),
  merchant_id uuid NOT NULL,
  refund_id uuid NOT NULL,
  status text NOT NULL,
  version integer NOT NULL CHECK (version >= 0),
  provider_updated_at timestamptz CHECK (
    provider_updated_at > '-infinity'::timestamptz AND provider_updated_at < 'infinity'::timestamptz
  ),
  actor_identity_id uuid NOT NULL REFERENCES identity.identities(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  created_at timestamptz NOT NULL,
  CONSTRAINT test_checkout_refund_events_merchant_id_id_key UNIQUE (merchant_id, id),
  CONSTRAINT test_checkout_refund_events_refund_fkey FOREIGN KEY (merchant_id, refund_id)
    REFERENCES payments.test_checkout_refunds (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX test_checkout_refund_events_refund_idx ON payments.test_checkout_refund_events (merchant_id, refund_id);

ALTER TABLE payments.test_checkout_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments.test_checkout_refund_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY test_checkout_refunds_app_own_tenant ON payments.test_checkout_refunds TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
CREATE POLICY test_checkout_refund_events_app_own_tenant ON payments.test_checkout_refund_events TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
REVOKE ALL ON TABLE payments.test_checkout_refunds, payments.test_checkout_refund_events
  FROM PUBLIC, alphakolect_app, alphakolect_worker, alphakolect_readonly;

CREATE FUNCTION payments.reserve_test_checkout_refund(
  p_session_id uuid, p_intent_id uuid, p_digest text, p_amount bigint, p_currency text, p_reason text
)
RETURNS TABLE (outcome text, refund payments.test_checkout_refunds)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_merchant uuid;
  v_actor uuid;
  v_identity uuid;
  v_role uuid;
  v_intent payments.test_checkout_intents%ROWTYPE;
  v_refund payments.test_checkout_refunds%ROWTYPE;
BEGIN
  SELECT s.merchant_id, s.membership_id, s.identity_id, s.role_id
    INTO v_merchant, v_actor, v_identity, v_role
    FROM identity.validate_session(p_session_id) s WHERE s.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::payments.test_checkout_refunds;
    RETURN;
  END IF;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_role], NULL);
  -- Keep the capture locked while evaluating the total and reserving the next refund.
  SELECT * INTO v_intent FROM payments.test_checkout_intents i
   WHERE i.id = p_intent_id AND i.merchant_id = v_merchant AND i.actor_identity_id = v_identity
   FOR NO KEY UPDATE;
  IF tenancy.assert_authority(p_session_id, 'merchant.checkout.test') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::payments.test_checkout_refunds;
    RETURN;
  END IF;
  IF v_intent.id IS NULL THEN
    RETURN QUERY SELECT 'not_found', NULL::payments.test_checkout_refunds;
    RETURN;
  END IF;
  IF p_digest IS NULL OR p_digest !~ '^[0-9a-f]{64}$' OR p_amount IS NULL
    OR p_amount NOT BETWEEN 1 AND 10000000000000 OR p_currency IS DISTINCT FROM 'NGN'
    OR p_reason IS NULL OR char_length(p_reason) > 500 OR char_length(btrim(p_reason)) = 0 THEN
    RETURN QUERY SELECT 'invalid_request', NULL::payments.test_checkout_refunds;
    RETURN;
  END IF;
  SELECT * INTO v_refund FROM payments.test_checkout_refunds r
   WHERE r.merchant_id = v_merchant AND r.actor_identity_id = v_identity AND r.request_digest = p_digest;
  IF v_refund.id IS NOT NULL THEN
    IF (v_refund.intent_id, v_refund.amount_minor, v_refund.currency, v_refund.reason)
      IS DISTINCT FROM (p_intent_id, p_amount, p_currency, p_reason) THEN
      RETURN QUERY SELECT 'key_reused', NULL::payments.test_checkout_refunds;
    ELSE
      RETURN QUERY SELECT 'existing', v_refund;
    END IF;
    RETURN;
  END IF;
  IF v_intent.status <> 'successful' THEN
    RETURN QUERY SELECT 'ineligible', NULL::payments.test_checkout_refunds;
    RETURN;
  END IF;
  -- A failed Paystack refund can be retried by the provider. Keep it reserved.
  IF p_amount + (
    SELECT COALESCE(sum(r.amount_minor), 0) FROM payments.test_checkout_refunds r
    WHERE r.merchant_id = v_merchant AND r.intent_id = p_intent_id
  ) > v_intent.amount_minor THEN
    RETURN QUERY SELECT 'amount_exceeded', NULL::payments.test_checkout_refunds;
    RETURN;
  END IF;

  -- Change a non-key field on the locked parent so an older REPEATABLE READ snapshot
  -- cannot reserve against a total that omits a concurrent committed reservation.
  UPDATE payments.test_checkout_intents i
     SET refund_reservation_version = i.refund_reservation_version + 1
   WHERE i.id = v_intent.id AND i.merchant_id = v_merchant;
  INSERT INTO payments.test_checkout_refunds
    (merchant_id, intent_id, actor_identity_id, request_digest, amount_minor, currency, reason,
     status, accounting_status, version, created_at)
  VALUES (v_merchant, p_intent_id, v_identity, p_digest, p_amount, p_currency, p_reason,
          'requested', 'none', 0, CURRENT_TIMESTAMP)
  RETURNING * INTO v_refund;
  INSERT INTO payments.test_checkout_refund_events (merchant_id, refund_id, status, version, actor_identity_id, created_at)
  VALUES (v_merchant, v_refund.id, 'requested', 0, v_identity, CURRENT_TIMESTAMP);
  RETURN QUERY SELECT 'reserved', v_refund;
END
$fn$;

CREATE FUNCTION payments.record_test_checkout_refund(
  p_session_id uuid, p_refund_id uuid, p_version integer, p_status text, p_provider_id bigint,
  p_provider_updated_at timestamptz
)
RETURNS TABLE (outcome text, refund payments.test_checkout_refunds)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_merchant uuid;
  v_actor uuid;
  v_identity uuid;
  v_role uuid;
  v_refund payments.test_checkout_refunds%ROWTYPE;
BEGIN
  SELECT s.merchant_id, s.membership_id, s.identity_id, s.role_id
    INTO v_merchant, v_actor, v_identity, v_role
    FROM identity.validate_session(p_session_id) s WHERE s.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::payments.test_checkout_refunds;
    RETURN;
  END IF;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_role], NULL);
  SELECT * INTO v_refund FROM payments.test_checkout_refunds r
   WHERE r.id = p_refund_id AND r.merchant_id = v_merchant AND r.actor_identity_id = v_identity
   FOR NO KEY UPDATE;
  IF tenancy.assert_authority(p_session_id, 'merchant.checkout.test') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::payments.test_checkout_refunds;
    RETURN;
  END IF;
  IF v_refund.id IS NULL THEN
    RETURN QUERY SELECT 'not_found', NULL::payments.test_checkout_refunds;
    RETURN;
  END IF;
  -- Local commands carry no provider ID. A lookup can bind one before the command acquires the lock.
  IF p_status IN ('dispatching', 'submitted') AND p_provider_id IS NULL AND p_provider_updated_at IS NULL
    AND v_refund.version IS DISTINCT FROM p_version THEN
    RETURN QUERY SELECT 'unchanged', v_refund;
    RETURN;
  END IF;
  IF v_refund.provider_refund_id IS NOT NULL AND v_refund.provider_refund_id IS DISTINCT FROM p_provider_id THEN
    RETURN QUERY SELECT 'provider_mismatch', NULL::payments.test_checkout_refunds;
    RETURN;
  END IF;
  IF p_status IS NULL
    OR p_status NOT IN ('dispatching', 'submitted', 'pending', 'processing', 'needs-attention', 'failed', 'processed')
    OR (p_provider_id IS NULL) <> (p_provider_updated_at IS NULL)
    OR (p_status IN ('dispatching', 'submitted')) IS DISTINCT FROM (p_provider_updated_at IS NULL)
    OR (p_provider_updated_at IS NOT NULL AND NOT isfinite(p_provider_updated_at)) THEN
    RETURN QUERY SELECT 'evidence_conflict', NULL::payments.test_checkout_refunds;
    RETURN;
  END IF;
  -- Order provider observations by their source time, even if another local write advanced the version.
  IF p_provider_updated_at < v_refund.provider_updated_at THEN
    RETURN QUERY SELECT 'unchanged', v_refund;
    RETURN;
  END IF;
  IF p_provider_updated_at = v_refund.provider_updated_at THEN
    IF p_status IS DISTINCT FROM v_refund.status THEN
      RETURN QUERY SELECT 'evidence_conflict', NULL::payments.test_checkout_refunds;
    ELSE
      RETURN QUERY SELECT 'unchanged', v_refund;
    END IF;
    RETURN;
  END IF;
  IF (p_provider_updated_at IS NULL AND v_refund.version IS DISTINCT FROM p_version)
    OR v_refund.status = 'processed'
    OR NOT COALESCE((v_refund.status = p_status AND p_provider_updated_at IS NOT NULL)
      OR CASE v_refund.status
      WHEN 'requested' THEN p_status = 'dispatching' AND p_provider_id IS NULL
      WHEN 'dispatching' THEN (p_status = 'submitted' AND p_provider_id IS NULL)
        OR (p_status IN ('pending', 'processing', 'needs-attention', 'failed', 'processed')
          AND p_provider_id > 0)
      WHEN 'submitted' THEN p_status IN ('pending', 'processing', 'needs-attention', 'failed', 'processed')
        AND p_provider_id > 0
      WHEN 'pending' THEN p_status IN ('processing', 'needs-attention', 'failed', 'processed')
      WHEN 'processing' THEN p_status IN ('needs-attention', 'failed', 'processed')
      WHEN 'needs-attention' THEN p_status IN ('processing', 'failed', 'processed')
      WHEN 'failed' THEN p_status IN ('pending', 'processing', 'needs-attention', 'processed')
      ELSE false END, false) THEN
    RETURN QUERY SELECT 'unchanged', v_refund;
    RETURN;
  END IF;
  UPDATE payments.test_checkout_refunds r
     SET status = p_status, provider_refund_id = p_provider_id, provider_updated_at = p_provider_updated_at,
         accounting_status = CASE WHEN p_status = 'processed' THEN 'pending' ELSE 'none' END,
         version = r.version + 1
   WHERE r.id = v_refund.id AND r.merchant_id = v_merchant RETURNING * INTO v_refund;
  INSERT INTO payments.test_checkout_refund_events
    (merchant_id, refund_id, status, version, provider_updated_at, actor_identity_id, created_at)
  VALUES (v_merchant, v_refund.id, p_status, v_refund.version, p_provider_updated_at, v_identity, CURRENT_TIMESTAMP);
  RETURN QUERY SELECT 'recorded', v_refund;
END
$fn$;

REVOKE ALL ON FUNCTION payments.reserve_test_checkout_refund(uuid, uuid, text, bigint, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION payments.record_test_checkout_refund(uuid, uuid, integer, text, bigint, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION payments.reserve_test_checkout_refund(uuid, uuid, text, bigint, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION payments.record_test_checkout_refund(uuid, uuid, integer, text, bigint, timestamptz) TO alphakolect_app;

COMMIT;
