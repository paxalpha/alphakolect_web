-- customers.repeat_anonymisation, as of 20261226120100, with the words about a defaulted loan removed too,
-- as customers.anonymise_customer does since 20261226001600.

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
  THEN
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
  -- And what was written when a loan of theirs was cancelled, marked defaulted or had that mark taken back.
  FOR v_request IN SELECT l.id FROM loans.loans l
                    WHERE l.merchant_id = v_customer.merchant_id AND l.customer_id = v_customer.id AND l.cancel_reason IS NOT NULL
                    ORDER BY l.id LOOP
    PERFORM 1 FROM loans.loans l WHERE l.id = v_request.id FOR NO KEY UPDATE;
  END LOOP;
  UPDATE loans.loans l SET cancel_reason = 'Removed with the customer''s details'
   WHERE l.merchant_id = v_customer.merchant_id AND l.customer_id = v_customer.id AND l.cancel_reason IS NOT NULL;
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
  INSERT INTO audit.audit_events (merchant_id, action, target_type, target_id, outcome, request_id, summary)
  VALUES (v_customer.merchant_id, 'customer.anonymisation_repeated', 'customer', v_customer.id::text, 'success',
          'recovery', '{}');
  RETURN 'removed';
END
$function$;
