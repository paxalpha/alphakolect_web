-- P10: the team's list of unpaid invoices whose notice failed or had nobody to go to, newest first. Forward-only.

CREATE FUNCTION billing.platform_list_notice_problems(p_session_id uuid, p_limit integer,
  p_after_created_at timestamptz DEFAULT NULL, p_after_id uuid DEFAULT NULL,
  p_ip text DEFAULT NULL, p_user_agent text DEFAULT NULL, p_request_id text DEFAULT NULL)
RETURNS TABLE (outcome text, id uuid, merchant_id uuid, merchant_name text, billing_on date, amount_minor bigint,
  problem text, attempts integer, has_owner boolean, created_at timestamptz)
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
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::uuid, NULL::text, NULL::date, NULL::bigint, NULL::text,
                        NULL::integer, NULL::boolean, NULL::timestamptz;
    RETURN;
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  IF tenancy.assert_authority(p_session_id, 'platform.billing.read') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::uuid, NULL::text, NULL::date, NULL::bigint, NULL::text,
                        NULL::integer, NULL::boolean, NULL::timestamptz;
    RETURN;
  END IF;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (NULL, v_actor_identity, 'platform', v_actor, 'platform.billing_notices_read', NULL, NULL, 'success',
          p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('limit', p_limit, 'continued', p_after_id IS NOT NULL));
  RETURN QUERY
  SELECT 'ok', i.id, i.merchant_id, m.name, i.billing_on, i.amount_minor, s.problem,
         coalesce((SELECT max(r.attempt) FROM billing.notice_resends r WHERE r.invoice_id = i.id), 1),
         EXISTS (SELECT 1 FROM tenancy.merchant_memberships mm
                  WHERE mm.merchant_id = i.merchant_id AND mm.kind = 'owner' AND mm.status = 'active'),
         i.created_at
    FROM billing.invoices i
   CROSS JOIN LATERAL (SELECT billing.notice_state(i.id) AS problem) s
    JOIN tenancy.merchants m ON m.id = i.merchant_id
   WHERE i.status = 'issued' AND s.problem IN ('failed', 'nobody')
     AND (p_after_id IS NULL OR (i.created_at, i.id) < (p_after_created_at, p_after_id))
   ORDER BY i.created_at DESC, i.id DESC
   LIMIT p_limit + 1;
END
$fn$;
REVOKE ALL ON FUNCTION billing.platform_list_notice_problems(uuid, integer, timestamptz, uuid, text, text, text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.platform_list_notice_problems(uuid, integer, timestamptz, uuid, text, text, text)
  TO alphakolect_app;
