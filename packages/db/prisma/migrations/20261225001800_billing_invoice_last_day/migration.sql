-- P10 slice 4 (review 77.1): the business and the team see the last day to pay each unpaid invoice — the same date the
-- restriction uses — and the team sees whether its notice reached an owner. The two lists are as they were, with those
-- columns added; a changed return type needs each dropped and made again with its grant. Forward-only.

DROP FUNCTION billing.platform_list_invoices(uuid, integer, timestamptz, uuid, text, text, text);
CREATE FUNCTION billing.platform_list_invoices(p_session_id uuid, p_limit integer,
  p_after_created_at timestamptz DEFAULT NULL, p_after_id uuid DEFAULT NULL,
  p_ip text DEFAULT NULL, p_user_agent text DEFAULT NULL, p_request_id text DEFAULT NULL)
RETURNS TABLE (outcome text, id uuid, merchant_id uuid, merchant_name text, billing_on date, period_end date,
  agents_counted integer, amount_minor bigint, status text, created_at timestamptz, last_pay_on date, warning text)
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
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::uuid, NULL::text, NULL::date, NULL::date, NULL::integer,
                        NULL::bigint, NULL::text, NULL::timestamptz, NULL::date, NULL::text;
    RETURN;
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  IF tenancy.assert_authority(p_session_id, 'platform.billing.read') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::uuid, NULL::text, NULL::date, NULL::date, NULL::integer,
                        NULL::bigint, NULL::text, NULL::timestamptz, NULL::date, NULL::text;
    RETURN;
  END IF;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (NULL, v_actor_identity, 'platform', v_actor, 'platform.billing_invoices_read', NULL, NULL, 'success',
          p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('limit', p_limit, 'continued', p_after_id IS NOT NULL));
  RETURN QUERY
  SELECT 'ok', i.id, i.merchant_id, m.name, i.billing_on, i.period_end, i.agents_counted, i.amount_minor, i.status,
         i.created_at,
         CASE WHEN i.status = 'issued' THEN billing.last_day_to_pay(i.id) END,
         CASE WHEN i.status = 'issued' THEN billing.notice_state(i.id) END
    FROM billing.invoices i JOIN tenancy.merchants m ON m.id = i.merchant_id
   WHERE p_after_id IS NULL OR (i.created_at, i.id) < (p_after_created_at, p_after_id)
   ORDER BY i.created_at DESC, i.id DESC
   LIMIT p_limit + 1;
END
$fn$;
REVOKE ALL ON FUNCTION billing.platform_list_invoices(uuid, integer, timestamptz, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.platform_list_invoices(uuid, integer, timestamptz, uuid, text, text, text)
  TO alphakolect_app;

DROP FUNCTION billing.merchant_invoices(uuid, integer, timestamptz, uuid);
CREATE FUNCTION billing.merchant_invoices(p_session_id uuid, p_limit integer,
  p_after_created_at timestamptz DEFAULT NULL, p_after_id uuid DEFAULT NULL)
RETURNS TABLE (id uuid, billing_on date, period_end date, agents_counted integer, amount_minor bigint, status text,
  created_at timestamptz, last_pay_on date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT i.id, i.billing_on, i.period_end, i.agents_counted, i.amount_minor, i.status, i.created_at,
         CASE WHEN i.status = 'issued' THEN billing.last_day_to_pay(i.id) END
    FROM identity.session_authority(p_session_id) s
    JOIN billing.invoices i ON i.merchant_id = s.merchant_id
   WHERE s.audience = 'merchant' AND 'merchant.subscription.read' = ANY (s.permissions)
     AND (p_after_id IS NULL OR (i.created_at, i.id) < (p_after_created_at, p_after_id))
   ORDER BY i.created_at DESC, i.id DESC
   LIMIT least(greatest(p_limit, 1), 100) + 1;
$fn$;
REVOKE ALL ON FUNCTION billing.merchant_invoices(uuid, integer, timestamptz, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.merchant_invoices(uuid, integer, timestamptz, uuid) TO alphakolect_app;
