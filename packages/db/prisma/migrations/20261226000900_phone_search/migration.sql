-- Customer search finds a phone number however it is typed: 0803..., 234803... or +234803..., with or without spaces.
-- Only the two reads change; their signatures, owner and grants stay.

CREATE OR REPLACE FUNCTION customers.list_customers(p_session_id uuid, p_customer_id uuid DEFAULT NULL::uuid, p_search text DEFAULT NULL::text, p_branch_id uuid DEFAULT NULL::uuid, p_status text DEFAULT NULL::text, p_limit integer DEFAULT NULL::integer, p_after_created_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(id uuid, branch_id uuid, full_name text, phone text, email text, address text, nickname text, status text, agent_membership_id uuid, app_access boolean, created_at timestamp with time zone, updated_at timestamp with time zone, deactivated_at timestamp with time zone, anonymised_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_pattern text := CASE WHEN nullif(btrim(p_search), '') IS NULL THEN NULL
                         ELSE '%' || replace(replace(replace(btrim(p_search), '\', '\\'), '%', '\%'), '_', '\_') || '%' END;
  v_digits text := nullif(regexp_replace(coalesce(p_search, ''), '[^0-9]', '', 'g'), '');
  -- A number typed with its leading 0 (0803..., or +234 (0)803...) is stored as +234803...
  v_national text := CASE WHEN v_digits ~ '^(0|2340)[0-9]{2}'
                          THEN '+234' || regexp_replace(v_digits, '^(2340|0)', '') || '%' END;
BEGIN
  IF p_limit IS NOT NULL AND (p_limit < 1 OR p_limit > 100) THEN
    RAISE EXCEPTION 'page size out of range' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF (p_after_created_at IS NULL) <> (p_after_id IS NULL) THEN
    RAISE EXCEPTION 'a cursor position has both its timestamp and its id' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN QUERY
  SELECT c.id, c.branch_id, c.full_name, c.phone, c.email, c.address, c.nickname, c.status,
         (SELECT x.agent_membership_id FROM customers.assignments x
           WHERE x.merchant_id = s.merchant_id AND x.customer_id = c.id AND x.ended_at IS NULL),
         c.identity_id IS NOT NULL, c.created_at, c.updated_at, c.deactivated_at, c.anonymised_at
    FROM identity.session_authority(p_session_id) s
    JOIN customers.customers c ON c.merchant_id = s.merchant_id
   WHERE s.audience = 'merchant' AND 'merchant.customers.read' = ANY (s.permissions)
     AND (s.branch_id IS NULL OR (c.branch_id = s.branch_id AND s.branch_status = 'active'))
     AND (p_customer_id IS NULL OR c.id = p_customer_id)
     AND (p_branch_id IS NULL OR c.branch_id = p_branch_id)
     AND (p_status IS NULL OR c.status = p_status)
     AND (v_pattern IS NULL OR c.full_name ILIKE v_pattern OR c.nickname ILIKE v_pattern
          OR (v_digits IS NOT NULL AND c.phone LIKE '%' || v_digits || '%')
          OR (v_national IS NOT NULL AND c.phone LIKE v_national))
     AND (p_after_id IS NULL OR (c.created_at, c.id) > (p_after_created_at, p_after_id))
   ORDER BY c.created_at, c.id
   LIMIT p_limit + 1;
END
$function$;

CREATE OR REPLACE FUNCTION customers.agent_customers(p_session_id uuid, p_customer_id uuid DEFAULT NULL::uuid, p_search text DEFAULT NULL::text, p_limit integer DEFAULT NULL::integer, p_after_created_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(id uuid, branch_id uuid, full_name text, phone text, email text, address text, nickname text, status text, created_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_pattern text := CASE WHEN nullif(btrim(p_search), '') IS NULL THEN NULL
                         ELSE '%' || replace(replace(replace(btrim(p_search), '\', '\\'), '%', '\%'), '_', '\_') || '%' END;
  v_digits text := nullif(regexp_replace(coalesce(p_search, ''), '[^0-9]', '', 'g'), '');
  -- A number typed with its leading 0 (0803..., or +234 (0)803...) is stored as +234803...
  v_national text := CASE WHEN v_digits ~ '^(0|2340)[0-9]{2}'
                          THEN '+234' || regexp_replace(v_digits, '^(2340|0)', '') || '%' END;
BEGIN
  IF p_limit IS NOT NULL AND (p_limit < 1 OR p_limit > 100) THEN
    RAISE EXCEPTION 'page size out of range' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF (p_after_created_at IS NULL) <> (p_after_id IS NULL) THEN
    RAISE EXCEPTION 'a cursor position has both its timestamp and its id' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN QUERY
  SELECT c.id, c.branch_id, c.full_name, c.phone, c.email, c.address, c.nickname, c.status, c.created_at
    FROM identity.session_authority(p_session_id) s
    JOIN customers.assignments a ON a.merchant_id = s.merchant_id AND a.agent_membership_id = s.membership_id
                                AND a.ended_at IS NULL
    JOIN customers.customers c ON c.merchant_id = s.merchant_id AND c.id = a.customer_id
   WHERE s.audience = 'agent' AND s.kind = 'agent'
     AND c.status <> 'anonymised'
     AND (p_customer_id IS NULL OR c.id = p_customer_id)
     AND (v_pattern IS NULL OR c.full_name ILIKE v_pattern OR c.nickname ILIKE v_pattern
          OR (v_digits IS NOT NULL AND c.phone LIKE '%' || v_digits || '%')
          OR (v_national IS NOT NULL AND c.phone LIKE v_national))
     AND (p_after_id IS NULL OR (c.created_at, c.id) > (p_after_created_at, p_after_id))
   ORDER BY c.created_at, c.id
   LIMIT p_limit + 1;
END
$function$;
