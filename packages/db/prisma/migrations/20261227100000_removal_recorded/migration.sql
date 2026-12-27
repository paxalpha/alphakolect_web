-- A removal is not final until the record of it outside this server is written (off-machine store), and a restore never
-- shows removed details again. removal_recorded_at says which: empty until the operator's script, having had the
-- store confirm the write, marks it. No application role can set it.

ALTER TABLE customers.customers ADD COLUMN removal_recorded_at timestamptz;

-- Marks those of the given customers who are removed and not yet marked, and says how many it marked. Operator only.
CREATE FUNCTION customers.mark_removals_recorded(p_ids uuid[], p_recorded_at timestamptz)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_row record;
  v_marked integer := 0;
BEGIN
  IF p_recorded_at IS NULL THEN
    RAISE EXCEPTION 'the time of the record is required' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- Held one by one in id order, so that two runs cannot block each other.
  FOR v_row IN SELECT c.id FROM customers.customers c WHERE c.id = ANY (p_ids) ORDER BY c.id LOOP
    PERFORM 1 FROM customers.customers c WHERE c.id = v_row.id FOR NO KEY UPDATE;
  END LOOP;
  UPDATE customers.customers c SET removal_recorded_at = p_recorded_at
   WHERE c.id = ANY (p_ids) AND c.status = 'anonymised' AND c.removal_recorded_at IS NULL;
  GET DIAGNOSTICS v_marked = ROW_COUNT;
  RETURN v_marked;
END
$function$;
REVOKE ALL ON FUNCTION customers.mark_removals_recorded(uuid[], timestamptz) FROM PUBLIC;

-- When the removal of one customer's details was recorded outside this server; empty while it is not. Read by those
-- who may read the customer, or remove them.
CREATE FUNCTION customers.removal_recorded(p_session_id uuid, p_customer_id uuid)
 RETURNS timestamptz
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT c.removal_recorded_at
    FROM identity.session_authority(p_session_id) s
    JOIN customers.customers c ON c.merchant_id = s.merchant_id
   WHERE s.audience = 'merchant' AND c.id = p_customer_id
     AND ('merchant.customers.read' = ANY (s.permissions) OR 'merchant.customers.anonymise' = ANY (s.permissions))
     AND (s.branch_id IS NULL OR (c.branch_id = s.branch_id AND s.branch_status = 'active'));
$function$;
REVOKE ALL ON FUNCTION customers.removal_recorded(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION customers.removal_recorded(uuid, uuid) TO alphakolect_app;

-- customers.repeat_anonymisation, as of 20261226130000, with two changes. Money still held or owed no longer keeps the
-- details: they and the typed words are removed, the balances, collections and journal stay as they are, and the answer
-- is 'money_left' on every run while anything is held, owed or waiting, so a person is told; 'already' only when nothing
-- is. For a customer removed before, typed words left behind are cleared too.
CREATE OR REPLACE FUNCTION customers.repeat_anonymisation(p_customer_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_customer customers.customers%ROWTYPE;
  v_accounts uuid[];
  v_request record;
  v_was_removed boolean;
  v_money_left boolean;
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
  v_was_removed := v_customer.status = 'anonymised';
  v_money_left := EXISTS (SELECT 1 FROM ledger.balance_projection p
                           WHERE p.account_id = ANY (v_accounts) AND p.balance_minor <> 0)
     OR EXISTS (SELECT 1 FROM savings.collections x
                 WHERE x.merchant_id = v_customer.merchant_id AND x.customer_id = v_customer.id
                   AND x.status = 'recorded');
  IF NOT v_was_removed THEN
    UPDATE customers.customers c
       SET full_name = 'Removed customer', phone = NULL, email = NULL, address = NULL, nickname = NULL,
           identity_id = NULL, status = 'anonymised', deactivated_at = NULL, anonymised_at = now(), updated_at = now()
     WHERE c.id = v_customer.id;
  END IF;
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
  IF NOT v_was_removed THEN
    INSERT INTO audit.audit_events (merchant_id, action, target_type, target_id, outcome, request_id, summary)
    VALUES (v_customer.merchant_id, 'customer.anonymisation_repeated', 'customer', v_customer.id::text, 'success',
            'recovery', '{}');
  END IF;
  -- Money owed never passes quietly: said every time while it is left, however long ago the details went.
  RETURN CASE WHEN v_money_left THEN 'money_left' WHEN v_was_removed THEN 'already' ELSE 'removed' END;
END
$function$;
