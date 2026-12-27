-- Both removal functions as of 20261226130100, with what was written about a default removed too (20261226001600, 20261226120200).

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
    RETURN QUERY SELECT * FROM customers.customer_result('collections_waiting', NULL);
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
  -- And why a loan of theirs was cancelled.
  FOR v_request IN SELECT l.id FROM loans.loans l
                    WHERE l.merchant_id = v_merchant AND l.customer_id = v_customer.id
                      AND (l.cancel_reason IS NOT NULL)
                    ORDER BY l.id LOOP
    PERFORM 1 FROM loans.loans l WHERE l.id = v_request.id FOR NO KEY UPDATE;
  END LOOP;
  UPDATE loans.loans l SET cancel_reason = 'Removed with the customer''s details'
   WHERE l.merchant_id = v_merchant AND l.customer_id = v_customer.id AND l.cancel_reason IS NOT NULL;
  -- And what was written when a loan of theirs was marked defaulted or had that mark taken back.
  FOR v_request IN SELECT l.id FROM loans.loans l
                    WHERE l.merchant_id = v_merchant AND l.customer_id = v_customer.id
                      AND (l.default_reason IS NOT NULL OR l.default_correction_reason IS NOT NULL)
                    ORDER BY l.id LOOP
    PERFORM 1 FROM loans.loans l WHERE l.id = v_request.id FOR NO KEY UPDATE;
  END LOOP;
  UPDATE loans.loans l SET default_reason = 'Removed with the customer''s details'
   WHERE l.merchant_id = v_merchant AND l.customer_id = v_customer.id AND l.default_reason IS NOT NULL;
  UPDATE loans.loans l SET default_correction_reason = 'Removed with the customer''s details'
   WHERE l.merchant_id = v_merchant AND l.customer_id = v_customer.id AND l.default_correction_reason IS NOT NULL;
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
  -- And why a loan of theirs was cancelled.
  FOR v_request IN SELECT l.id FROM loans.loans l
                    WHERE l.merchant_id = v_customer.merchant_id AND l.customer_id = v_customer.id
                      AND (l.cancel_reason IS NOT NULL)
                    ORDER BY l.id LOOP
    PERFORM 1 FROM loans.loans l WHERE l.id = v_request.id FOR NO KEY UPDATE;
  END LOOP;
  UPDATE loans.loans l SET cancel_reason = 'Removed with the customer''s details'
   WHERE l.merchant_id = v_customer.merchant_id AND l.customer_id = v_customer.id AND l.cancel_reason IS NOT NULL;
  -- And what was written when a loan of theirs was marked defaulted or had that mark taken back.
  FOR v_request IN SELECT l.id FROM loans.loans l
                    WHERE l.merchant_id = v_customer.merchant_id AND l.customer_id = v_customer.id
                      AND (l.default_reason IS NOT NULL OR l.default_correction_reason IS NOT NULL)
                    ORDER BY l.id LOOP
    PERFORM 1 FROM loans.loans l WHERE l.id = v_request.id FOR NO KEY UPDATE;
  END LOOP;
  UPDATE loans.loans l SET default_reason = 'Removed with the customer''s details'
   WHERE l.merchant_id = v_customer.merchant_id AND l.customer_id = v_customer.id AND l.default_reason IS NOT NULL;
  UPDATE loans.loans l SET default_correction_reason = 'Removed with the customer''s details'
   WHERE l.merchant_id = v_customer.merchant_id AND l.customer_id = v_customer.id AND l.default_correction_reason IS NOT NULL;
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
