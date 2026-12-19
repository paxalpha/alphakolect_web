BEGIN;

INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist)
VALUES ('platform.test_refunds_read', 'success', 'sensitive_read', NULL,
        '{"limit":{"type":"integer"},"continued":{"type":"boolean"}}');

CREATE INDEX test_refund_notifications_reference_idx
  ON payments.test_refund_notifications (checkout_reference, refund_reference, id);
CREATE INDEX test_refund_requeues_refund_page_idx ON payments.test_refund_requeues (refund_id, id);

CREATE FUNCTION payments.platform_read_test_refunds(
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

REVOKE ALL ON FUNCTION payments.platform_read_test_refunds(uuid, uuid, uuid, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION payments.platform_read_test_refunds(uuid, uuid, uuid, integer, text) TO alphakolect_app;

COMMIT;
