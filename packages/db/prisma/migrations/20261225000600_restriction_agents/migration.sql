-- P10 slice 3: agents hold no permissions, so each of their two commands asks whether the business is restricted.
-- Each function is as it was, with that added. Forward-only; earlier migrations untouched.

CREATE OR REPLACE FUNCTION customers.agent_create_customer(p_session_id uuid, p_branch_id uuid, p_full_name text, p_phone text, p_email text DEFAULT NULL::text, p_address text DEFAULT NULL::text, p_nickname text DEFAULT NULL::text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, id uuid, branch_id uuid, full_name text, phone text, email text, address text, nickname text, status text, agent_membership_id uuid, app_access boolean, created_at timestamp with time zone, updated_at timestamp with time zone, deactivated_at timestamp with time zone, anonymised_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_branches uuid[];
  v_merchant uuid;
  v_actor uuid;
  v_actor_identity uuid;
  v_actor_branch uuid;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.branch_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_branch
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'agent' AND v.kind = 'agent';
  -- A restricted business's agents do nothing for it (BR-10.4).
  IF v_merchant IS NULL OR billing.is_restricted(v_merchant) THEN
    RETURN QUERY SELECT * FROM customers.customer_result('forbidden', NULL);
    RETURN;
  END IF;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  -- One array, built first: the branches are taken FOR SHARE in one sorted call.
  v_branches := ARRAY[p_branch_id, v_actor_branch];
  PERFORM tenancy.lock_branches(v_branches, NULL);
  -- The agent, again under its lock: active, of an active business. Agents serve every branch (P4).
  IF identity.active_membership(v_actor_identity, 'agent', v_actor) IS NULL THEN
    RETURN QUERY SELECT * FROM customers.customer_result('forbidden', NULL);
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM tenancy.branches b
                  WHERE b.merchant_id = v_merchant AND b.id = p_branch_id AND b.status = 'active')
     OR (v_actor_branch IS NOT NULL AND v_actor_branch <> p_branch_id) THEN
    RETURN QUERY SELECT * FROM customers.customer_result('invalid_branch', NULL);
    RETURN;
  END IF;
  RETURN QUERY
    SELECT r.*
      FROM customers.insert_customer_locked(v_merchant, p_branch_id, p_full_name, p_phone, p_email, p_address,
                                            p_nickname, v_actor, v_actor_identity, v_actor, 'agent', p_ip,
                                            p_user_agent, p_request_id) r;
END
$function$;

