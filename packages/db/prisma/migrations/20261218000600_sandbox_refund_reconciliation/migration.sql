BEGIN;

ALTER TABLE payments.test_checkout_refunds
  ADD COLUMN lookup_attempts integer NOT NULL DEFAULT 0 CHECK (lookup_attempts BETWEEN 0 AND 12),
  ADD COLUMN lookup_due_at timestamptz,
  ADD COLUMN lookup_lease_until timestamptz,
  ADD COLUMN lookup_lease_token uuid,
  ADD COLUMN lookup_result text,
  ADD CONSTRAINT test_checkout_refunds_lookup_lease_pair CHECK (
    (lookup_lease_token IS NULL) = (lookup_lease_until IS NULL)
  );
ALTER TABLE payments.test_checkout_refund_events ALTER COLUMN actor_identity_id DROP NOT NULL;
CREATE INDEX test_checkout_refunds_lookup_idx ON payments.test_checkout_refunds (lookup_due_at, id)
  WHERE status IN ('dispatching', 'submitted', 'pending', 'processing', 'needs-attention', 'failed');
CREATE INDEX test_checkout_refunds_intent_page_idx ON payments.test_checkout_refunds (merchant_id, intent_id, id);

-- A previously dispatched request can be reconciled, including after upgrading from the first refund migration.
UPDATE payments.test_checkout_refunds SET lookup_due_at = CURRENT_TIMESTAMP
 WHERE status IN ('dispatching', 'submitted', 'pending', 'processing', 'needs-attention', 'failed');

-- All status writers apply the same provider ordering rule after acquiring the refund row lock.
CREATE FUNCTION payments.apply_test_checkout_refund_evidence(
  v_refund payments.test_checkout_refunds, p_actor_identity_id uuid, p_version integer,
  p_status text, p_provider_id bigint, p_provider_updated_at timestamptz
)
RETURNS TABLE (outcome text, refund payments.test_checkout_refunds)
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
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
         version = r.version + 1,
         lookup_due_at = CASE WHEN p_status = 'processed' THEN NULL
           WHEN p_status = 'dispatching' THEN CURRENT_TIMESTAMP + interval '15 seconds'
           ELSE r.lookup_due_at END
   WHERE r.id = v_refund.id AND r.merchant_id = v_refund.merchant_id RETURNING * INTO v_refund;
  INSERT INTO payments.test_checkout_refund_events
    (merchant_id, refund_id, status, version, provider_updated_at, actor_identity_id, created_at)
  VALUES (v_refund.merchant_id, v_refund.id, p_status, v_refund.version, p_provider_updated_at, p_actor_identity_id, CURRENT_TIMESTAMP);
  RETURN QUERY SELECT 'recorded', v_refund;
END
$fn$;

