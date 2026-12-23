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

-- Record an application with a preview of its return: merchant.investments.apply. No money moves. Outcomes: 'ok', 'replayed',
-- 'key_reused', 'forbidden', 'not_found', 'invalid', 'invalid_status', 'product_archived', 'invalid_amount',
-- 'already_waiting'.
CREATE FUNCTION investments.submit_application(p_session_id uuid, p_customer_id uuid, p_product_id uuid, p_principal_minor bigint, p_purpose text, p_idem_key text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, id uuid, customer_id uuid, product_id uuid, product_name text, rate_bp integer, term_days integer, principal_minor bigint, interest_minor bigint, total_minor bigint, purpose text, status text, submitted_by_membership_id uuid, decided_by_membership_id uuid, decided_at timestamp with time zone, decision_reason text, created_at timestamp with time zone)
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
  v_customer customers.customers%ROWTYPE;
  v_product investments.products%ROWTYPE;
  v_existing investments.applications%ROWTYPE;
  v_interest bigint;
  v_id uuid;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id, v.branch_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role, v_actor_branch
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT * FROM investments.application_result('forbidden', NULL);
    RETURN;
  END IF;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM tenancy.lock_branches(ARRAY[v_actor_branch], NULL);
  PERFORM 1 FROM customers.customers c WHERE c.id = p_customer_id FOR SHARE;
  PERFORM 1 FROM investments.products p WHERE p.id = p_product_id FOR SHARE;
  IF tenancy.assert_authority(p_session_id, 'merchant.investments.apply') <> 'ok' THEN
    RETURN QUERY SELECT * FROM investments.application_result('forbidden', NULL);
    RETURN;
  END IF;
  -- A retry returns its application; another request with the key is refused.
  SELECT * INTO v_existing FROM investments.applications a
   WHERE a.merchant_id = v_merchant AND a.submitted_by_membership_id = v_actor AND a.idem_key = p_idem_key;
  IF v_existing.id IS NOT NULL THEN
    IF v_existing.customer_id = p_customer_id AND v_existing.product_id = p_product_id
       AND v_existing.principal_minor = p_principal_minor
       AND v_existing.purpose IS NOT DISTINCT FROM nullif(btrim(p_purpose), '') THEN
      RETURN QUERY SELECT * FROM investments.application_result('replayed', v_existing.id);
    RETURN;
    END IF;
    RETURN QUERY SELECT * FROM investments.application_result('key_reused', NULL);
    RETURN;
  END IF;
  IF coalesce(p_idem_key, '') !~ '^[\x21-\x7e]{1,255}$' OR char_length(btrim(coalesce(p_purpose, ''))) > 300 THEN
    RETURN QUERY SELECT * FROM investments.application_result('invalid', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_customer FROM customers.customers c WHERE c.id = p_customer_id AND c.merchant_id = v_merchant;
  IF v_customer.id IS NULL OR (v_actor_branch IS NOT NULL AND (NOT EXISTS (
           SELECT 1 FROM customers.customers c
            WHERE c.merchant_id = v_merchant AND c.id = v_customer.id AND c.branch_id = v_actor_branch)
         OR NOT EXISTS (SELECT 1 FROM tenancy.branches b WHERE b.id = v_actor_branch AND b.status = 'active'))) THEN
    RETURN QUERY SELECT * FROM investments.application_result('not_found', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_product FROM investments.products p WHERE p.id = p_product_id AND p.merchant_id = v_merchant;
  IF v_product.id IS NULL THEN
    RETURN QUERY SELECT * FROM investments.application_result('not_found', NULL);
    RETURN;
  END IF;
  IF v_customer.status <> 'active' THEN
    RETURN QUERY SELECT * FROM investments.application_result('invalid_status', NULL);
    RETURN;
  END IF;
  IF v_product.status <> 'active' THEN
    RETURN QUERY SELECT * FROM investments.application_result('product_archived', NULL);
    RETURN;
  END IF;
  IF p_principal_minor IS NULL
     OR p_principal_minor NOT BETWEEN v_product.min_principal_minor AND v_product.max_principal_minor THEN
    RETURN QUERY SELECT * FROM investments.application_result('invalid_amount', NULL);
    RETURN;
  END IF;
  -- The preview: the flat return for the whole term, rounded down to the kobo; numeric, so it cannot overflow.
  v_interest := floor(p_principal_minor::numeric * v_product.rate_bp / 10000)::bigint;
  v_id := util.uuid_v7();
  -- The contested insert last (L3): one application waiting per customer. The schedule hangs off the new row.
  BEGIN
    INSERT INTO investments.applications
      (id, merchant_id, customer_id, product_id, product_name, rate_bp, term_days, principal_minor, interest_minor,
       total_minor, purpose, submitted_by_membership_id, idem_key)
    VALUES (v_id, v_merchant, v_customer.id, v_product.id, v_product.name, v_product.rate_bp, v_product.term_days,
            p_principal_minor, v_interest, p_principal_minor + v_interest, nullif(btrim(p_purpose), ''), v_actor,
            p_idem_key);
  EXCEPTION WHEN unique_violation THEN
    RETURN QUERY SELECT * FROM investments.application_result('already_waiting', NULL);
    RETURN;
  END;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'investments.application_submitted', 'investment_application', v_id::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id, jsonb_build_object('customerId', v_customer.id::text, 'principalMinor', p_principal_minor::text));
  RETURN QUERY SELECT * FROM investments.application_result('ok', v_id);
END
$function$;
REVOKE ALL ON FUNCTION investments.submit_application(uuid, uuid, uuid, bigint, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION investments.submit_application(uuid, uuid, uuid, bigint, text, text, text, text, text) TO alphakolect_app;

-- Approve or reject, by another person: merchant.investments.approve. An approved application is only approved: no money, no
-- entry, no balance. Outcomes: 'ok', 'forbidden', 'not_found', 'invalid', 'invalid_status', 'self_decision',
-- 'customer_inactive'.
CREATE FUNCTION investments.decide_application(p_session_id uuid, p_application_id uuid, p_decision text, p_reason text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, id uuid, customer_id uuid, product_id uuid, product_name text, rate_bp integer, term_days integer, principal_minor bigint, interest_minor bigint, total_minor bigint, purpose text, status text, submitted_by_membership_id uuid, decided_by_membership_id uuid, decided_at timestamp with time zone, decision_reason text, created_at timestamp with time zone)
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
  v_application investments.applications%ROWTYPE;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id, v.branch_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role, v_actor_branch
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT * FROM investments.application_result('forbidden', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_application FROM investments.applications a WHERE a.id = p_application_id AND a.merchant_id = v_merchant;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM tenancy.lock_branches(ARRAY[v_actor_branch], NULL);
  PERFORM 1 FROM customers.customers c WHERE c.id = v_application.customer_id FOR SHARE;
  PERFORM 1 FROM investments.applications a WHERE a.id = v_application.id FOR NO KEY UPDATE;
  IF tenancy.assert_authority(p_session_id, 'merchant.investments.approve') <> 'ok' THEN
    RETURN QUERY SELECT * FROM investments.application_result('forbidden', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_application FROM investments.applications a WHERE a.id = v_application.id;
  IF v_application.id IS NULL OR (v_actor_branch IS NOT NULL AND (NOT EXISTS (
           SELECT 1 FROM customers.customers c
            WHERE c.merchant_id = v_merchant AND c.id = v_application.customer_id AND c.branch_id = v_actor_branch)
         OR NOT EXISTS (SELECT 1 FROM tenancy.branches b WHERE b.id = v_actor_branch AND b.status = 'active'))) THEN
    RETURN QUERY SELECT * FROM investments.application_result('not_found', NULL);
    RETURN;
  END IF;
  IF p_decision NOT IN ('approved', 'rejected') OR char_length(btrim(coalesce(p_reason, ''))) NOT BETWEEN 1 AND 300 THEN
    RETURN QUERY SELECT * FROM investments.application_result('invalid', NULL);
    RETURN;
  END IF;
  IF v_application.status <> 'submitted' THEN
    RETURN QUERY SELECT * FROM investments.application_result('invalid_status', NULL);
    RETURN;
  END IF;
  -- Nobody approves or rejects what they submitted, the owner included.
  IF v_application.submitted_by_membership_id = v_actor THEN
    RETURN QUERY SELECT * FROM investments.application_result('self_decision', NULL);
    RETURN;
  END IF;
  IF p_decision = 'approved' AND NOT EXISTS (
       SELECT 1 FROM customers.customers c WHERE c.id = v_application.customer_id AND c.status = 'active') THEN
    RETURN QUERY SELECT * FROM investments.application_result('customer_inactive', NULL);
    RETURN;
  END IF;
  UPDATE investments.applications a
     SET status = p_decision, decided_by_membership_id = v_actor, decided_at = now(),
         decision_reason = btrim(p_reason)
   WHERE a.id = v_application.id;
  -- One literal action per branch: each event has a writer the guard can name.
  IF p_decision = 'approved' THEN
    INSERT INTO audit.audit_events
      (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
       ip, user_agent, request_id, summary)
    VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'investments.application_approved', 'investment_application',
            v_application.id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
            jsonb_build_object('customerId', v_application.customer_id::text,
                               'principalMinor', v_application.principal_minor::text, 'reason', btrim(p_reason)));
  ELSE
    INSERT INTO audit.audit_events
      (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
       ip, user_agent, request_id, summary)
    VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'investments.application_rejected', 'investment_application',
            v_application.id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
            jsonb_build_object('customerId', v_application.customer_id::text,
                               'principalMinor', v_application.principal_minor::text, 'reason', btrim(p_reason)));
  END IF;
  RETURN QUERY SELECT * FROM investments.application_result('ok', v_application.id);
END
$function$;
REVOKE ALL ON FUNCTION investments.decide_application(uuid, uuid, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION investments.decide_application(uuid, uuid, text, text, text, text, text) TO alphakolect_app;

-- Withdraw a waiting application, saying why: merchant.investments.apply. Outcomes: 'ok', 'forbidden', 'not_found', 'invalid',
-- 'invalid_status'.
CREATE FUNCTION investments.cancel_application(p_session_id uuid, p_application_id uuid, p_reason text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, id uuid, customer_id uuid, product_id uuid, product_name text, rate_bp integer, term_days integer, principal_minor bigint, interest_minor bigint, total_minor bigint, purpose text, status text, submitted_by_membership_id uuid, decided_by_membership_id uuid, decided_at timestamp with time zone, decision_reason text, created_at timestamp with time zone)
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
  v_application investments.applications%ROWTYPE;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id, v.branch_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role, v_actor_branch
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT * FROM investments.application_result('forbidden', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_application FROM investments.applications a WHERE a.id = p_application_id AND a.merchant_id = v_merchant;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM tenancy.lock_branches(ARRAY[v_actor_branch], NULL);
  PERFORM 1 FROM customers.customers c WHERE c.id = v_application.customer_id FOR SHARE;
  PERFORM 1 FROM investments.applications a WHERE a.id = v_application.id FOR NO KEY UPDATE;
  IF tenancy.assert_authority(p_session_id, 'merchant.investments.apply') <> 'ok' THEN
    RETURN QUERY SELECT * FROM investments.application_result('forbidden', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_application FROM investments.applications a WHERE a.id = v_application.id;
  IF v_application.id IS NULL OR (v_actor_branch IS NOT NULL AND (NOT EXISTS (
           SELECT 1 FROM customers.customers c
            WHERE c.merchant_id = v_merchant AND c.id = v_application.customer_id AND c.branch_id = v_actor_branch)
         OR NOT EXISTS (SELECT 1 FROM tenancy.branches b WHERE b.id = v_actor_branch AND b.status = 'active'))) THEN
    RETURN QUERY SELECT * FROM investments.application_result('not_found', NULL);
    RETURN;
  END IF;
  IF char_length(btrim(coalesce(p_reason, ''))) NOT BETWEEN 1 AND 300 THEN
    RETURN QUERY SELECT * FROM investments.application_result('invalid', NULL);
    RETURN;
  END IF;
  IF v_application.status <> 'submitted' THEN
    RETURN QUERY SELECT * FROM investments.application_result('invalid_status', NULL);
    RETURN;
  END IF;
  UPDATE investments.applications a
     SET status = 'cancelled', decided_by_membership_id = v_actor, decided_at = now(), decision_reason = btrim(p_reason)
   WHERE a.id = v_application.id;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'investments.application_cancelled', 'investment_application', v_application.id::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id, jsonb_build_object('customerId', v_application.customer_id::text, 'principalMinor', v_application.principal_minor::text, 'reason', btrim(p_reason)));
  RETURN QUERY SELECT * FROM investments.application_result('ok', v_application.id);
END
$function$;
REVOKE ALL ON FUNCTION investments.cancel_application(uuid, uuid, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION investments.cancel_application(uuid, uuid, text, text, text, text) TO alphakolect_app;

-- The business's investment products, oldest first; or one of them; filtered by status.
CREATE FUNCTION investments.list_products(p_session_id uuid, p_product_id uuid DEFAULT NULL::uuid, p_status text DEFAULT NULL::text)
 RETURNS TABLE(id uuid, name text, rate_bp integer, term_days integer, min_principal_minor bigint, max_principal_minor bigint, status text, created_at timestamp with time zone, updated_at timestamp with time zone, archived_at timestamp with time zone)
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT p.id, p.name, p.rate_bp, p.term_days, p.min_principal_minor,
         p.max_principal_minor, p.status, p.created_at, p.updated_at, p.archived_at
    FROM identity.session_authority(p_session_id) s
    JOIN investments.products p ON p.merchant_id = s.merchant_id
   WHERE s.audience = 'merchant' AND 'merchant.investments.read' = ANY (s.permissions)
     AND (p_product_id IS NULL OR p.id = p_product_id)
     AND (p_status IS NULL OR p.status = p_status)
   ORDER BY p.created_at, p.id
   LIMIT 500;
$function$;
REVOKE ALL ON FUNCTION investments.list_products(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION investments.list_products(uuid, uuid, text) TO alphakolect_app;

-- A page of the business's applications, oldest first by (created_at, id), or one of them; a restricted staff member sees
-- their branch's customers' only. One row more tells whether another follows.
CREATE FUNCTION investments.list_applications(p_session_id uuid, p_application_id uuid DEFAULT NULL::uuid, p_customer_id uuid DEFAULT NULL::uuid, p_status text DEFAULT NULL::text, p_limit integer DEFAULT NULL::integer, p_after_created_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(id uuid, customer_id uuid, product_id uuid, product_name text, rate_bp integer, term_days integer, principal_minor bigint, interest_minor bigint, total_minor bigint, purpose text, status text, submitted_by_membership_id uuid, decided_by_membership_id uuid, decided_at timestamp with time zone, decision_reason text, created_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  IF p_limit IS NOT NULL AND (p_limit < 1 OR p_limit > 100) THEN
    RAISE EXCEPTION 'page size out of range' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF (p_after_created_at IS NULL) <> (p_after_id IS NULL) THEN
    RAISE EXCEPTION 'a cursor position has both its timestamp and its id' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN QUERY
  SELECT a.id, a.customer_id, a.product_id, a.product_name, a.rate_bp, a.term_days, a.principal_minor, a.interest_minor, a.total_minor, a.purpose, a.status, a.submitted_by_membership_id,
         a.decided_by_membership_id, a.decided_at, a.decision_reason, a.created_at
    FROM identity.session_authority(p_session_id) s
    JOIN investments.applications a ON a.merchant_id = s.merchant_id
    JOIN customers.customers c ON c.merchant_id = s.merchant_id AND c.id = a.customer_id
   WHERE s.audience = 'merchant' AND 'merchant.investments.read' = ANY (s.permissions)
     AND (s.branch_id IS NULL OR (c.branch_id = s.branch_id AND s.branch_status = 'active'))
     AND (p_application_id IS NULL OR a.id = p_application_id)
     AND (p_customer_id IS NULL OR a.customer_id = p_customer_id)
     AND (p_status IS NULL OR a.status = p_status)
     AND (p_after_id IS NULL OR (a.created_at, a.id) > (p_after_created_at, p_after_id))
   ORDER BY a.created_at, a.id
   LIMIT coalesce(p_limit, 100) + 1;
END
$function$;
REVOKE ALL ON FUNCTION investments.list_applications(uuid, uuid, uuid, text, integer, timestamp with time zone, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION investments.list_applications(uuid, uuid, uuid, text, integer, timestamp with time zone, uuid) TO alphakolect_app;

-- The branch of an application's customer, for the API's branch check.
CREATE FUNCTION investments.application_branch(p_session_id uuid, p_application_id uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT c.branch_id
    FROM identity.session_authority(p_session_id) s
    JOIN investments.applications a ON a.merchant_id = s.merchant_id AND a.id = p_application_id
    JOIN customers.customers c ON c.merchant_id = s.merchant_id AND c.id = a.customer_id
   WHERE s.audience = 'merchant';
$function$;
REVOKE ALL ON FUNCTION investments.application_branch(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION investments.application_branch(uuid, uuid) TO alphakolect_app;
