-- P11 investments, first slice: the permissions, the activity events, the commands and the reads. Same discipline as
-- the loan functions: the caller's session; locks in the global order (the business 2, the actor 3, role 7, branch 8,
-- the customer 16, then the investment rows 21); contested inserts last (L3). Nothing here posts to the ledger.
-- Events carry identifiers, amounts and the member's reason. Forward-only; earlier migrations untouched.

INSERT INTO identity.permission_catalog (identifier, scope, grantable, description) VALUES
  ('merchant.investments.read', 'merchant', true, 'See investment products and investment applications.'),
  ('merchant.investments.manage', 'merchant', true, 'Add, change and archive investment products.'),
  ('merchant.investments.apply', 'merchant', true, 'Record or cancel an investment application for a customer.'),
  ('merchant.investments.approve', 'merchant', true,
   'Approve or reject investment applications that someone else recorded.');

INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('investments.product_created', 'success', 'atomic', 'A', '{}'),
  ('investments.product_updated', 'success', 'atomic', 'A',
   '{"fields": {"type": "string_list", "maxItems": 8, "max": 32}, "status": {"type": "string", "max": 16}}'),
  ('investments.application_submitted', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "principalMinor": {"type": "string", "max": 20}}'),
  ('investments.application_approved', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "principalMinor": {"type": "string", "max": 20}, "reason": {"type": "string", "max": 300}}'),
  ('investments.application_rejected', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "principalMinor": {"type": "string", "max": 20}, "reason": {"type": "string", "max": 300}}'),
  ('investments.application_cancelled', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "principalMinor": {"type": "string", "max": 20}, "reason": {"type": "string", "max": 300}}'),
  -- A refusal by the database alone (a permission withdrawn between the API's check and the command's), best effort.
  ('investments.product_created', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}'),
  ('investments.product_updated', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}'),
  ('investments.application_submitted', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}'),
  ('investments.application_approved', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}'),
  ('investments.application_rejected', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}'),
  ('investments.application_cancelled', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}');

-- A product command's answer, so a member who may change products but not read them still gets what they changed.
CREATE FUNCTION investments.product_result(p_outcome text, p_product_id uuid)
 RETURNS TABLE(outcome text, id uuid, name text, rate_bp integer, term_days integer, min_principal_minor bigint, max_principal_minor bigint, status text, created_at timestamp with time zone, updated_at timestamp with time zone, archived_at timestamp with time zone)
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT p_outcome, p.id, p.name, p.rate_bp, p.term_days, p.min_principal_minor, p.max_principal_minor, p.status, p.created_at, p.updated_at, p.archived_at
    FROM (SELECT 1) x LEFT JOIN investments.products p ON p.id = p_product_id;
$function$;
REVOKE ALL ON FUNCTION investments.product_result(text, uuid) FROM PUBLIC;

-- A business's investment product: merchant.investments.manage. Outcomes: 'ok', 'forbidden', 'invalid', 'name_taken'.
CREATE FUNCTION investments.create_product(p_session_id uuid, p_name text, p_rate_bp integer, p_term_days integer, p_min_principal_minor bigint, p_max_principal_minor bigint, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, id uuid, name text, rate_bp integer, term_days integer, min_principal_minor bigint, max_principal_minor bigint, status text, created_at timestamp with time zone, updated_at timestamp with time zone, archived_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_merchant uuid;
  v_actor uuid;
  v_actor_identity uuid;
  v_actor_role uuid;
  v_actor_branch uuid;
  v_id uuid;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id, v.branch_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role, v_actor_branch
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT * FROM investments.product_result('forbidden', NULL);
    RETURN;
  END IF;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  IF tenancy.assert_authority(p_session_id, 'merchant.investments.manage') <> 'ok' THEN
    RETURN QUERY SELECT * FROM investments.product_result('forbidden', NULL);
    RETURN;
  END IF;
  IF char_length(coalesce(btrim(p_name), '')) NOT BETWEEN 1 AND 80
     OR p_rate_bp IS NULL OR p_rate_bp NOT BETWEEN 0 AND 100000
     OR p_term_days IS NULL OR p_term_days NOT BETWEEN 1 AND 3660
     OR p_min_principal_minor IS NULL OR p_max_principal_minor IS NULL
     OR p_min_principal_minor < 1 OR p_min_principal_minor > p_max_principal_minor
     OR p_max_principal_minor > 10000000000000 THEN
    RETURN QUERY SELECT * FROM investments.product_result('invalid', NULL);
    RETURN;
  END IF;
  -- The contested insert last (L3): one active product per name.
  BEGIN
    INSERT INTO investments.products
      (merchant_id, name, rate_bp, term_days, min_principal_minor,
       max_principal_minor, created_by_membership_id)
    VALUES (v_merchant, btrim(p_name), p_rate_bp, p_term_days,
            p_min_principal_minor, p_max_principal_minor, v_actor)
    RETURNING investments.products.id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    RETURN QUERY SELECT * FROM investments.product_result('name_taken', NULL);
    RETURN;
  END;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'investments.product_created', 'investment_product', v_id::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id, '{}'::jsonb);
  RETURN QUERY SELECT * FROM investments.product_result('ok', v_id);