CREATE OR REPLACE FUNCTION payments.record_test_checkout_refund(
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
  RETURN QUERY SELECT * FROM payments.apply_test_checkout_refund_evidence(
    v_refund, v_identity, p_version, p_status, p_provider_id, p_provider_updated_at
  );
END
$fn$;

CREATE FUNCTION payments.read_test_checkout_refunds(
  p_session_id uuid, p_refund_id uuid, p_checkout_id uuid, p_before uuid, p_limit integer
)
RETURNS SETOF payments.test_checkout_refunds
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT r.* FROM identity.session_authority(p_session_id) a
    JOIN payments.test_checkout_refunds r ON r.merchant_id = a.merchant_id AND r.actor_identity_id = a.identity_id
   WHERE a.audience = 'merchant' AND 'merchant.checkout.test' = ANY (a.permissions)
     AND (p_refund_id IS NULL OR r.id = p_refund_id)
     AND (p_checkout_id IS NULL OR r.intent_id = p_checkout_id)
     AND (p_before IS NULL OR r.id < p_before)
   ORDER BY r.id DESC LIMIT greatest(1, least(p_limit, 51));
$fn$;

CREATE FUNCTION payments.claim_test_refund_lookup()
RETURNS TABLE (id uuid, intent_id uuid, amount_minor bigint, lookup_lease_token uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  WITH due AS (
    SELECT r.id FROM payments.test_checkout_refunds r
     WHERE r.status IN ('dispatching', 'submitted', 'pending', 'processing', 'needs-attention', 'failed')
       AND r.lookup_due_at <= CURRENT_TIMESTAMP AND r.lookup_attempts < 12
       AND (r.lookup_lease_until IS NULL OR r.lookup_lease_until <= CURRENT_TIMESTAMP)
     ORDER BY r.lookup_due_at, r.id LIMIT 1 FOR NO KEY UPDATE SKIP LOCKED
  )
  UPDATE payments.test_checkout_refunds r
     SET lookup_lease_until = CURRENT_TIMESTAMP + interval '60 seconds',
         lookup_lease_token = util.uuid_v7(), lookup_attempts = r.lookup_attempts + 1
    FROM due WHERE r.id = due.id
  RETURNING r.id, r.intent_id, r.amount_minor, r.lookup_lease_token;
$fn$;

CREATE FUNCTION payments.finish_test_refund_lookup(
  p_refund_id uuid, p_lease_token uuid, p_result text, p_status text,
  p_provider_id bigint, p_provider_updated_at timestamptz
)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_refund payments.test_checkout_refunds%ROWTYPE;
  v_result text;
BEGIN
  IF p_result IS NULL OR p_result NOT IN ('observed', 'not_found', 'unavailable', 'invalid') THEN
    RETURN 'invalid';
  END IF;
  SELECT * INTO v_refund FROM payments.test_checkout_refunds r
   WHERE r.id = p_refund_id AND r.lookup_lease_token = p_lease_token
     AND r.lookup_lease_until > CURRENT_TIMESTAMP
   FOR NO KEY UPDATE;
  IF v_refund.id IS NULL OR v_refund.lookup_lease_until <= clock_timestamp() THEN RETURN 'stale'; END IF;

  v_result := p_result;
  IF p_result = 'observed' THEN
    IF p_provider_id IS NULL OR p_provider_updated_at IS NULL THEN RETURN 'invalid'; END IF;
    SELECT a.outcome INTO v_result FROM payments.apply_test_checkout_refund_evidence(
      v_refund, NULL, v_refund.version, p_status, p_provider_id, p_provider_updated_at
    ) a;
  END IF;
  UPDATE payments.test_checkout_refunds r
     SET lookup_lease_until = NULL, lookup_lease_token = NULL, lookup_result = v_result,
         lookup_due_at = CASE WHEN r.status = 'processed' OR r.lookup_attempts >= 12 THEN NULL
           ELSE CURRENT_TIMESTAMP + make_interval(secs => least(3600, 30 * (1 << (r.lookup_attempts - 1)))) END
   WHERE r.id = v_refund.id;
  RETURN v_result;
END
$fn$;

REVOKE ALL ON FUNCTION
  payments.apply_test_checkout_refund_evidence(payments.test_checkout_refunds, uuid, integer, text, bigint, timestamptz),
  payments.read_test_checkout_refunds(uuid, uuid, uuid, uuid, integer),
  payments.claim_test_refund_lookup(),
  payments.finish_test_refund_lookup(uuid, uuid, text, text, bigint, timestamptz)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION payments.read_test_checkout_refunds(uuid, uuid, uuid, uuid, integer) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION payments.claim_test_refund_lookup(),
  payments.finish_test_refund_lookup(uuid, uuid, text, text, bigint, timestamptz) TO alphakolect_worker;

-- Managed refund evidence cannot enter the legacy full-reversal journal path.
CREATE OR REPLACE FUNCTION payments.record_test_checkout(
  p_session_id uuid, p_intent_id uuid, p_version integer,
  p_status text, p_authorization_url text, p_fee_minor bigint
)
RETURNS TABLE (outcome text, intent payments.test_checkout_intents)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_merchant uuid;
  v_actor uuid;
  v_identity uuid;
  v_role uuid;
  v_intent payments.test_checkout_intents%ROWTYPE;
  v_prior_status text;
BEGIN
  SELECT s.merchant_id, s.membership_id, s.identity_id, s.role_id
    INTO v_merchant, v_actor, v_identity, v_role
    FROM identity.validate_session(p_session_id) s WHERE s.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::payments.test_checkout_intents;
    RETURN;
  END IF;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_role], NULL);
  SELECT * INTO v_intent FROM payments.test_checkout_intents i
   WHERE i.id = p_intent_id AND i.merchant_id = v_merchant AND i.actor_identity_id = v_identity
   FOR NO KEY UPDATE;
  IF tenancy.assert_authority(p_session_id, 'merchant.checkout.test') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::payments.test_checkout_intents;
    RETURN;
  END IF;
  IF v_intent.id IS NULL THEN
    RETURN QUERY SELECT 'not_found', NULL::payments.test_checkout_intents;
    RETURN;
  END IF;

  IF p_authorization_url IS NOT NULL AND v_intent.authorization_url IS NULL THEN
    UPDATE payments.test_checkout_intents i
       SET authorization_url = p_authorization_url,
           status = CASE WHEN i.status = 'unconfirmed' THEN 'pending' ELSE i.status END,
           version = i.version + 1
     WHERE i.id = v_intent.id
     RETURNING * INTO v_intent;
  ELSIF p_authorization_url IS NULL AND v_intent.version = p_version
    AND (p_status <> 'reversed' OR NOT EXISTS (
      SELECT 1 FROM payments.test_checkout_refunds r
       WHERE r.merchant_id = v_merchant AND r.intent_id = v_intent.id
    )) AND (
    v_intent.status IN ('unconfirmed', 'pending', 'abandoned') OR
    (v_intent.status = 'successful' AND p_status IN ('successful', 'reversed'))
  ) THEN
    v_prior_status := v_intent.status;
    UPDATE payments.test_checkout_intents i
       SET status = p_status, fee_minor = COALESCE(p_fee_minor, i.fee_minor), version = i.version + 1
     WHERE i.id = v_intent.id
     RETURNING * INTO v_intent;

    -- The intent lock serializes the transition. Run contested journal inserts last;
    -- an insert failure rolls back the associated status change as well.
    IF p_status = 'successful' AND v_prior_status <> 'successful' THEN
      INSERT INTO payments.test_checkout_journal
        (merchant_id, intent_id, kind, amount_minor, debit_account, credit_account, created_at)
      VALUES (v_merchant, v_intent.id, 'credit', v_intent.amount_minor,
              'sandbox_provider_clearing', 'sandbox_checkout_proceeds', CURRENT_TIMESTAMP);
    ELSIF p_status = 'reversed' AND v_prior_status = 'successful' THEN
      INSERT INTO payments.test_checkout_journal
        (merchant_id, intent_id, kind, amount_minor, debit_account, credit_account, reverses_entry_id, created_at)
      SELECT j.merchant_id, j.intent_id, 'reversal', j.amount_minor, j.credit_account, j.debit_account,
             j.id, CURRENT_TIMESTAMP
        FROM payments.test_checkout_journal j
       WHERE j.merchant_id = v_merchant AND j.intent_id = v_intent.id AND j.kind = 'credit';
      IF NOT FOUND THEN
        RAISE EXCEPTION 'A successful sandbox checkout must have an original journal entry';
      END IF;
    END IF;
  END IF;
  RETURN QUERY SELECT 'ok', v_intent;
END
$fn$;

COMMIT;
