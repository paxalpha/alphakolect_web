BEGIN;

CREATE TABLE payments.test_refund_finality (
  id uuid PRIMARY KEY DEFAULT util.uuid_v7(),
  refund_id uuid NOT NULL REFERENCES payments.test_checkout_refunds(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  provider_refund_id bigint NOT NULL CHECK (provider_refund_id > 0),
  provider_updated_at timestamptz NOT NULL CHECK (provider_updated_at > '-infinity'::timestamptz AND provider_updated_at < 'infinity'::timestamptz),
  case_reference text NOT NULL CHECK (case_reference ~ '^[a-zA-Z0-9_-]{6,80}$'),
  evidence_digest text NOT NULL CHECK (evidence_digest ~ '^[a-f0-9]{64}$'),
  proposed_by uuid NOT NULL REFERENCES identity.identities(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  proposed_at timestamptz NOT NULL,
  proposal_key text NOT NULL CHECK (proposal_key ~ '^[a-f0-9]{64}$'),
  proposal_reason text NOT NULL CHECK (char_length(btrim(proposal_reason)) BETWEEN 1 AND 500),
  verified_by uuid REFERENCES identity.identities(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  verification_id uuid,
  verified_at timestamptz,
  verification_key text CHECK (verification_key ~ '^[a-f0-9]{64}$'),
  verification_reason text CHECK (char_length(btrim(verification_reason)) BETWEEN 1 AND 500),
  CONSTRAINT test_refund_finality_proposal_key UNIQUE (refund_id, proposed_by, proposal_key),
  CONSTRAINT test_refund_finality_verification CHECK (
    (verified_by IS NULL AND verified_at IS NULL AND verification_id IS NULL
      AND verification_key IS NULL AND verification_reason IS NULL)
    OR (verified_by IS NOT NULL AND verified_by <> proposed_by AND verified_at IS NOT NULL
        AND verification_id IS NOT NULL
        AND verification_key IS NOT NULL AND verification_reason IS NOT NULL)
  )
);
CREATE UNIQUE INDEX test_refund_finality_release_key
  ON payments.test_refund_finality (refund_id) WHERE verified_at IS NOT NULL;

CREATE TABLE payments.test_refund_finality_conflicts (
  id uuid PRIMARY KEY DEFAULT util.uuid_v7(),
  refund_id uuid NOT NULL UNIQUE REFERENCES payments.test_checkout_refunds(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  provider_refund_id bigint NOT NULL CHECK (provider_refund_id > 0),
  provider_updated_at timestamptz NOT NULL CHECK (provider_updated_at > '-infinity'::timestamptz AND provider_updated_at < 'infinity'::timestamptz),
  status text NOT NULL CHECK (status IN ('pending', 'processing', 'needs-attention', 'processed')),
  detected_at timestamptz NOT NULL
);

REVOKE ALL ON TABLE payments.test_refund_finality, payments.test_refund_finality_conflicts
  FROM PUBLIC, alphakolect_app, alphakolect_worker, alphakolect_readonly;

CREATE FUNCTION payments.record_test_refund_finality(
  p_session_id uuid, p_refund_id uuid, p_confirmation_id uuid, p_provider_id bigint,
  p_case text, p_evidence text, p_key text, p_reason text
)
RETURNS TABLE (outcome text, confirmation_id uuid, released boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_actor uuid;
  v_identity uuid;
  v_capture uuid;
  v_refund payments.test_checkout_refunds%ROWTYPE;
  v_confirmation payments.test_refund_finality%ROWTYPE;
BEGIN
  SELECT s.membership_id, s.identity_id INTO v_actor, v_identity
    FROM identity.validate_session(p_session_id) s WHERE s.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, false;
    RETURN;
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  SELECT r.intent_id INTO v_capture FROM payments.test_checkout_refunds r WHERE r.id = p_refund_id;
  PERFORM 1 FROM payments.test_checkout_intents i WHERE i.id = v_capture FOR NO KEY UPDATE;
  SELECT * INTO v_refund FROM payments.test_checkout_refunds r WHERE r.id = p_refund_id FOR NO KEY UPDATE;
  IF tenancy.assert_authority(p_session_id, 'platform.payments.resolve') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, false;
    RETURN;
  END IF;
  IF v_refund.id IS NULL THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid, false;
    RETURN;
  END IF;
  IF coalesce(p_evidence, '') !~ '^[a-f0-9]{64}$' OR coalesce(p_key, '') !~ '^[a-f0-9]{64}$'
    OR char_length(coalesce(btrim(p_reason), '')) NOT BETWEEN 1 AND 500
    OR (p_confirmation_id IS NULL AND (coalesce(p_case, '') !~ '^[a-zA-Z0-9_-]{6,80}$'
      OR coalesce(p_provider_id, 0) <= 0)) THEN
    RETURN QUERY SELECT 'invalid', NULL::uuid, false;
    RETURN;
  END IF;

  IF p_confirmation_id IS NULL THEN
    SELECT * INTO v_confirmation FROM payments.test_refund_finality f
     WHERE f.refund_id = p_refund_id AND f.proposed_by = v_identity AND f.proposal_key = p_key;
    IF FOUND THEN
      IF (v_confirmation.provider_refund_id, v_confirmation.case_reference, v_confirmation.evidence_digest,
          v_confirmation.proposal_reason) IS DISTINCT FROM (p_provider_id, p_case, p_evidence, btrim(p_reason)) THEN
        RETURN QUERY SELECT 'key_reused', NULL::uuid, false;
      ELSE
        RETURN QUERY SELECT 'ok', v_confirmation.id, v_confirmation.verified_at IS NOT NULL;
      END IF;
      RETURN;
    END IF;
  ELSE
    SELECT * INTO v_confirmation FROM payments.test_refund_finality f
     WHERE f.refund_id = p_refund_id AND f.id = p_confirmation_id;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'not_found', NULL::uuid, false;
      RETURN;
    END IF;
    IF v_confirmation.proposed_by = v_identity THEN
      RETURN QUERY SELECT 'forbidden', NULL::uuid, false;
      RETURN;
    END IF;
    IF v_confirmation.verified_at IS NOT NULL THEN
      IF (v_confirmation.verified_by, v_confirmation.verification_key, v_confirmation.evidence_digest,
          v_confirmation.verification_reason) IS DISTINCT FROM (v_identity, p_key, p_evidence, btrim(p_reason)) THEN
        RETURN QUERY SELECT 'key_reused', NULL::uuid, false;
      ELSE
        RETURN QUERY SELECT 'ok', v_confirmation.id, true;
      END IF;
      RETURN;
    END IF;
  END IF;

  IF v_refund.status <> 'failed' OR v_refund.accounting_status <> 'none'
    OR v_refund.provider_refund_id IS DISTINCT FROM coalesce(v_confirmation.provider_refund_id, p_provider_id)
    OR EXISTS (SELECT 1 FROM payments.test_refund_finality f WHERE f.refund_id = p_refund_id
                 AND f.verified_at IS NOT NULL)
    OR EXISTS (
      SELECT 1 FROM payments.test_refund_finality_conflicts f
      JOIN payments.test_checkout_refunds r ON r.id = f.refund_id WHERE r.intent_id = v_capture
    ) THEN
    RETURN QUERY SELECT 'conflict', NULL::uuid, false;
    RETURN;
  END IF;
  IF p_confirmation_id IS NOT NULL THEN
    IF v_confirmation.provider_updated_at IS DISTINCT FROM v_refund.provider_updated_at
      OR v_confirmation.evidence_digest IS DISTINCT FROM p_evidence THEN
      RETURN QUERY SELECT 'conflict', NULL::uuid, false;
      RETURN;
    END IF;
    -- The reservation counter invalidates older capacity snapshots. Write it before the contested release index.
    UPDATE payments.test_checkout_intents i SET refund_reservation_version = i.refund_reservation_version + 1
     WHERE i.id = v_capture;
    UPDATE payments.test_refund_finality f SET verified_by = v_identity, verified_at = CURRENT_TIMESTAMP,
      verification_id = util.uuid_v7(), verification_key = p_key, verification_reason = btrim(p_reason)
     WHERE f.id = v_confirmation.id;
    RETURN QUERY SELECT 'ok', v_confirmation.id, true;
    RETURN;
  END IF;

  INSERT INTO payments.test_refund_finality
    (refund_id, provider_refund_id, provider_updated_at, case_reference, evidence_digest,
     proposed_by, proposed_at, proposal_key, proposal_reason)
  VALUES (p_refund_id, v_refund.provider_refund_id, v_refund.provider_updated_at, p_case, p_evidence,
          v_identity, CURRENT_TIMESTAMP, p_key, btrim(p_reason))
  RETURNING * INTO v_confirmation;
  RETURN QUERY SELECT 'ok', v_confirmation.id, false;
  RETURN;
END
$fn$;

REVOKE ALL ON FUNCTION payments.record_test_refund_finality(uuid, uuid, uuid, bigint, text, text, text, text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION payments.record_test_refund_finality(uuid, uuid, uuid, bigint, text, text, text, text)
  TO alphakolect_app;

CREATE OR REPLACE FUNCTION payments.reserve_test_checkout_refund(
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
  -- Contradictory provider evidence freezes any new refund on the capture.
  IF EXISTS (
    SELECT 1 FROM payments.test_refund_finality_conflicts f
    JOIN payments.test_checkout_refunds r ON r.id = f.refund_id
    WHERE r.intent_id = p_intent_id AND r.merchant_id = v_merchant
  ) THEN
    RETURN QUERY SELECT 'ineligible', NULL::payments.test_checkout_refunds;
    RETURN;
  END IF;
  -- Only independently verified finality can release a failed reservation.
  IF p_amount + (
    SELECT COALESCE(sum(r.amount_minor), 0) FROM payments.test_checkout_refunds r
    WHERE r.merchant_id = v_merchant AND r.intent_id = p_intent_id
      AND NOT EXISTS (SELECT 1 FROM payments.test_refund_finality f
                       WHERE f.refund_id = r.id AND f.verified_at IS NOT NULL)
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

CREATE OR REPLACE FUNCTION payments.apply_test_checkout_refund_evidence(
  v_refund payments.test_checkout_refunds, p_actor_identity_id uuid, p_version integer,
  p_status text, p_provider_id bigint, p_provider_updated_at timestamptz
)
RETURNS TABLE (outcome text, refund payments.test_checkout_refunds)
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_release_conflict boolean;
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
  v_release_conflict := p_provider_updated_at IS NOT NULL AND p_status <> 'failed'
    AND EXISTS (SELECT 1 FROM payments.test_refund_finality f
                WHERE f.refund_id = v_refund.id AND f.verified_at IS NOT NULL);
  IF NOT v_release_conflict THEN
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
    RETURN;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM payments.test_refund_finality_conflicts f WHERE f.refund_id = v_refund.id) THEN
    UPDATE payments.test_checkout_intents i SET refund_reservation_version = i.refund_reservation_version + 1
     WHERE i.id = v_refund.intent_id;
    INSERT INTO payments.test_refund_finality_conflicts
      (refund_id, provider_refund_id, provider_updated_at, status, detected_at)
    VALUES (v_refund.id, p_provider_id, p_provider_updated_at, p_status, CURRENT_TIMESTAMP);
  END IF;
  RETURN QUERY SELECT 'release_conflict', v_refund;
  RETURN;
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
  -- Provider evidence and finality both serialize with capture reservations.
  PERFORM 1 FROM payments.test_checkout_intents i
   WHERE i.id = (SELECT r.intent_id FROM payments.test_checkout_refunds r
                  WHERE r.id = p_refund_id AND r.merchant_id = v_merchant AND r.actor_identity_id = v_identity) FOR NO KEY UPDATE;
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
  IF p_status = 'dispatching' AND EXISTS (
    SELECT 1 FROM payments.test_refund_finality_conflicts f
    JOIN payments.test_checkout_refunds r ON r.id = f.refund_id
    WHERE r.intent_id = v_refund.intent_id AND r.merchant_id = v_merchant
  ) THEN
    RETURN QUERY SELECT 'ineligible', NULL::payments.test_checkout_refunds;
    RETURN;
  END IF;
  RETURN QUERY SELECT * FROM payments.apply_test_checkout_refund_evidence(
    v_refund, v_identity, p_version, p_status, p_provider_id, p_provider_updated_at
  );
END
$fn$;

CREATE OR REPLACE FUNCTION payments.finish_test_refund_lookup(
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
  -- Provider evidence and finality both serialize with capture reservations.
  PERFORM 1 FROM payments.test_checkout_intents i
   WHERE i.id = (SELECT r.intent_id FROM payments.test_checkout_refunds r
                  WHERE r.id = p_refund_id AND r.lookup_lease_token = p_lease_token) FOR NO KEY UPDATE;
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
         lookup_due_at = CASE WHEN r.status = 'processed' OR v_result = 'release_conflict' OR r.lookup_attempts >= 12 THEN NULL
           ELSE CURRENT_TIMESTAMP + make_interval(secs => least(3600, 30 * (1 << (r.lookup_attempts - 1)))) END
   WHERE r.id = v_refund.id;
  RETURN v_result;
END
$fn$;

CREATE OR REPLACE FUNCTION payments.platform_read_test_refunds(
  p_session_id uuid, p_refund uuid, p_before uuid, p_limit integer, p_request_id text
)
RETURNS TABLE (outcome text, payload jsonb)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET timezone = 'UTC'
AS $fn$
DECLARE
  v_membership uuid;
  v_identity uuid;
  v_items jsonb;
  v_events jsonb;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'page size out of range' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT s.membership_id, s.identity_id INTO v_membership, v_identity
    FROM identity.validate_session(p_session_id) s WHERE s.audience = 'platform';
  IF v_membership IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::jsonb;
    RETURN;
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_membership], NULL);
  IF tenancy.assert_authority(p_session_id, 'platform.payments.read') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::jsonb;
    RETURN;
  END IF;

  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     request_id, summary)
  VALUES (NULL, v_identity, 'platform', v_membership, 'platform.test_refunds_read',
          CASE WHEN p_refund IS NOT NULL THEN 'test_checkout_refund' END, p_refund, 'success',
          p_request_id, jsonb_build_object('limit', p_limit, 'continued', p_before IS NOT NULL));

  WITH page AS (
    SELECT r.* FROM payments.test_checkout_refunds r
     WHERE (p_refund IS NULL AND (p_before IS NULL OR r.id < p_before)) OR r.id = p_refund
     ORDER BY r.id DESC LIMIT p_limit + 1
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
     'id', r.id, 'merchantId', r.merchant_id, 'checkoutId', c.id,
     'reference', 'ak-refund-' || r.id::text, 'reason', r.reason,
     'amount', jsonb_build_object('amountMinor', r.amount_minor::text, 'currency', r.currency),
     'captureAmount', jsonb_build_object('amountMinor', c.amount_minor::text, 'currency', r.currency),
     'captureStatus', c.status, 'status', r.status, 'accountingStatus', r.accounting_status,
     'reservationStatus', CASE WHEN EXISTS (SELECT 1 FROM payments.test_refund_finality_conflicts f WHERE f.refund_id = r.id)
       THEN 'release-conflict' WHEN EXISTS (SELECT 1 FROM payments.test_refund_finality f
                                             WHERE f.refund_id = r.id AND f.verified_at IS NOT NULL)
       THEN 'released' ELSE 'held' END,
     'createdAt', r.created_at, 'actorIdentityId', r.actor_identity_id,
     'providerRefundId', r.provider_refund_id::text, 'providerUpdatedAt', r.provider_updated_at,
     'lookupAttempts', r.lookup_attempts, 'lastLookupResult', r.lookup_result, 'nextLookupAt', r.lookup_due_at,
     'reconciliation', CASE WHEN r.status = 'processed' THEN 'complete'
       WHEN r.lookup_attempts >= 12 AND coalesce(r.lookup_lease_until <= CURRENT_TIMESTAMP, true)
       THEN 'needs-review' ELSE 'pending' END
  ) ORDER BY r.id DESC), '[]'::jsonb) INTO v_items
    FROM page r JOIN payments.test_checkout_intents c ON c.id = r.intent_id AND c.merchant_id = r.merchant_id;

  IF p_refund IS NULL THEN
    RETURN QUERY SELECT 'ok', jsonb_build_object(
      'items', CASE WHEN jsonb_array_length(v_items) > p_limit THEN v_items - p_limit ELSE v_items END,
      'nextBefore', CASE WHEN jsonb_array_length(v_items) > p_limit THEN v_items -> (p_limit - 1) -> 'id' END
    );
    RETURN;
  END IF;
  IF v_items = '[]'::jsonb THEN
    RETURN QUERY SELECT 'not_found', NULL::jsonb;
    RETURN;
  END IF;

  WITH events AS (
    SELECT e.id, jsonb_build_object('kind', 'state', 'id', e.id, 'at', e.created_at,
      'status', e.status, 'version', e.version, 'providerUpdatedAt', e.provider_updated_at,
      'actorIdentityId', e.actor_identity_id) AS event
      FROM payments.test_checkout_refund_events e
     WHERE e.refund_id = p_refund AND e.merchant_id = (v_items -> 0 ->> 'merchantId')::uuid
    UNION ALL
    SELECT n.id, jsonb_build_object('kind', 'notification', 'id', n.id, 'at', n.received_at,
      'eventType', n.event_type, 'digest', n.event_digest, 'scheduledLookup', n.scheduled)
      FROM payments.test_refund_notifications n
     WHERE n.checkout_reference = v_items -> 0 ->> 'checkoutId'
       AND n.refund_reference = v_items -> 0 ->> 'reference'
    UNION ALL
    SELECT q.id, jsonb_build_object('kind', 'requeue', 'id', q.id, 'at', q.created_at,
      'actorIdentityId', q.actor_identity_id, 'note', q.note)
      FROM payments.test_refund_requeues q WHERE q.refund_id = p_refund
    UNION ALL
    SELECT f.id, jsonb_build_object('kind', 'release-proposal', 'id', f.id, 'at', f.proposed_at,
      'caseReference', f.case_reference, 'evidenceDigest', f.evidence_digest,
      'providerRefundId', f.provider_refund_id::text, 'providerUpdatedAt', f.provider_updated_at,
      'actorIdentityId', f.proposed_by, 'reason', f.proposal_reason)
      FROM payments.test_refund_finality f WHERE f.refund_id = p_refund
    UNION ALL
    SELECT f.verification_id, jsonb_build_object('kind', 'release-approved', 'id', f.verification_id, 'at', f.verified_at,
      'confirmationId', f.id, 'actorIdentityId', f.verified_by, 'reason', f.verification_reason)
      FROM payments.test_refund_finality f WHERE f.refund_id = p_refund AND f.verified_at IS NOT NULL
    UNION ALL
    SELECT f.id, jsonb_build_object('kind', 'release-conflict', 'id', f.id, 'at', f.detected_at,
      'status', f.status, 'providerRefundId', f.provider_refund_id::text, 'providerUpdatedAt', f.provider_updated_at)
      FROM payments.test_refund_finality_conflicts f WHERE f.refund_id = p_refund
  ), page AS (
    SELECT id, event FROM events WHERE p_before IS NULL OR id < p_before
     ORDER BY id DESC LIMIT p_limit + 1
  )
  SELECT coalesce(jsonb_agg(event ORDER BY id DESC), '[]'::jsonb) INTO v_events FROM page;
  RETURN QUERY SELECT 'ok', jsonb_build_object(
    'refund', v_items -> 0,
    'events', CASE WHEN jsonb_array_length(v_events) > p_limit THEN v_events - p_limit ELSE v_events END,
    'nextBefore', CASE WHEN jsonb_array_length(v_events) > p_limit THEN v_events -> (p_limit - 1) -> 'id' END
  );
END
$fn$;

COMMIT;