END
$function$;
REVOKE ALL ON FUNCTION investments.create_product(uuid, text, integer, integer, bigint, bigint, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION investments.create_product(uuid, text, integer, integer, bigint, bigint, text, text, text) TO alphakolect_app;

-- A product's terms or status. An application already made keeps the terms it was made under. Outcomes: 'ok',
-- 'forbidden', 'not_found', 'invalid', 'name_taken'.
CREATE FUNCTION investments.update_product(p_session_id uuid, p_product_id uuid, p_change jsonb, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, id uuid, name text, rate_bp integer, term_days integer, min_principal_minor bigint, max_principal_minor bigint, status text, created_at timestamp with time zone, updated_at timestamp with time zone, archived_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_merchant uuid;
  v_actor uuid;
  v_actor_identity uuid;
  v_actor_role uuid;
  v_actor_branch uuid;
  v_product investments.products%ROWTYPE;
  v_next investments.products%ROWTYPE;
  v_fields text[];
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id, v.branch_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role, v_actor_branch
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT * FROM investments.product_result('forbidden', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_product FROM investments.products p WHERE p.id = p_product_id AND p.merchant_id = v_merchant;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM 1 FROM investments.products p WHERE p.id = v_product.id FOR NO KEY UPDATE;
  IF tenancy.assert_authority(p_session_id, 'merchant.investments.manage') <> 'ok' THEN
    RETURN QUERY SELECT * FROM investments.product_result('forbidden', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_product FROM investments.products p WHERE p.id = v_product.id;
  IF v_product.id IS NULL THEN
    RETURN QUERY SELECT * FROM investments.product_result('not_found', NULL);
    RETURN;
  END IF;
  IF p_change IS NULL OR jsonb_typeof(p_change) <> 'object'
     OR (SELECT count(*) FROM jsonb_object_keys(p_change)) = 0
     OR EXISTS (SELECT 1 FROM jsonb_each(p_change) e WHERE e.key NOT IN
          ('name', 'status', 'rateBp', 'termDays', 'minPrincipalMinor', 'maxPrincipalMinor') OR jsonb_typeof(e.value) = 'null') THEN
    RETURN QUERY SELECT * FROM investments.product_result('invalid', NULL);
    RETURN;
  END IF;
  v_next := v_product;
  BEGIN
    v_next.name := coalesce(btrim(p_change ->> 'name'), v_product.name);
    v_next.status := coalesce(p_change ->> 'status', v_product.status);
    v_next.rate_bp := coalesce((p_change ->> 'rateBp')::integer, v_product.rate_bp);
    v_next.term_days := coalesce((p_change ->> 'termDays')::integer, v_product.term_days);
    v_next.min_principal_minor := coalesce((p_change ->> 'minPrincipalMinor')::bigint, v_product.min_principal_minor);
    v_next.max_principal_minor := coalesce((p_change ->> 'maxPrincipalMinor')::bigint, v_product.max_principal_minor);
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    RETURN QUERY SELECT * FROM investments.product_result('invalid', NULL);
    RETURN;
  END;
  IF char_length(v_next.name) NOT BETWEEN 1 AND 80 OR v_next.status NOT IN ('active', 'archived')
     OR v_next.rate_bp NOT BETWEEN 0 AND 100000 OR v_next.term_days NOT BETWEEN 1 AND 3660
     OR v_next.min_principal_minor < 1 OR v_next.min_principal_minor > v_next.max_principal_minor
     OR v_next.max_principal_minor > 10000000000000 THEN
    RETURN QUERY SELECT * FROM investments.product_result('invalid', NULL);
    RETURN;
  END IF;
  SELECT coalesce(array_agg(k ORDER BY k), '{}') INTO v_fields FROM jsonb_object_keys(p_change) k;
  BEGIN
    UPDATE investments.products p
       SET name = v_next.name, status = v_next.status, rate_bp = v_next.rate_bp, term_days = v_next.term_days,
           min_principal_minor = v_next.min_principal_minor, max_principal_minor = v_next.max_principal_minor,
           archived_at = CASE WHEN v_next.status = 'archived' THEN coalesce(p.archived_at, now()) END,
           updated_at = now()
     WHERE p.id = v_product.id;
  EXCEPTION WHEN unique_violation THEN
    RETURN QUERY SELECT * FROM investments.product_result('name_taken', NULL);
    RETURN;
  END;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'investments.product_updated', 'investment_product', v_product.id::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id, jsonb_build_object('fields', to_jsonb(v_fields), 'status', v_next.status));
  RETURN QUERY SELECT * FROM investments.product_result('ok', v_product.id);
END
$function$;
REVOKE ALL ON FUNCTION investments.update_product(uuid, uuid, jsonb, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION investments.update_product(uuid, uuid, jsonb, text, text, text) TO alphakolect_app;

-- An application command's answer (as for products).
CREATE FUNCTION investments.application_result(p_outcome text, p_application_id uuid)
 RETURNS TABLE(outcome text, id uuid, customer_id uuid, product_id uuid, product_name text, rate_bp integer, term_days integer, principal_minor bigint, interest_minor bigint, total_minor bigint, purpose text, status text, submitted_by_membership_id uuid, decided_by_membership_id uuid, decided_at timestamp with time zone, decision_reason text, created_at timestamp with time zone)
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT p_outcome, a.id, a.customer_id, a.product_id, a.product_name, a.rate_bp, a.term_days, a.principal_minor, a.interest_minor, a.total_minor, a.purpose, a.status, a.submitted_by_membership_id,
         a.decided_by_membership_id, a.decided_at, a.decision_reason, a.created_at
    FROM (SELECT 1) x LEFT JOIN investments.applications a ON a.id = p_application_id;
$function$;
REVOKE ALL ON FUNCTION investments.application_result(text, uuid) FROM PUBLIC;
