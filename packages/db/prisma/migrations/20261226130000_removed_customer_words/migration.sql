-- Words typed about a customer must not outlive the removal of their details. The activity record and the journal are
-- never cleared, so they now carry fixed words only; the typed reason stays on the collection or the application, where
-- both removal functions clear it, and a cancellation or decision made after a removal does not keep it at all.


CREATE OR REPLACE FUNCTION savings.cancel_collection(p_session_id uuid, p_collection_id uuid, p_reason text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, id uuid, customer_id uuid, agent_membership_id uuid, package_id uuid, amount_minor bigint, days integer, collected_on date, status text, remittance_id uuid, cycle_id uuid, fee_minor bigint, created_at timestamp with time zone, approved_at timestamp with time zone, cancelled_at timestamp with time zone, cancel_reason text)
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
  v_ledger uuid;
  v_accounts uuid[];
  v_collection savings.collections%ROWTYPE;
  v_post record;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id, v.branch_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role, v_actor_branch
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT * FROM savings.collection_result('forbidden', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_collection FROM savings.collections c WHERE c.id = p_collection_id AND c.merchant_id = v_merchant;
  SELECT l.id INTO v_ledger FROM ledger.ledgers l WHERE l.merchant_id = v_merchant;
  SELECT array_agg(a.id ORDER BY a.id) INTO v_accounts
    FROM ledger.accounts a
   WHERE a.ledger_id = v_ledger
     AND ((a.code = '1210' AND a.subject_type = 'agent' AND a.subject_id = v_collection.agent_membership_id)
          OR (a.code = '2190' AND a.subject_type IS NULL));
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM tenancy.lock_branches(ARRAY[v_actor_branch], NULL);
  PERFORM ledger.lock_projections(NULL, v_accounts);
  -- The customer, so that a removal of their details either waits for this or is already seen.
  PERFORM 1 FROM customers.customers c WHERE c.id = v_collection.customer_id FOR SHARE;
  PERFORM 1 FROM savings.collections c WHERE c.id = v_collection.id FOR NO KEY UPDATE;
  IF tenancy.assert_authority(p_session_id, 'merchant.remittances.approve') <> 'ok' THEN
    RETURN QUERY SELECT * FROM savings.collection_result('forbidden', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_collection FROM savings.collections c WHERE c.id = v_collection.id;
  IF v_collection.id IS NULL
     OR (v_actor_branch IS NOT NULL AND (NOT EXISTS (
           SELECT 1 FROM customers.customers c
            WHERE c.merchant_id = v_merchant AND c.id = v_collection.customer_id AND c.branch_id = v_actor_branch)
         OR NOT EXISTS (SELECT 1 FROM tenancy.branches b WHERE b.id = v_actor_branch AND b.status = 'active'))) THEN
    RETURN QUERY SELECT * FROM savings.collection_result('not_found', NULL);
    RETURN;
  END IF;
  IF char_length(coalesce(btrim(p_reason), '')) NOT BETWEEN 1 AND 300 THEN
    RETURN QUERY SELECT * FROM savings.collection_result('invalid', NULL);
    RETURN;
  END IF;
  IF v_collection.status <> 'recorded' THEN
    RETURN QUERY SELECT * FROM savings.collection_result('invalid_status', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_post
    FROM ledger.post_reversal_locked(v_ledger, v_collection.recorded_entry_id,
                              'savings.collection.' || v_collection.id::text || '.cancelled', util.wat_date(),
                              'Collection cancelled', v_actor_identity, v_actor);
  IF v_post.outcome IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'savings: the cancellation of % was not posted (%)', v_collection.id, v_post.outcome;
  END IF;
  UPDATE savings.collections c
     SET status = 'cancelled', cancelled_at = now(), cancelled_by_membership_id = v_actor,
         cancel_reason = CASE WHEN EXISTS (SELECT 1 FROM customers.customers c
                                            WHERE c.id = v_collection.customer_id AND c.status = 'anonymised')
                              THEN 'Removed with the customer''s details' ELSE btrim(p_reason) END, cancel_entry_id = v_post.entry_id
   WHERE c.id = v_collection.id;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'savings.collection_cancelled', 'savings_collection',
          v_collection.id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('customerId', v_collection.customer_id::text,
                             'amountMinor', v_collection.amount_minor::text));
  RETURN QUERY SELECT * FROM savings.collection_result('ok', v_collection.id);
END
$function$;

CREATE OR REPLACE FUNCTION loans.decide_application(p_session_id uuid, p_application_id uuid, p_decision text, p_reason text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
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
         decision_reason = CASE WHEN EXISTS (SELECT 1 FROM customers.customers c
                                            WHERE c.id = v_application.customer_id AND c.status = 'anonymised')
                                THEN 'Removed with the customer''s details' ELSE btrim(p_reason) END
   WHERE a.id = v_application.id;
  -- One literal action per branch: each event has a writer the guard can name.
  IF p_decision = 'approved' THEN
    INSERT INTO audit.audit_events
      (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
       ip, user_agent, request_id, summary)
    VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'loans.application_approved', 'loan_application',
            v_application.id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
            jsonb_build_object('customerId', v_application.customer_id::text,
                               'principalMinor', v_application.principal_minor::text));
  ELSE
    INSERT INTO audit.audit_events
      (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
       ip, user_agent, request_id, summary)
    VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'loans.application_rejected', 'loan_application',
            v_application.id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
            jsonb_build_object('customerId', v_application.customer_id::text,
                               'principalMinor', v_application.principal_minor::text));
  END IF;
  RETURN QUERY SELECT * FROM loans.application_result('ok', v_application.id);
END
$function$;

CREATE OR REPLACE FUNCTION loans.cancel_application(p_session_id uuid, p_application_id uuid, p_reason text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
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
     SET status = 'cancelled', decided_by_membership_id = v_actor, decided_at = now(), decision_reason = CASE WHEN EXISTS (SELECT 1 FROM customers.customers c
                                            WHERE c.id = v_application.customer_id AND c.status = 'anonymised')
                                THEN 'Removed with the customer''s details' ELSE btrim(p_reason) END
   WHERE a.id = v_application.id;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'loans.application_cancelled', 'loan_application', v_application.id::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id, jsonb_build_object('customerId', v_application.customer_id::text, 'principalMinor', v_application.principal_minor::text));
  RETURN QUERY SELECT * FROM loans.application_result('ok', v_application.id);
END
$function$;

CREATE OR REPLACE FUNCTION investments.decide_application(p_session_id uuid, p_application_id uuid, p_decision text, p_reason text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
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
         decision_reason = CASE WHEN EXISTS (SELECT 1 FROM customers.customers c
                                            WHERE c.id = v_application.customer_id AND c.status = 'anonymised')
                                THEN 'Removed with the customer''s details' ELSE btrim(p_reason) END
   WHERE a.id = v_application.id;
  -- One literal action per branch: each event has a writer the guard can name.
  IF p_decision = 'approved' THEN
    INSERT INTO audit.audit_events
      (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
       ip, user_agent, request_id, summary)
    VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'investments.application_approved', 'investment_application',
            v_application.id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
            jsonb_build_object('customerId', v_application.customer_id::text,
                               'principalMinor', v_application.principal_minor::text));
  ELSE
    INSERT INTO audit.audit_events
      (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
       ip, user_agent, request_id, summary)
    VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'investments.application_rejected', 'investment_application',
            v_application.id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
            jsonb_build_object('customerId', v_application.customer_id::text,
                               'principalMinor', v_application.principal_minor::text));
  END IF;
  RETURN QUERY SELECT * FROM investments.application_result('ok', v_application.id);