CREATE OR REPLACE FUNCTION savings.record_collection(p_session_id uuid, p_customer_id uuid, p_amount_minor bigint, p_idem_key text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, id uuid, customer_id uuid, agent_membership_id uuid, package_id uuid, amount_minor bigint, days integer, collected_on date, status text, remittance_id uuid, cycle_id uuid, fee_minor bigint, created_at timestamp with time zone, approved_at timestamp with time zone, cancelled_at timestamp with time zone, cancel_reason text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_merchant uuid;
  v_actor uuid;
  v_actor_identity uuid;
  v_ledger uuid;
  v_cash uuid;
  v_suspense uuid;
  v_accounts uuid[];
  v_customer customers.customers%ROWTYPE;
  v_enrolment savings.enrolments%ROWTYPE;
  v_package savings.packages%ROWTYPE;
  v_existing savings.collections%ROWTYPE;
  v_cycle_end date;
  v_days integer;
  v_id uuid;
  v_post record;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id INTO v_merchant, v_actor, v_actor_identity
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'agent';
  -- A restricted business's agents do nothing for it (BR-10.4). Nothing already recorded is touched.
  IF v_merchant IS NULL OR billing.is_restricted(v_merchant) THEN
    RETURN QUERY SELECT * FROM savings.collection_result('forbidden', NULL);
    RETURN;
  END IF;
  SELECT l.id INTO v_ledger FROM ledger.ledgers l WHERE l.merchant_id = v_merchant;
  SELECT a.id INTO v_cash FROM ledger.accounts a
   WHERE a.ledger_id = v_ledger AND a.code = '1210' AND a.subject_type = 'agent' AND a.subject_id = v_actor;
  SELECT a.id INTO v_suspense FROM ledger.accounts a
   WHERE a.ledger_id = v_ledger AND a.code = '2190' AND a.subject_type IS NULL;
  v_accounts := ARRAY[v_cash, v_suspense];
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  -- P8-3: the projections the recording posts to, before the customer and the enrolment.
  PERFORM ledger.lock_projections(NULL, v_accounts);
  -- The customer (S): its agent changes only under its NKU lock (customers.assign_agent), its status too.
  PERFORM 1 FROM customers.customers c WHERE c.id = p_customer_id FOR SHARE;
  PERFORM 1 FROM savings.enrolments e WHERE e.customer_id = p_customer_id FOR SHARE;
  -- The agent, again under its lock: active, of an active business.
  IF identity.active_membership(v_actor_identity, 'agent', v_actor) IS NULL THEN
    RETURN QUERY SELECT * FROM savings.collection_result('forbidden', NULL);
    RETURN;
  END IF;
  -- A retry: the same request returns its collection; another request with the key is refused.
  SELECT * INTO v_existing FROM savings.collections c
   WHERE c.merchant_id = v_merchant AND c.agent_membership_id = v_actor AND c.idem_key = p_idem_key;
  IF v_existing.id IS NOT NULL THEN
    IF v_existing.customer_id = p_customer_id AND v_existing.amount_minor = p_amount_minor THEN
      RETURN QUERY SELECT * FROM savings.collection_result('replayed', v_existing.id);
    ELSE
      RETURN QUERY SELECT * FROM savings.collection_result('key_reused', NULL);
    END IF;
    RETURN;
  END IF;
  IF coalesce(p_idem_key, '') !~ '^[\x21-\x7e]{1,255}$' THEN
    RETURN QUERY SELECT * FROM savings.collection_result('invalid', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_customer FROM customers.customers c WHERE c.id = p_customer_id AND c.merchant_id = v_merchant;
  -- D1: only the customer's agent now; another agent's customer is not found to this one.
  IF v_customer.id IS NULL OR customers.current_agent(v_merchant, v_customer.id) IS DISTINCT FROM v_actor THEN
    RETURN QUERY SELECT * FROM savings.collection_result('not_found', NULL);
    RETURN;
  END IF;
  IF v_customer.status <> 'active' THEN
    RETURN QUERY SELECT * FROM savings.collection_result('invalid_status', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_enrolment FROM savings.enrolments e WHERE e.customer_id = v_customer.id;
  IF v_enrolment.id IS NULL THEN
    RETURN QUERY SELECT * FROM savings.collection_result('not_enrolled', NULL);
    RETURN;
  END IF;
  -- R1 (P8 review): the package that will govern this collection — the next cycle's when a change is waiting and the
  -- current cycle has ended (this contribution opens the next one, Q3, Q10); otherwise the enrolment's.
  SELECT y.ends_on INTO v_cycle_end FROM savings.cycles y
   WHERE y.merchant_id = v_merchant AND y.customer_id = v_customer.id ORDER BY y.number DESC LIMIT 1;
  SELECT * INTO v_package FROM savings.packages p
   WHERE p.id = CASE WHEN v_enrolment.next_package_id IS NOT NULL
                          AND (v_cycle_end IS NULL OR current_date > v_cycle_end)
                     THEN v_enrolment.next_package_id ELSE v_enrolment.package_id END;
  -- Q1: a fixed package takes the amount or a multiple of it (up to a cycle's 31 days); a flexible one any amount from
  -- its minimum.
  IF p_amount_minor IS NULL OR p_amount_minor NOT BETWEEN 1 AND 10000000000000
     OR (v_package.kind = 'fixed' AND (p_amount_minor % v_package.amount_minor <> 0
                                       OR p_amount_minor / v_package.amount_minor > 31))
     OR (v_package.kind = 'flexible' AND p_amount_minor < v_package.amount_minor) THEN
    RETURN QUERY SELECT * FROM savings.collection_result('invalid_amount', NULL);
    RETURN;
  END IF;
  v_days := CASE WHEN v_package.kind = 'fixed' THEN (p_amount_minor / v_package.amount_minor)::integer END;
  v_id := util.uuid_v7();
  SELECT * INTO v_post
    FROM ledger.post_template_locked(v_ledger, 'collection.cash_recorded', p_amount_minor, jsonb_build_object('agent', v_actor),
                              'savings.collection.' || v_id::text || '.recorded', current_date,
                              'Cash collection recorded by agent', 'savings_collection', v_id::text,
                              v_actor_identity, v_actor);
  IF v_post.outcome IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'savings: collection % was not posted (%)', v_id, v_post.outcome;
  END IF;
  INSERT INTO savings.collections
    (id, merchant_id, customer_id, agent_membership_id, package_id, amount_minor, days, collected_on, idem_key,
     recorded_entry_id)
  VALUES (v_id, v_merchant, v_customer.id, v_actor, v_package.id, p_amount_minor, v_days, current_date, p_idem_key,
          v_post.entry_id);
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'agent', v_actor, 'savings.collection_recorded', 'savings_collection',
          v_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('customerId', v_customer.id::text, 'amountMinor', p_amount_minor::text));
  RETURN QUERY SELECT * FROM savings.collection_result('ok', v_id);
END
$function$;
