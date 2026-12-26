-- P10 slice 4: the team's list of cancellation requests, newest first, so a second person can decide them. Forward-only.

CREATE FUNCTION billing.platform_list_cancellations(p_session_id uuid, p_limit integer,
  p_after_created_at timestamptz DEFAULT NULL, p_after_id uuid DEFAULT NULL,
  p_ip text DEFAULT NULL, p_user_agent text DEFAULT NULL, p_request_id text DEFAULT NULL)
RETURNS TABLE (outcome text, id uuid, merchant_id uuid, merchant_name text, invoice_id uuid, billing_on date,
  amount_minor bigint, reason text, status text, requested_by_you boolean, created_at timestamptz,
  invoice_status text)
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
                        NULL::text, NULL::text, NULL::boolean, NULL::timestamptz, NULL::text;
    RETURN;
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  IF tenancy.assert_authority(p_session_id, 'platform.billing.read') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::uuid, NULL::text, NULL::uuid, NULL::date, NULL::bigint,
                        NULL::text, NULL::text, NULL::boolean, NULL::timestamptz, NULL::text;
    RETURN;
  END IF;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (NULL, v_actor_identity, 'platform', v_actor, 'platform.billing_cancellations_read', NULL, NULL, 'success',
          p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('limit', p_limit, 'continued', p_after_id IS NOT NULL));
  RETURN QUERY
  SELECT 'ok', c.id, c.merchant_id, m.name, c.invoice_id, i.billing_on, i.amount_minor, c.reason, c.status,
         c.requested_by_identity_id = v_actor_identity, c.requested_at, i.status
    FROM billing.invoice_cancellations c
    JOIN billing.invoices i ON i.id = c.invoice_id
    JOIN tenancy.merchants m ON m.id = c.merchant_id
   WHERE p_after_id IS NULL OR (c.requested_at, c.id) < (p_after_created_at, p_after_id)
   ORDER BY c.requested_at DESC, c.id DESC
   LIMIT p_limit + 1;
END
$fn$;
REVOKE ALL ON FUNCTION billing.platform_list_cancellations(uuid, integer, timestamptz, uuid, text, text, text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.platform_list_cancellations(uuid, integer, timestamptz, uuid, text, text, text)
  TO alphakolect_app;
