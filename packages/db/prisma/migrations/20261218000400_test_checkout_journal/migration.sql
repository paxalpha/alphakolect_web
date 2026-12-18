-- Sandbox-only double-entry journal. A row is one equal-amount debit/credit pair.
-- These accounts never participate in merchant balances, payouts, settlement or reporting.
BEGIN;

CREATE TABLE payments.test_checkout_journal (
  id uuid PRIMARY KEY DEFAULT util.uuid_v7(),
  merchant_id uuid NOT NULL,
  intent_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('credit', 'reversal')),
  amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 1 AND 10000000000000),
  debit_account text NOT NULL,
  credit_account text NOT NULL,
  reverses_entry_id uuid,
  created_at timestamptz NOT NULL,
  CONSTRAINT test_checkout_journal_merchant_id_id_key UNIQUE (merchant_id, id),
  CONSTRAINT test_checkout_journal_intent_kind_key UNIQUE (merchant_id, intent_id, kind),
  CONSTRAINT test_checkout_journal_original_key UNIQUE (merchant_id, intent_id, amount_minor, id),
  CONSTRAINT test_checkout_journal_intent_fkey FOREIGN KEY (merchant_id, intent_id)
    REFERENCES payments.test_checkout_intents (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT test_checkout_journal_original_fkey
    FOREIGN KEY (merchant_id, intent_id, amount_minor, reverses_entry_id)
    REFERENCES payments.test_checkout_journal (merchant_id, intent_id, amount_minor, id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT test_checkout_journal_pair CHECK (
    (kind = 'credit' AND reverses_entry_id IS NULL
      AND debit_account = 'sandbox_provider_clearing' AND credit_account = 'sandbox_checkout_proceeds')
    OR
    (kind = 'reversal' AND reverses_entry_id IS NOT NULL AND reverses_entry_id <> id
      AND debit_account = 'sandbox_checkout_proceeds' AND credit_account = 'sandbox_provider_clearing')
  )
);

ALTER TABLE payments.test_checkout_journal ENABLE ROW LEVEL SECURITY;
CREATE POLICY test_checkout_journal_app_own_tenant ON payments.test_checkout_journal TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
REVOKE ALL ON TABLE payments.test_checkout_journal FROM PUBLIC, alphakolect_app, alphakolect_worker, alphakolect_readonly;

-- Drain writes that began before replacement. Backfill only existing confirmed successes.
-- Historical reversed intents carry no evidence of whether a success was ever observed.
LOCK TABLE payments.test_checkout_intents IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO payments.test_checkout_journal
  (merchant_id, intent_id, kind, amount_minor, debit_account, credit_account, created_at)
SELECT i.merchant_id, i.id, 'credit', i.amount_minor, 'sandbox_provider_clearing', 'sandbox_checkout_proceeds',
       CURRENT_TIMESTAMP
  FROM payments.test_checkout_intents i
 WHERE i.status = 'successful';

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
  ELSIF p_authorization_url IS NULL AND v_intent.version = p_version AND (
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
