-- BR-11.3 after a restore. A restore brings back personal details removed after the point restored to; they are removed
-- again while the application is still closed (infrastructure/server/recovery.sh complete), so nobody sees them again.
-- The effects are those of customers.anonymise_customer, with no person as the actor. No application role may run it.

INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('customer.anonymisation_repeated', 'success', 'atomic', 'A', '{}');

-- 'removed', 'already', 'not_found', or 'money_left' (something is still held for or owed by the customer: its owner
-- enters the money first, then removes the details in the application).
CREATE FUNCTION customers.repeat_anonymisation(p_customer_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_customer customers.customers%ROWTYPE;
  v_accounts uuid[];
BEGIN
  SELECT * INTO v_customer FROM customers.customers c WHERE c.id = p_customer_id;
  -- The order of customers.anonymise_customer: the balances held, then the customer.
  SELECT array_agg(a.id ORDER BY a.id) INTO v_accounts FROM ledger.accounts a
   WHERE a.merchant_id = v_customer.merchant_id AND a.subject_type = 'customer' AND a.subject_id = v_customer.id;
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
  INSERT INTO audit.audit_events (merchant_id, action, target_type, target_id, outcome, request_id, summary)
  VALUES (v_customer.merchant_id, 'customer.anonymisation_repeated', 'customer', v_customer.id::text, 'success',
          'recovery', '{}');
  RETURN 'removed';
END
$function$;

REVOKE ALL ON FUNCTION customers.repeat_anonymisation(uuid) FROM PUBLIC;
