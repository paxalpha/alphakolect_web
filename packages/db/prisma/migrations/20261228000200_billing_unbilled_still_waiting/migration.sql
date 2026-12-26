-- P10: the list of dates that gave no invoice leaves out those billed since. The function is as it was, with that.
-- Forward-only.

CREATE OR REPLACE FUNCTION billing.platform_list_unbilled(p_session_id uuid, p_limit integer,
  p_after_created_at timestamptz DEFAULT NULL, p_after_id uuid DEFAULT NULL,
  p_ip text DEFAULT NULL, p_user_agent text DEFAULT NULL, p_request_id text DEFAULT NULL)
RETURNS TABLE (outcome text, id uuid, merchant_id uuid, merchant_name text, billing_on date, reason text,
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
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::uuid, NULL::text, NULL::date, NULL::text, NULL::timestamptz;
    RETURN;
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  IF tenancy.assert_authority(p_session_id, 'platform.billing.read') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::uuid, NULL::text, NULL::date, NULL::text, NULL::timestamptz;
    RETURN;
  END IF;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (NULL, v_actor_identity, 'platform', v_actor, 'platform.billing_unbilled_read', NULL, NULL, 'success',
          p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('limit', p_limit, 'continued', p_after_id IS NOT NULL));
  RETURN QUERY
  SELECT 'ok', d.id, d.merchant_id, m.name, d.billing_on, d.reason, d.created_at
    FROM billing.periods d JOIN tenancy.merchants m ON m.id = d.merchant_id
   WHERE d.outcome = 'unbilled' AND (p_after_id IS NULL OR (d.created_at, d.id) < (p_after_created_at, p_after_id))
     -- a date that waited for a price and has been billed since is listed no longer
     AND NOT EXISTS (SELECT 1 FROM billing.invoices i
                      WHERE i.subscription_id = d.subscription_id AND i.billing_on = d.billing_on)
   ORDER BY d.created_at DESC, d.id DESC
   LIMIT p_limit + 1;
END
$fn$;