END
$function$;

CREATE OR REPLACE FUNCTION investments.cancel_application(p_session_id uuid, p_application_id uuid, p_reason text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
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
     SET status = 'cancelled', decided_by_membership_id = v_actor, decided_at = now(), decision_reason = CASE WHEN EXISTS (SELECT 1 FROM customers.customers c
                                            WHERE c.id = v_application.customer_id AND c.status = 'anonymised')
                                THEN 'Removed with the customer''s details' ELSE btrim(p_reason) END
   WHERE a.id = v_application.id;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'investments.application_cancelled', 'investment_application', v_application.id::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id, jsonb_build_object('customerId', v_application.customer_id::text, 'principalMinor', v_application.principal_minor::text));
  RETURN QUERY SELECT * FROM investments.application_result('ok', v_application.id);
END
$function$;

CREATE OR REPLACE FUNCTION customers.anonymise_customer(p_session_id uuid, p_customer_id uuid, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, id uuid, branch_id uuid, full_name text, phone text, email text, address text, nickname text, status text, agent_membership_id uuid, app_access boolean, created_at timestamp with time zone, updated_at timestamp with time zone, deactivated_at timestamp with time zone, anonymised_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_merchant uuid;
  v_actor uuid;
  v_actor_identity uuid;
  v_actor_role uuid;
  v_customer customers.customers%ROWTYPE;
  v_accounts uuid[];
  v_request record;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT * FROM customers.customer_result('forbidden', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_customer FROM customers.customers c WHERE c.id = p_customer_id AND c.merchant_id = v_merchant;
  SELECT array_agg(a.id ORDER BY a.id) INTO v_accounts
    FROM ledger.accounts a
   WHERE a.merchant_id = v_merchant AND a.subject_type = 'customer' AND a.subject_id = v_customer.id;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  -- Requests about the customer, held in the lock order: they are confirmed, or cleared, not both.
  FOR v_request IN SELECT r.id FROM tenancy.confirmation_requests r
                    WHERE r.merchant_id = v_merchant AND r.about_customer_id = v_customer.id ORDER BY r.id LOOP
    PERFORM 1 FROM tenancy.confirmation_requests r WHERE r.id = v_request.id FOR NO KEY UPDATE;
  END LOOP;
  PERFORM ledger.lock_projections(v_accounts, NULL);
  PERFORM 1 FROM customers.customers c WHERE c.id = v_customer.id FOR NO KEY UPDATE;
  IF tenancy.assert_authority(p_session_id, 'merchant.customers.anonymise') <> 'ok' THEN
    RETURN QUERY SELECT * FROM customers.customer_result('forbidden', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_customer FROM customers.customers c WHERE c.id = v_customer.id;
  IF v_customer.id IS NULL THEN
    RETURN QUERY SELECT * FROM customers.customer_result('not_found', NULL);
    RETURN;
  END IF;
  IF v_customer.status = 'anonymised' THEN
    RETURN QUERY SELECT * FROM customers.customer_result('invalid_status', NULL);
    RETURN;
  END IF;
  -- Nothing left with the business: no savings to pay out, no loan still owed (Q9).
  IF EXISTS (SELECT 1 FROM ledger.balance_projection p WHERE p.account_id = ANY (v_accounts) AND p.balance_minor <> 0)
  THEN
    RETURN QUERY SELECT * FROM customers.customer_result('balance_not_zero', NULL);
    RETURN;
  END IF;
  -- [D] Nor cash an agent holds for them, which is on no balance until approved and could then never be. Asked with
  -- the customer held: a collection being recorded is either seen here or refused for the removed customer.
  IF EXISTS (SELECT 1 FROM savings.collections x
              WHERE x.merchant_id = v_merchant AND x.customer_id = v_customer.id AND x.status = 'recorded') THEN
    RETURN QUERY SELECT * FROM customers.customer_result('balance_not_zero', NULL);
    RETURN;
  END IF;
  -- Irreversible: the details and the sign-in go; the record, its ids and every money row stay (BR-11.1). Its
  -- sessions fail validation from now on (P7-8).
  UPDATE customers.customers c
     SET full_name = 'Removed customer', phone = NULL, email = NULL, address = NULL, nickname = NULL,
         identity_id = NULL, status = 'anonymised', deactivated_at = NULL, anonymised_at = now(), updated_at = now()
   WHERE c.id = v_customer.id;
  UPDATE customers.assignments a SET ended_at = now(), ended_by_membership_id = v_actor
   WHERE a.customer_id = v_customer.id AND a.ended_at IS NULL;
  UPDATE customers.app_invitations a SET revoked_at = now()
   WHERE a.customer_id = v_customer.id AND a.accepted_at IS NULL AND a.revoked_at IS NULL;
  -- The owner's words about the customer go too; the amounts, who and when stay with the entries.
  UPDATE savings.opening_balances o SET reason = NULL, reversal_reason = NULL
   WHERE o.customer_id = v_customer.id;
  -- And the reasons of requests about them. A waiting one could never be confirmed for a removed customer.
  UPDATE tenancy.confirmation_requests r
     SET reason = 'Removed with the customer''s details',
         status = CASE WHEN r.status = 'waiting' THEN 'stale' ELSE r.status END,
         decided_at = coalesce(r.decided_at, now())
   WHERE r.merchant_id = v_merchant AND r.about_customer_id = v_customer.id;
  -- And what was typed on their collections and applications. Rows are held in the lock order first.
  FOR v_request IN SELECT x.id FROM savings.collections x
                    WHERE x.merchant_id = v_merchant AND x.customer_id = v_customer.id
                      AND (x.cancel_reason IS NOT NULL)
                    ORDER BY x.id LOOP
    PERFORM 1 FROM savings.collections x WHERE x.id = v_request.id FOR NO KEY UPDATE;
  END LOOP;
  FOR v_request IN SELECT x.id FROM loans.applications x
                    WHERE x.merchant_id = v_merchant AND x.customer_id = v_customer.id
                      AND (x.decision_reason IS NOT NULL OR x.purpose IS NOT NULL)
                    ORDER BY x.id LOOP
    PERFORM 1 FROM loans.applications x WHERE x.id = v_request.id FOR NO KEY UPDATE;
  END LOOP;
  FOR v_request IN SELECT x.id FROM investments.applications x
                    WHERE x.merchant_id = v_merchant AND x.customer_id = v_customer.id
                      AND (x.decision_reason IS NOT NULL OR x.purpose IS NOT NULL)
                    ORDER BY x.id LOOP
    PERFORM 1 FROM investments.applications x WHERE x.id = v_request.id FOR NO KEY UPDATE;
  END LOOP;
  UPDATE savings.collections x SET cancel_reason = 'Removed with the customer''s details'
   WHERE x.merchant_id = v_merchant AND x.customer_id = v_customer.id AND x.cancel_reason IS NOT NULL;
  UPDATE loans.applications x
     SET purpose = NULL, decision_reason = CASE WHEN x.decision_reason IS NOT NULL THEN 'Removed with the customer''s details' END
   WHERE x.merchant_id = v_merchant AND x.customer_id = v_customer.id
     AND (x.decision_reason IS NOT NULL OR x.purpose IS NOT NULL);
  UPDATE investments.applications x
     SET purpose = NULL, decision_reason = CASE WHEN x.decision_reason IS NOT NULL THEN 'Removed with the customer''s details' END
   WHERE x.merchant_id = v_merchant AND x.customer_id = v_customer.id
     AND (x.decision_reason IS NOT NULL OR x.purpose IS NOT NULL);
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'customer.anonymised', 'customer', v_customer.id::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id, '{}');
  RETURN QUERY SELECT * FROM customers.customer_result('ok', v_customer.id);
END
$function$;

CREATE OR REPLACE FUNCTION customers.repeat_anonymisation(p_customer_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_customer customers.customers%ROWTYPE;
  v_accounts uuid[];
  v_request record;
BEGIN
  SELECT * INTO v_customer FROM customers.customers c WHERE c.id = p_customer_id;
  -- The order of customers.anonymise_customer: the balances held, then the customer.
  SELECT array_agg(a.id ORDER BY a.id) INTO v_accounts FROM ledger.accounts a
   WHERE a.merchant_id = v_customer.merchant_id AND a.subject_type = 'customer' AND a.subject_id = v_customer.id;
  -- Requests about the customer come first, as customers.anonymise_customer takes them.
  FOR v_request IN SELECT r.id FROM tenancy.confirmation_requests r
                    WHERE r.merchant_id = v_customer.merchant_id AND r.about_customer_id = v_customer.id
                    ORDER BY r.id LOOP
    PERFORM 1 FROM tenancy.confirmation_requests r WHERE r.id = v_request.id FOR NO KEY UPDATE;
  END LOOP;
  PERFORM ledger.lock_projections(v_accounts, NULL);
  PERFORM 1 FROM customers.customers c WHERE c.id = v_customer.id FOR NO KEY UPDATE;
  SELECT * INTO v_customer FROM customers.customers c WHERE c.id = v_customer.id;
  IF v_customer.id IS NULL THEN
    RETURN 'not_found';
  END IF;
  IF v_customer.status = 'anonymised' THEN
    RETURN 'already';
  END IF;
  IF EXISTS (SELECT 1 FROM ledger.balance_projection p WHERE p.account_id = ANY (v_accounts) AND p.balance_minor <> 0)
     OR EXISTS (SELECT 1 FROM savings.collections x
              WHERE x.merchant_id = v_customer.merchant_id AND x.customer_id = v_customer.id AND x.status = 'recorded') THEN
    RETURN 'money_left';
  END IF;
  UPDATE customers.customers c
     SET full_name = 'Removed customer', phone = NULL, email = NULL, address = NULL, nickname = NULL,
         identity_id = NULL, status = 'anonymised', deactivated_at = NULL, anonymised_at = now(), updated_at = now()
   WHERE c.id = v_customer.id;
  UPDATE customers.assignments a SET ended_at = now() WHERE a.customer_id = v_customer.id AND a.ended_at IS NULL;
  UPDATE customers.app_invitations a SET revoked_at = now()
   WHERE a.customer_id = v_customer.id AND a.accepted_at IS NULL AND a.revoked_at IS NULL;
  UPDATE savings.opening_balances o SET reason = NULL, reversal_reason = NULL WHERE o.customer_id = v_customer.id;
  UPDATE tenancy.confirmation_requests r
     SET reason = 'Removed with the customer''s details',
         status = CASE WHEN r.status = 'waiting' THEN 'stale' ELSE r.status END,
         decided_at = coalesce(r.decided_at, now())
   WHERE r.merchant_id = v_customer.merchant_id AND r.about_customer_id = v_customer.id;
  -- And what was typed on their collections and applications. Rows are held in the lock order first.
  FOR v_request IN SELECT x.id FROM savings.collections x
                    WHERE x.merchant_id = v_customer.merchant_id AND x.customer_id = v_customer.id
                      AND (x.cancel_reason IS NOT NULL)
                    ORDER BY x.id LOOP
    PERFORM 1 FROM savings.collections x WHERE x.id = v_request.id FOR NO KEY UPDATE;
  END LOOP;
  FOR v_request IN SELECT x.id FROM loans.applications x
                    WHERE x.merchant_id = v_customer.merchant_id AND x.customer_id = v_customer.id
                      AND (x.decision_reason IS NOT NULL OR x.purpose IS NOT NULL)
                    ORDER BY x.id LOOP
    PERFORM 1 FROM loans.applications x WHERE x.id = v_request.id FOR NO KEY UPDATE;
  END LOOP;
  FOR v_request IN SELECT x.id FROM investments.applications x
                    WHERE x.merchant_id = v_customer.merchant_id AND x.customer_id = v_customer.id
                      AND (x.decision_reason IS NOT NULL OR x.purpose IS NOT NULL)
                    ORDER BY x.id LOOP
    PERFORM 1 FROM investments.applications x WHERE x.id = v_request.id FOR NO KEY UPDATE;
  END LOOP;
  UPDATE savings.collections x SET cancel_reason = 'Removed with the customer''s details'
   WHERE x.merchant_id = v_customer.merchant_id AND x.customer_id = v_customer.id AND x.cancel_reason IS NOT NULL;
  UPDATE loans.applications x
     SET purpose = NULL, decision_reason = CASE WHEN x.decision_reason IS NOT NULL THEN 'Removed with the customer''s details' END
   WHERE x.merchant_id = v_customer.merchant_id AND x.customer_id = v_customer.id
     AND (x.decision_reason IS NOT NULL OR x.purpose IS NOT NULL);
  UPDATE investments.applications x
     SET purpose = NULL, decision_reason = CASE WHEN x.decision_reason IS NOT NULL THEN 'Removed with the customer''s details' END
   WHERE x.merchant_id = v_customer.merchant_id AND x.customer_id = v_customer.id
     AND (x.decision_reason IS NOT NULL OR x.purpose IS NOT NULL);
  INSERT INTO audit.audit_events (merchant_id, action, target_type, target_id, outcome, request_id, summary)
  VALUES (v_customer.merchant_id, 'customer.anonymisation_repeated', 'customer', v_customer.id::text, 'success',
          'recovery', '{}');
  RETURN 'removed';
END
$function$;

-- Customers removed before now, and those in a restored older backup when it is upgraded: the typed words go too.
UPDATE savings.collections x SET cancel_reason = 'Removed with the customer''s details'
  FROM customers.customers c
 WHERE c.merchant_id = x.merchant_id AND c.id = x.customer_id AND c.status = 'anonymised' AND x.cancel_reason IS NOT NULL;

UPDATE loans.applications a
   SET purpose = NULL,
       decision_reason = CASE WHEN a.decision_reason IS NOT NULL THEN 'Removed with the customer''s details' END
  FROM customers.customers c
 WHERE c.merchant_id = a.merchant_id AND c.id = a.customer_id AND c.status = 'anonymised'
   AND (a.purpose IS NOT NULL OR a.decision_reason IS NOT NULL);

UPDATE investments.applications a
   SET purpose = NULL,
       decision_reason = CASE WHEN a.decision_reason IS NOT NULL THEN 'Removed with the customer''s details' END
  FROM customers.customers c
 WHERE c.merchant_id = a.merchant_id AND c.id = a.customer_id AND c.status = 'anonymised'
   AND (a.purpose IS NOT NULL OR a.decision_reason IS NOT NULL);
