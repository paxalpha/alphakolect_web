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
