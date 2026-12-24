-- P11 loans, first slice: the permissions, the activity events, the commands and the reads. Every merchant command takes
-- the caller's session and locks in the global order (P5 §7.2): the business (2), the actor (3), the actor's role (7)
-- and branch (8), the customer (16), then the loans rows (20); contested inserts last (L3). It asks
-- tenancy.assert_authority, writes, and records its activity event (pattern A). A staff member restricted to a branch
-- reaches only that branch's customers (P5 §7.6). Nothing here posts to the ledger. Events carry identifiers and
-- amounts only (TA-14). Forward-only; earlier migrations untouched.

INSERT INTO identity.permission_catalog (identifier, scope, grantable, description) VALUES
  ('merchant.loans.read', 'merchant', true,
   'See loan products, loan applications and their repayment schedules.'),
  ('merchant.loans.manage', 'merchant', true, 'Add, change and archive loan products.'),
  ('merchant.loans.apply', 'merchant', true, 'Record or cancel a loan application for a customer.'),
  ('merchant.loans.approve', 'merchant', true,
   'Approve or reject loan applications that someone else recorded.');

INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('loans.product_created', 'success', 'atomic', 'A', '{}'),
  ('loans.product_updated', 'success', 'atomic', 'A',
   '{"fields": {"type": "string_list", "maxItems": 8, "max": 32}, "status": {"type": "string", "max": 16}}'),
  ('loans.application_submitted', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "principalMinor": {"type": "string", "max": 20}}'),
  ('loans.application_approved', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "principalMinor": {"type": "string", "max": 20}, "reason": {"type": "string", "max": 300}}'),
  ('loans.application_rejected', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "principalMinor": {"type": "string", "max": 20}, "reason": {"type": "string", "max": 300}}'),
  ('loans.application_cancelled', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "principalMinor": {"type": "string", "max": 20}, "reason": {"type": "string", "max": 300}}'),
  -- A refusal by the database alone (a permission withdrawn between the API's check and the command's), best effort.
  ('loans.product_created', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}'),
  ('loans.product_updated', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}'),
  ('loans.application_submitted', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}'),
  ('loans.application_approved', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}'),
  ('loans.application_rejected', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}'),
  ('loans.application_cancelled', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}');

-- The schedule of a loan: the principal and the interest each divided into p_count whole-kobo parts, the odd kobo in the
-- last instalment, so the parts always add up to the principal and to the interest (owner Q5).
CREATE FUNCTION loans.schedule(p_principal_minor bigint, p_interest_minor bigint, p_count integer)
 RETURNS TABLE(number integer, principal_minor bigint, interest_minor bigint, amount_minor bigint)
 LANGUAGE sql
 IMMUTABLE
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT n, p, i, p + i
    FROM (SELECT n,
                 CASE WHEN n < p_count THEN p_principal_minor / p_count
                      ELSE p_principal_minor - (p_principal_minor / p_count) * (p_count - 1) END AS p,
                 CASE WHEN n < p_count THEN p_interest_minor / p_count
                      ELSE p_interest_minor - (p_interest_minor / p_count) * (p_count - 1) END AS i
            FROM generate_series(1, p_count) AS n) s
   ORDER BY n;
$function$;
REVOKE ALL ON FUNCTION loans.schedule(bigint, bigint, integer) FROM PUBLIC;

-- A product command's answer, so a member who may change products but not read them still gets what they changed.
CREATE FUNCTION loans.product_result(p_outcome text, p_product_id uuid)
 RETURNS TABLE(outcome text, id uuid, name text, interest_rate_bp integer, frequency text, installments integer, charge_minor bigint, min_principal_minor bigint, max_principal_minor bigint, status text, created_at timestamp with time zone, updated_at timestamp with time zone, archived_at timestamp with time zone)
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT p_outcome, p.id, p.name, p.interest_rate_bp, p.frequency, p.installments, p.charge_minor,
         p.min_principal_minor, p.max_principal_minor, p.status, p.created_at, p.updated_at, p.archived_at
    FROM (SELECT 1) x LEFT JOIN loans.products p ON p.id = p_product_id;
