BEGIN;

CREATE TABLE payments.test_refund_notifications (
  id uuid PRIMARY KEY DEFAULT util.uuid_v7(),
  event_digest text NOT NULL UNIQUE CHECK (event_digest ~ '^[0-9a-f]{64}$'),
  event_type text NOT NULL CHECK (event_type IN (
    'refund.pending', 'refund.processing', 'refund.needs-attention', 'refund.failed', 'refund.processed'
  )),
  checkout_reference text NOT NULL CHECK (char_length(checkout_reference) BETWEEN 1 AND 100),
  refund_reference text CHECK (char_length(refund_reference) BETWEEN 1 AND 100),
  amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 1 AND 10000000000000),
  scheduled boolean NOT NULL,
  received_at timestamptz NOT NULL
);

CREATE TABLE payments.test_refund_requeues (
  id uuid PRIMARY KEY DEFAULT util.uuid_v7(),
  refund_id uuid NOT NULL REFERENCES payments.test_checkout_refunds(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  actor_identity_id uuid NOT NULL REFERENCES identity.identities(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  request_digest text NOT NULL CHECK (request_digest ~ '^[0-9a-f]{64}$'),
  note text NOT NULL CHECK (char_length(btrim(note)) BETWEEN 1 AND 500),
  request_id text,
  created_at timestamptz NOT NULL,
  CONSTRAINT test_refund_requeues_request_key UNIQUE (refund_id, actor_identity_id, request_digest)
);

REVOKE ALL ON TABLE payments.test_refund_notifications, payments.test_refund_requeues
  FROM PUBLIC, alphakolect_app, alphakolect_worker, alphakolect_readonly;

-- The signed notification is only a hint. No refund state, lease or retry budget changes here.
CREATE FUNCTION payments.store_test_refund_notification(
  p_digest text, p_event text, p_checkout text, p_reference text, p_refund_id uuid, p_amount bigint
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_refund uuid;
  v_scheduled boolean;
BEGIN
  SELECT r.id INTO v_refund FROM payments.test_checkout_refunds r
   WHERE r.id = p_refund_id AND r.intent_id::text = p_checkout AND r.amount_minor = p_amount
     AND p_reference = 'ak-refund-' || r.id::text
     AND r.status IN ('dispatching', 'submitted', 'pending', 'processing', 'needs-attention', 'failed')
     AND r.lookup_attempts < 12 AND r.lookup_due_at IS NOT NULL
     AND (r.lookup_lease_until IS NULL OR r.lookup_lease_until <= CURRENT_TIMESTAMP)
   FOR NO KEY UPDATE;
  v_scheduled := v_refund IS NOT NULL;
  IF EXISTS (SELECT 1 FROM payments.test_refund_notifications n WHERE n.event_digest = p_digest) THEN RETURN; END IF;
  IF v_scheduled THEN
    UPDATE payments.test_checkout_refunds r
       SET lookup_due_at = least(r.lookup_due_at, CURRENT_TIMESTAMP)
     WHERE r.id = v_refund;
  END IF;
  INSERT INTO payments.test_refund_notifications
    (event_digest, event_type, checkout_reference, refund_reference, amount_minor, scheduled, received_at)
  VALUES (p_digest, p_event, p_checkout, p_reference, p_amount, v_scheduled, CURRENT_TIMESTAMP)
  ON CONFLICT (event_digest) DO NOTHING;
END
$fn$;

CREATE FUNCTION payments.requeue_test_refund_lookup(
  p_session_id uuid, p_refund_id uuid, p_digest text, p_note text, p_request_id text
)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_actor uuid;
  v_identity uuid;
  v_refund payments.test_checkout_refunds%ROWTYPE;
  v_previous text;
BEGIN
  SELECT s.membership_id, s.identity_id INTO v_actor, v_identity
    FROM identity.validate_session(p_session_id) s WHERE s.audience = 'platform';
  IF v_actor IS NULL THEN RETURN 'forbidden'; END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  SELECT * INTO v_refund FROM payments.test_checkout_refunds r WHERE r.id = p_refund_id FOR NO KEY UPDATE;
  IF tenancy.assert_authority(p_session_id, 'platform.payments.resolve') <> 'ok' THEN RETURN 'forbidden'; END IF;
  IF v_refund.id IS NULL THEN RETURN 'not_found'; END IF;
  IF p_digest IS NULL OR p_digest !~ '^[0-9a-f]{64}$'
    OR char_length(coalesce(btrim(p_note), '')) NOT BETWEEN 1 AND 500 THEN RETURN 'invalid'; END IF;

  SELECT q.note INTO v_previous FROM payments.test_refund_requeues q
   WHERE q.refund_id = p_refund_id AND q.actor_identity_id = v_identity AND q.request_digest = p_digest;
  IF FOUND THEN
    IF v_previous = btrim(p_note) THEN RETURN 'ok'; ELSE RETURN 'key_reused'; END IF;
  END IF;
  IF v_refund.status NOT IN ('dispatching', 'submitted', 'pending', 'processing', 'needs-attention', 'failed')
    OR v_refund.lookup_attempts < 12 OR v_refund.lookup_lease_until > clock_timestamp() THEN RETURN 'not_ready'; END IF;

  UPDATE payments.test_checkout_refunds r
     SET lookup_due_at = CURRENT_TIMESTAMP, lookup_attempts = 0,
         lookup_lease_until = NULL, lookup_lease_token = NULL, lookup_result = NULL
   WHERE r.id = p_refund_id;
  INSERT INTO payments.test_refund_requeues (refund_id, actor_identity_id, request_digest, note, request_id, created_at)
  VALUES (p_refund_id, v_identity, p_digest, btrim(p_note), p_request_id, CURRENT_TIMESTAMP);
  RETURN 'ok';
END
$fn$;

REVOKE ALL ON FUNCTION payments.store_test_refund_notification(text, text, text, text, uuid, bigint),
  payments.requeue_test_refund_lookup(uuid, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION payments.store_test_refund_notification(text, text, text, text, uuid, bigint),
  payments.requeue_test_refund_lookup(uuid, uuid, text, text, text) TO alphakolect_app;

COMMIT;
