-- Test checkout reserves a provider reference before the first outbound request. No live payment table is written.
INSERT INTO identity.permission_catalog (identifier, scope, grantable, description)
VALUES ('merchant.checkout.test', 'merchant', false, 'Start and check your Paystack test checkouts. Owner only.');

CREATE TABLE payments.test_checkout_intents (
  id uuid PRIMARY KEY DEFAULT util.uuid_v7(),
  merchant_id uuid NOT NULL REFERENCES tenancy.merchants(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  actor_identity_id uuid NOT NULL REFERENCES identity.identities(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  request_digest text NOT NULL CHECK (request_digest ~ '^[0-9a-f]{64}$'),
  amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 1 AND 10000000000000),
  status text NOT NULL DEFAULT 'unconfirmed'
    CHECK (status IN ('unconfirmed', 'pending', 'successful', 'abandoned', 'failed', 'reversed')),
  authorization_url text CHECK (authorization_url ~ '^https://checkout\.paystack\.com/[^[:space:]]+$'),
  fee_minor bigint CHECK (fee_minor BETWEEN 0 AND amount_minor),
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  created_at timestamptz NOT NULL,
  CONSTRAINT test_checkout_intents_request_key UNIQUE (merchant_id, actor_identity_id, request_digest)
);

ALTER TABLE payments.test_checkout_intents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE payments.test_checkout_intents FROM PUBLIC, alphakolect_app, alphakolect_worker, alphakolect_readonly;

CREATE FUNCTION payments.reserve_test_checkout(p_session_id uuid, p_key_hash text, p_amount_minor bigint)
RETURNS TABLE (outcome text, intent payments.test_checkout_intents)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_merchant uuid;
  v_actor uuid;
  v_identity uuid;
  v_role uuid;
  v_intent payments.test_checkout_intents%ROWTYPE;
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
  IF tenancy.assert_authority(p_session_id, 'merchant.checkout.test') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::payments.test_checkout_intents;
    RETURN;
  END IF;

  INSERT INTO payments.test_checkout_intents (merchant_id, actor_identity_id, request_digest, amount_minor, created_at)
  VALUES (v_merchant, v_identity, p_key_hash, p_amount_minor, CURRENT_TIMESTAMP)
  ON CONFLICT ON CONSTRAINT test_checkout_intents_request_key DO NOTHING
  RETURNING * INTO v_intent;
  IF v_intent.id IS NOT NULL THEN
    RETURN QUERY SELECT 'reserved', v_intent;
    RETURN;
  END IF;

  SELECT * INTO v_intent FROM payments.test_checkout_intents i
   WHERE i.merchant_id = v_merchant AND i.actor_identity_id = v_identity AND i.request_digest = p_key_hash;
  IF v_intent.amount_minor IS DISTINCT FROM p_amount_minor THEN
    RETURN QUERY SELECT 'key_reused', NULL::payments.test_checkout_intents;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'existing', v_intent;
END
$fn$;

CREATE FUNCTION payments.record_test_checkout(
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

  -- A concurrent lookup can win the version race. Retain the link from the one initialize call,
  -- but allow only current verification evidence to advance the status.
  IF p_authorization_url IS NOT NULL AND v_intent.authorization_url IS NULL THEN
    UPDATE payments.test_checkout_intents i
       SET authorization_url = p_authorization_url,
           status = CASE WHEN i.status = 'unconfirmed' THEN 'pending' ELSE i.status END,
           version = i.version + 1
     WHERE i.id = v_intent.id
     RETURNING * INTO v_intent;
  ELSIF p_authorization_url IS NULL AND v_intent.version = p_version AND (
    v_intent.status IN ('unconfirmed', 'pending') OR
    (v_intent.status = 'successful' AND p_status IN ('successful', 'reversed'))
  ) THEN
    UPDATE payments.test_checkout_intents i
       SET status = p_status, fee_minor = COALESCE(p_fee_minor, i.fee_minor), version = i.version + 1
     WHERE i.id = v_intent.id
     RETURNING * INTO v_intent;
  END IF;
  RETURN QUERY SELECT 'ok', v_intent;
END
$fn$;

REVOKE ALL ON FUNCTION payments.reserve_test_checkout(uuid, text, bigint),
  payments.record_test_checkout(uuid, uuid, integer, text, text, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION payments.reserve_test_checkout(uuid, text, bigint),
  payments.record_test_checkout(uuid, uuid, integer, text, text, bigint) TO alphakolect_app;