$function$;
REVOKE ALL ON FUNCTION loans.product_result(text, uuid) FROM PUBLIC;

-- A business's loan product: merchant.loans.manage. Outcomes: 'ok', 'forbidden', 'invalid', 'name_taken'.
CREATE FUNCTION loans.create_product(p_session_id uuid, p_name text, p_interest_rate_bp integer, p_frequency text, p_installments integer, p_charge_minor bigint, p_min_principal_minor bigint, p_max_principal_minor bigint, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, id uuid, name text, interest_rate_bp integer, frequency text, installments integer, charge_minor bigint, min_principal_minor bigint, max_principal_minor bigint, status text, created_at timestamp with time zone, updated_at timestamp with time zone, archived_at timestamp with time zone)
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
    RETURN QUERY SELECT * FROM loans.product_result('forbidden', NULL);
    RETURN;
  END IF;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  IF tenancy.assert_authority(p_session_id, 'merchant.loans.manage') <> 'ok' THEN
    RETURN QUERY SELECT * FROM loans.product_result('forbidden', NULL);
    RETURN;
  END IF;
  IF char_length(coalesce(btrim(p_name), '')) NOT BETWEEN 1 AND 80
     OR p_interest_rate_bp IS NULL OR p_interest_rate_bp NOT BETWEEN 0 AND 100000
     OR p_frequency IS NULL OR p_frequency NOT IN ('daily', 'weekly', 'monthly')
     OR p_installments IS NULL OR p_installments NOT BETWEEN 1 AND 400
     OR p_charge_minor IS NULL OR p_charge_minor NOT BETWEEN 0 AND 10000000000000
     OR p_min_principal_minor IS NULL OR p_max_principal_minor IS NULL
     OR p_min_principal_minor < p_installments OR p_min_principal_minor > p_max_principal_minor
     OR p_max_principal_minor > 10000000000000 THEN
    RETURN QUERY SELECT * FROM loans.product_result('invalid', NULL);
    RETURN;
  END IF;
  -- The contested insert last (L3): one active product per name.
  BEGIN
    INSERT INTO loans.products
      (merchant_id, name, interest_rate_bp, frequency, installments, charge_minor, min_principal_minor,
       max_principal_minor, created_by_membership_id)
    VALUES (v_merchant, btrim(p_name), p_interest_rate_bp, p_frequency, p_installments, p_charge_minor,
            p_min_principal_minor, p_max_principal_minor, v_actor)
    RETURNING loans.products.id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    RETURN QUERY SELECT * FROM loans.product_result('name_taken', NULL);
    RETURN;
  END;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'loans.product_created', 'loan_product', v_id::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id, '{}'::jsonb);
  RETURN QUERY SELECT * FROM loans.product_result('ok', v_id);
END
$function$;
REVOKE ALL ON FUNCTION loans.create_product(uuid, text, integer, text, integer, bigint, bigint, bigint, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION loans.create_product(uuid, text, integer, text, integer, bigint, bigint, bigint, text, text, text) TO alphakolect_app;

-- A product's terms or status. An application already made keeps the terms it was made under. Outcomes: 'ok',
-- 'forbidden', 'not_found', 'invalid', 'name_taken'.
CREATE FUNCTION loans.update_product(p_session_id uuid, p_product_id uuid, p_change jsonb, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, id uuid, name text, interest_rate_bp integer, frequency text, installments integer, charge_minor bigint, min_principal_minor bigint, max_principal_minor bigint, status text, created_at timestamp with time zone, updated_at timestamp with time zone, archived_at timestamp with time zone)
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
  v_product loans.products%ROWTYPE;
  v_next loans.products%ROWTYPE;
  v_fields text[];
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id, v.branch_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role, v_actor_branch
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT * FROM loans.product_result('forbidden', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_product FROM loans.products p WHERE p.id = p_product_id AND p.merchant_id = v_merchant;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM 1 FROM loans.products p WHERE p.id = v_product.id FOR NO KEY UPDATE;
  IF tenancy.assert_authority(p_session_id, 'merchant.loans.manage') <> 'ok' THEN
    RETURN QUERY SELECT * FROM loans.product_result('forbidden', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_product FROM loans.products p WHERE p.id = v_product.id;
  IF v_product.id IS NULL THEN
    RETURN QUERY SELECT * FROM loans.product_result('not_found', NULL);
    RETURN;
  END IF;
  IF p_change IS NULL OR jsonb_typeof(p_change) <> 'object'
     OR (SELECT count(*) FROM jsonb_object_keys(p_change)) = 0
     OR EXISTS (SELECT 1 FROM jsonb_each(p_change) e WHERE e.key NOT IN
          ('name', 'status', 'interestRateBp', 'frequency', 'installments', 'chargeMinor', 'minPrincipalMinor',
           'maxPrincipalMinor') OR jsonb_typeof(e.value) = 'null') THEN
    RETURN QUERY SELECT * FROM loans.product_result('invalid', NULL);
    RETURN;
  END IF;
  v_next := v_product;
  BEGIN
    v_next.name := coalesce(btrim(p_change ->> 'name'), v_product.name);
    v_next.status := coalesce(p_change ->> 'status', v_product.status);
    v_next.interest_rate_bp := coalesce((p_change ->> 'interestRateBp')::integer, v_product.interest_rate_bp);
    v_next.frequency := coalesce(p_change ->> 'frequency', v_product.frequency);
    v_next.installments := coalesce((p_change ->> 'installments')::integer, v_product.installments);
    v_next.charge_minor := coalesce((p_change ->> 'chargeMinor')::bigint, v_product.charge_minor);
    v_next.min_principal_minor := coalesce((p_change ->> 'minPrincipalMinor')::bigint, v_product.min_principal_minor);
    v_next.max_principal_minor := coalesce((p_change ->> 'maxPrincipalMinor')::bigint, v_product.max_principal_minor);
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    RETURN QUERY SELECT * FROM loans.product_result('invalid', NULL);
    RETURN;
  END;
  IF char_length(v_next.name) NOT BETWEEN 1 AND 80 OR v_next.status NOT IN ('active', 'archived')
     OR v_next.interest_rate_bp NOT BETWEEN 0 AND 100000 OR v_next.frequency NOT IN ('daily', 'weekly', 'monthly')
     OR v_next.installments NOT BETWEEN 1 AND 400 OR v_next.charge_minor NOT BETWEEN 0 AND 10000000000000
     OR v_next.min_principal_minor < v_next.installments
     OR v_next.min_principal_minor > v_next.max_principal_minor
     OR v_next.max_principal_minor > 10000000000000 THEN
    RETURN QUERY SELECT * FROM loans.product_result('invalid', NULL);
    RETURN;
  END IF;
  SELECT coalesce(array_agg(k ORDER BY k), '{}') INTO v_fields FROM jsonb_object_keys(p_change) k;
  BEGIN
    UPDATE loans.products p
       SET name = v_next.name, status = v_next.status, interest_rate_bp = v_next.interest_rate_bp,
           frequency = v_next.frequency, installments = v_next.installments, charge_minor = v_next.charge_minor,
           min_principal_minor = v_next.min_principal_minor, max_principal_minor = v_next.max_principal_minor,
           archived_at = CASE WHEN v_next.status = 'archived' THEN coalesce(p.archived_at, now()) END,
           updated_at = now()
     WHERE p.id = v_product.id;
  EXCEPTION WHEN unique_violation THEN
    RETURN QUERY SELECT * FROM loans.product_result('name_taken', NULL);
    RETURN;
  END;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'loans.product_updated', 'loan_product', v_product.id::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id, jsonb_build_object('fields', to_jsonb(v_fields), 'status', v_next.status));
  RETURN QUERY SELECT * FROM loans.product_result('ok', v_product.id);
END
$function$;
REVOKE ALL ON FUNCTION loans.update_product(uuid, uuid, jsonb, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION loans.update_product(uuid, uuid, jsonb, text, text, text) TO alphakolect_app;

-- An application command's answer (as for products).
CREATE FUNCTION loans.application_result(p_outcome text, p_application_id uuid)
 RETURNS TABLE(outcome text, id uuid, customer_id uuid, product_id uuid, product_name text, interest_rate_bp integer, frequency text, installments integer, charge_minor bigint, principal_minor bigint, interest_minor bigint, total_minor bigint, purpose text, status text, submitted_by_membership_id uuid, decided_by_membership_id uuid, decided_at timestamp with time zone, decision_reason text, created_at timestamp with time zone)
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT p_outcome, a.id, a.customer_id, a.product_id, a.product_name, a.interest_rate_bp, a.frequency, a.installments, a.charge_minor,
         a.principal_minor, a.interest_minor, a.total_minor, a.purpose, a.status, a.submitted_by_membership_id,
         a.decided_by_membership_id, a.decided_at, a.decision_reason, a.created_at
    FROM (SELECT 1) x LEFT JOIN loans.applications a ON a.id = p_application_id;
$function$;
REVOKE ALL ON FUNCTION loans.application_result(text, uuid) FROM PUBLIC;

-- Record an application and its schedule: merchant.loans.apply. No money moves. Outcomes: 'ok', 'replayed',
-- 'key_reused', 'forbidden', 'not_found', 'invalid', 'invalid_status', 'product_archived', 'invalid_amount',
-- 'already_waiting'.
CREATE FUNCTION loans.submit_application(p_session_id uuid, p_customer_id uuid, p_product_id uuid, p_principal_minor bigint, p_purpose text, p_idem_key text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, id uuid, customer_id uuid, product_id uuid, product_name text, interest_rate_bp integer, frequency text, installments integer, charge_minor bigint, principal_minor bigint, interest_minor bigint, total_minor bigint, purpose text, status text, submitted_by_membership_id uuid, decided_by_membership_id uuid, decided_at timestamp with time zone, decision_reason text, created_at timestamp with time zone)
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
  v_product loans.products%ROWTYPE;
  v_existing loans.applications%ROWTYPE;
  v_interest bigint;
  v_id uuid;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id, v.branch_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role, v_actor_branch
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT * FROM loans.application_result('forbidden', NULL);
    RETURN;
  END IF;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM tenancy.lock_branches(ARRAY[v_actor_branch], NULL);
  PERFORM 1 FROM customers.customers c WHERE c.id = p_customer_id FOR SHARE;
  PERFORM 1 FROM loans.products p WHERE p.id = p_product_id FOR SHARE;
  IF tenancy.assert_authority(p_session_id, 'merchant.loans.apply') <> 'ok' THEN
    RETURN QUERY SELECT * FROM loans.application_result('forbidden', NULL);
    RETURN;
  END IF;
  -- A retry returns its application; another request with the key is refused.
  SELECT * INTO v_existing FROM loans.applications a
   WHERE a.merchant_id = v_merchant AND a.submitted_by_membership_id = v_actor AND a.idem_key = p_idem_key;
  IF v_existing.id IS NOT NULL THEN
    IF v_existing.customer_id = p_customer_id AND v_existing.product_id = p_product_id
       AND v_existing.principal_minor = p_principal_minor
       AND v_existing.purpose IS NOT DISTINCT FROM nullif(btrim(p_purpose), '') THEN
      RETURN QUERY SELECT * FROM loans.application_result('replayed', v_existing.id);
    RETURN;
    END IF;
    RETURN QUERY SELECT * FROM loans.application_result('key_reused', NULL);
    RETURN;
  END IF;
  IF coalesce(p_idem_key, '') !~ '^[\x21-\x7e]{1,255}$' OR char_length(btrim(coalesce(p_purpose, ''))) > 300 THEN
    RETURN QUERY SELECT * FROM loans.application_result('invalid', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_customer FROM customers.customers c WHERE c.id = p_customer_id AND c.merchant_id = v_merchant;
  IF v_customer.id IS NULL OR (v_actor_branch IS NOT NULL AND (NOT EXISTS (
           SELECT 1 FROM customers.customers c
            WHERE c.merchant_id = v_merchant AND c.id = v_customer.id AND c.branch_id = v_actor_branch)
         OR NOT EXISTS (SELECT 1 FROM tenancy.branches b WHERE b.id = v_actor_branch AND b.status = 'active'))) THEN
    RETURN QUERY SELECT * FROM loans.application_result('not_found', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_product FROM loans.products p WHERE p.id = p_product_id AND p.merchant_id = v_merchant;
  IF v_product.id IS NULL THEN
    RETURN QUERY SELECT * FROM loans.application_result('not_found', NULL);
    RETURN;
  END IF;
  IF v_customer.status <> 'active' THEN
    RETURN QUERY SELECT * FROM loans.application_result('invalid_status', NULL);
    RETURN;
  END IF;
  IF v_product.status <> 'active' THEN
    RETURN QUERY SELECT * FROM loans.application_result('product_archived', NULL);
    RETURN;
  END IF;
  IF p_principal_minor IS NULL
     OR p_principal_minor NOT BETWEEN v_product.min_principal_minor AND v_product.max_principal_minor THEN
    RETURN QUERY SELECT * FROM loans.application_result('invalid_amount', NULL);
    RETURN;
  END IF;
  -- Flat interest for the whole loan, rounded down to the kobo (owner Q2); numeric, so the product cannot overflow.
  v_interest := floor(p_principal_minor::numeric * v_product.interest_rate_bp / 10000)::bigint;
  v_id := util.uuid_v7();
  -- The contested insert last (L3): one application waiting per customer. The schedule hangs off the new row.
  BEGIN
    INSERT INTO loans.applications
      (id, merchant_id, customer_id, product_id, product_name, interest_rate_bp, frequency, installments, charge_minor,
       principal_minor, interest_minor, total_minor, purpose, submitted_by_membership_id, idem_key)
    VALUES (v_id, v_merchant, v_customer.id, v_product.id, v_product.name, v_product.interest_rate_bp,
            v_product.frequency, v_product.installments, v_product.charge_minor, p_principal_minor, v_interest,
            p_principal_minor + v_interest, nullif(btrim(p_purpose), ''), v_actor, p_idem_key);
  EXCEPTION WHEN unique_violation THEN
    RETURN QUERY SELECT * FROM loans.application_result('already_waiting', NULL);
    RETURN;
  END;
  INSERT INTO loans.application_installments
    (merchant_id, application_id, number, principal_minor, interest_minor, amount_minor)
  SELECT v_merchant, v_id, s.number, s.principal_minor, s.interest_minor, s.amount_minor
    FROM loans.schedule(p_principal_minor, v_interest, v_product.installments) s;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'loans.application_submitted', 'loan_application', v_id::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id, jsonb_build_object('customerId', v_customer.id::text, 'principalMinor', p_principal_minor::text));
  RETURN QUERY SELECT * FROM loans.application_result('ok', v_id);
END
$function$;
REVOKE ALL ON FUNCTION loans.submit_application(uuid, uuid, uuid, bigint, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION loans.submit_application(uuid, uuid, uuid, bigint, text, text, text, text, text) TO alphakolect_app;

-- Approve or reject, by another person: merchant.loans.approve. An approved application is only approved: no money, no
-- entry, no balance. Outcomes: 'ok', 'forbidden', 'not_found', 'invalid', 'invalid_status', 'self_decision',
-- 'customer_inactive'.
CREATE FUNCTION loans.decide_application(p_session_id uuid, p_application_id uuid, p_decision text, p_reason text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, id uuid, customer_id uuid, product_id uuid, product_name text, interest_rate_bp integer, frequency text, installments integer, charge_minor bigint, principal_minor bigint, interest_minor bigint, total_minor bigint, purpose text, status text, submitted_by_membership_id uuid, decided_by_membership_id uuid, decided_at timestamp with time zone, decision_reason text, created_at timestamp with time zone)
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
  v_application loans.applications%ROWTYPE;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id, v.branch_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role, v_actor_branch
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT * FROM loans.application_result('forbidden', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_application FROM loans.applications a WHERE a.id = p_application_id AND a.merchant_id = v_merchant;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM tenancy.lock_branches(ARRAY[v_actor_branch], NULL);
  PERFORM 1 FROM customers.customers c WHERE c.id = v_application.customer_id FOR SHARE;
  PERFORM 1 FROM loans.applications a WHERE a.id = v_application.id FOR NO KEY UPDATE;
  IF tenancy.assert_authority(p_session_id, 'merchant.loans.approve') <> 'ok' THEN
    RETURN QUERY SELECT * FROM loans.application_result('forbidden', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_application FROM loans.applications a WHERE a.id = v_application.id;
  IF v_application.id IS NULL OR (v_actor_branch IS NOT NULL AND (NOT EXISTS (
           SELECT 1 FROM customers.customers c
            WHERE c.merchant_id = v_merchant AND c.id = v_application.customer_id AND c.branch_id = v_actor_branch)
         OR NOT EXISTS (SELECT 1 FROM tenancy.branches b WHERE b.id = v_actor_branch AND b.status = 'active'))) THEN
    RETURN QUERY SELECT * FROM loans.application_result('not_found', NULL);
    RETURN;
  END IF;
  IF p_decision NOT IN ('approved', 'rejected') OR char_length(btrim(coalesce(p_reason, ''))) NOT BETWEEN 1 AND 300 THEN
    RETURN QUERY SELECT * FROM loans.application_result('invalid', NULL);
    RETURN;
  END IF;
  IF v_application.status <> 'submitted' THEN
    RETURN QUERY SELECT * FROM loans.application_result('invalid_status', NULL);
    RETURN;
  END IF;
  -- Nobody approves or rejects what they submitted, the owner included.
  IF v_application.submitted_by_membership_id = v_actor THEN
    RETURN QUERY SELECT * FROM loans.application_result('self_decision', NULL);
    RETURN;
  END IF;
  IF p_decision = 'approved' AND NOT EXISTS (
       SELECT 1 FROM customers.customers c WHERE c.id = v_application.customer_id AND c.status = 'active') THEN
    RETURN QUERY SELECT * FROM loans.application_result('customer_inactive', NULL);
    RETURN;
  END IF;
  UPDATE loans.applications a
     SET status = p_decision, decided_by_membership_id = v_actor, decided_at = now(),
         decision_reason = btrim(p_reason)
   WHERE a.id = v_application.id;
  -- One literal action per branch: each event has a writer the guard can name.
  IF p_decision = 'approved' THEN
    INSERT INTO audit.audit_events
      (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
       ip, user_agent, request_id, summary)
    VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'loans.application_approved', 'loan_application',
            v_application.id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
            jsonb_build_object('customerId', v_application.customer_id::text,
                               'principalMinor', v_application.principal_minor::text, 'reason', btrim(p_reason)));
  ELSE
    INSERT INTO audit.audit_events
      (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
       ip, user_agent, request_id, summary)
    VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'loans.application_rejected', 'loan_application',
            v_application.id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
            jsonb_build_object('customerId', v_application.customer_id::text,
                               'principalMinor', v_application.principal_minor::text, 'reason', btrim(p_reason)));
  END IF;
  RETURN QUERY SELECT * FROM loans.application_result('ok', v_application.id);
END
$function$;
REVOKE ALL ON FUNCTION loans.decide_application(uuid, uuid, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION loans.decide_application(uuid, uuid, text, text, text, text, text) TO alphakolect_app;

-- Withdraw a waiting application, saying why: merchant.loans.apply. Outcomes: 'ok', 'forbidden', 'not_found', 'invalid',
-- 'invalid_status'.
CREATE FUNCTION loans.cancel_application(p_session_id uuid, p_application_id uuid, p_reason text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, id uuid, customer_id uuid, product_id uuid, product_name text, interest_rate_bp integer, frequency text, installments integer, charge_minor bigint, principal_minor bigint, interest_minor bigint, total_minor bigint, purpose text, status text, submitted_by_membership_id uuid, decided_by_membership_id uuid, decided_at timestamp with time zone, decision_reason text, created_at timestamp with time zone)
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
  v_application loans.applications%ROWTYPE;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id, v.branch_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role, v_actor_branch
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT * FROM loans.application_result('forbidden', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_application FROM loans.applications a WHERE a.id = p_application_id AND a.merchant_id = v_merchant;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM tenancy.lock_branches(ARRAY[v_actor_branch], NULL);
  PERFORM 1 FROM customers.customers c WHERE c.id = v_application.customer_id FOR SHARE;
  PERFORM 1 FROM loans.applications a WHERE a.id = v_application.id FOR NO KEY UPDATE;
  IF tenancy.assert_authority(p_session_id, 'merchant.loans.apply') <> 'ok' THEN
    RETURN QUERY SELECT * FROM loans.application_result('forbidden', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_application FROM loans.applications a WHERE a.id = v_application.id;
  IF v_application.id IS NULL OR (v_actor_branch IS NOT NULL AND (NOT EXISTS (
           SELECT 1 FROM customers.customers c
            WHERE c.merchant_id = v_merchant AND c.id = v_application.customer_id AND c.branch_id = v_actor_branch)
         OR NOT EXISTS (SELECT 1 FROM tenancy.branches b WHERE b.id = v_actor_branch AND b.status = 'active'))) THEN
    RETURN QUERY SELECT * FROM loans.application_result('not_found', NULL);
    RETURN;
  END IF;
  IF char_length(btrim(coalesce(p_reason, ''))) NOT BETWEEN 1 AND 300 THEN
    RETURN QUERY SELECT * FROM loans.application_result('invalid', NULL);
    RETURN;
  END IF;
  IF v_application.status <> 'submitted' THEN
    RETURN QUERY SELECT * FROM loans.application_result('invalid_status', NULL);
    RETURN;
  END IF;
  UPDATE loans.applications a
     SET status = 'cancelled', decided_by_membership_id = v_actor, decided_at = now(), decision_reason = btrim(p_reason)
   WHERE a.id = v_application.id;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'loans.application_cancelled', 'loan_application', v_application.id::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id, jsonb_build_object('customerId', v_application.customer_id::text, 'principalMinor', v_application.principal_minor::text, 'reason', btrim(p_reason)));
  RETURN QUERY SELECT * FROM loans.application_result('ok', v_application.id);
END
$function$;
REVOKE ALL ON FUNCTION loans.cancel_application(uuid, uuid, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION loans.cancel_application(uuid, uuid, text, text, text, text) TO alphakolect_app;

-- The business's loan products, oldest first; or one of them; filtered by status.
CREATE FUNCTION loans.list_products(p_session_id uuid, p_product_id uuid DEFAULT NULL::uuid, p_status text DEFAULT NULL::text)
 RETURNS TABLE(id uuid, name text, interest_rate_bp integer, frequency text, installments integer, charge_minor bigint, min_principal_minor bigint, max_principal_minor bigint, status text, created_at timestamp with time zone, updated_at timestamp with time zone, archived_at timestamp with time zone)
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT p.id, p.name, p.interest_rate_bp, p.frequency, p.installments, p.charge_minor, p.min_principal_minor,
         p.max_principal_minor, p.status, p.created_at, p.updated_at, p.archived_at
    FROM identity.session_authority(p_session_id) s
    JOIN loans.products p ON p.merchant_id = s.merchant_id
   WHERE s.audience = 'merchant' AND 'merchant.loans.read' = ANY (s.permissions)
     AND (p_product_id IS NULL OR p.id = p_product_id)
     AND (p_status IS NULL OR p.status = p_status)
   ORDER BY p.created_at, p.id
   LIMIT 500;
$function$;
REVOKE ALL ON FUNCTION loans.list_products(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION loans.list_products(uuid, uuid, text) TO alphakolect_app;

-- A page of the business's applications, oldest first by (created_at, id), or one of them; a restricted staff member sees
-- their branch's customers' only. One row more tells whether another follows.
CREATE FUNCTION loans.list_applications(p_session_id uuid, p_application_id uuid DEFAULT NULL::uuid, p_customer_id uuid DEFAULT NULL::uuid, p_status text DEFAULT NULL::text, p_limit integer DEFAULT NULL::integer, p_after_created_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(id uuid, customer_id uuid, product_id uuid, product_name text, interest_rate_bp integer, frequency text, installments integer, charge_minor bigint, principal_minor bigint, interest_minor bigint, total_minor bigint, purpose text, status text, submitted_by_membership_id uuid, decided_by_membership_id uuid, decided_at timestamp with time zone, decision_reason text, created_at timestamp with time zone)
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
  SELECT a.id, a.customer_id, a.product_id, a.product_name, a.interest_rate_bp, a.frequency, a.installments, a.charge_minor,
         a.principal_minor, a.interest_minor, a.total_minor, a.purpose, a.status, a.submitted_by_membership_id,
         a.decided_by_membership_id, a.decided_at, a.decision_reason, a.created_at
    FROM identity.session_authority(p_session_id) s
    JOIN loans.applications a ON a.merchant_id = s.merchant_id
    JOIN customers.customers c ON c.merchant_id = s.merchant_id AND c.id = a.customer_id
   WHERE s.audience = 'merchant' AND 'merchant.loans.read' = ANY (s.permissions)
     AND (s.branch_id IS NULL OR (c.branch_id = s.branch_id AND s.branch_status = 'active'))
     AND (p_application_id IS NULL OR a.id = p_application_id)
     AND (p_customer_id IS NULL OR a.customer_id = p_customer_id)
     AND (p_status IS NULL OR a.status = p_status)
     AND (p_after_id IS NULL OR (a.created_at, a.id) > (p_after_created_at, p_after_id))
   ORDER BY a.created_at, a.id
   LIMIT coalesce(p_limit, 100) + 1;
END
$function$;
REVOKE ALL ON FUNCTION loans.list_applications(uuid, uuid, uuid, text, integer, timestamp with time zone, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION loans.list_applications(uuid, uuid, uuid, text, integer, timestamp with time zone, uuid) TO alphakolect_app;

-- One application's repayment schedule, under the same reach as the list.
CREATE FUNCTION loans.application_schedule(p_session_id uuid, p_application_id uuid)
 RETURNS TABLE(number integer, principal_minor bigint, interest_minor bigint, amount_minor bigint)
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT i.number, i.principal_minor, i.interest_minor, i.amount_minor
    FROM identity.session_authority(p_session_id) s
    JOIN loans.applications a ON a.merchant_id = s.merchant_id AND a.id = p_application_id
    JOIN customers.customers c ON c.merchant_id = s.merchant_id AND c.id = a.customer_id
    JOIN loans.application_installments i ON i.merchant_id = s.merchant_id AND i.application_id = a.id
   WHERE s.audience = 'merchant' AND 'merchant.loans.read' = ANY (s.permissions)
     AND (s.branch_id IS NULL OR (c.branch_id = s.branch_id AND s.branch_status = 'active'))
   ORDER BY i.number;
$function$;
REVOKE ALL ON FUNCTION loans.application_schedule(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION loans.application_schedule(uuid, uuid) TO alphakolect_app;

-- The branch of an application's customer, for the API's branch check.
CREATE FUNCTION loans.application_branch(p_session_id uuid, p_application_id uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT c.branch_id
    FROM identity.session_authority(p_session_id) s
    JOIN loans.applications a ON a.merchant_id = s.merchant_id AND a.id = p_application_id
    JOIN customers.customers c ON c.merchant_id = s.merchant_id AND c.id = a.customer_id
   WHERE s.audience = 'merchant';
$function$;
REVOKE ALL ON FUNCTION loans.application_branch(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION loans.application_branch(uuid, uuid) TO alphakolect_app;
