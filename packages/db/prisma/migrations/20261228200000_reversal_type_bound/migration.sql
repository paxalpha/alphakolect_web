-- A route that confirms or withdraws an undoing answers only for its own type of record: a collection's request is
-- unknown to the movement routes, and the reverse. Both functions gain the type as a last argument, checked against the
-- request's row in the same transaction, the withdrawal's under its lock. The argument is optional, so the release
-- before, which does not pass it, calls them as it did. Otherwise each is as it stood.
DROP FUNCTION savings.confirm_reversal(uuid, uuid, text, text, text, text, text);
CREATE FUNCTION savings.confirm_reversal(p_session_id uuid, p_confirmation_id uuid, p_idempotency_key text, p_fingerprint text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text, p_subject_type text DEFAULT NULL::text)
 RETURNS TABLE(outcome text)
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
  v_claim uuid;
  v_request tenancy.confirmation_requests%ROWTYPE;
  v_asker_role uuid;
  v_permission text;
  v_taken record;
  v_judged record;
  v_ledger uuid;
  v_subject uuid;
  v_customer uuid;
  v_amount bigint;
  v_agent uuid;
  v_cycle uuid;
  v_entries uuid[];
  v_entry uuid;
  v_accounts uuid[];
  v_enrolments uuid[];
  v_refusal text;
  v_post record;
  v_n integer := 0;
  v_narrative text;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id, v.branch_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role, v_actor_branch
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  SELECT * INTO v_request FROM tenancy.confirmation_requests q
   WHERE q.id = p_confirmation_id AND q.merchant_id = v_merchant
     AND q.kind IN ('savings.collection_reversal', 'savings.movement_reversal')
     -- A request's record never changes: one of the other type is unknown here, and nothing of it is taken or locked.
     AND (p_subject_type IS NULL OR q.subject_type = p_subject_type);
  IF v_request.id IS NULL THEN
    RETURN QUERY SELECT 'not_found';
    RETURN;
  END IF;
  v_subject := v_request.subject_id::uuid;
  SELECT k.confirm INTO v_permission FROM tenancy.confirmation_permissions(v_request.kind) k;
  SELECT r.id INTO v_claim FROM util.idempotency_records r
   WHERE r.merchant_id = v_merchant AND r.identity_id = v_actor_identity
     AND r.operation = 'savings.reversal_confirm' AND r.idem_key = p_idempotency_key;
  SELECT l.id INTO v_ledger FROM ledger.ledgers l WHERE l.merchant_id = v_merchant;
  IF v_request.subject_type = 'savings_collection' THEN
    SELECT x.customer_id, x.amount_minor, x.agent_membership_id, x.cycle_id,
           array_remove(ARRAY[x.fee_entry_id, x.confirmed_entry_id, x.recorded_entry_id], NULL)
      INTO v_customer, v_amount, v_agent, v_cycle, v_entries
      FROM savings.collections x WHERE x.merchant_id = v_merchant AND x.id = v_subject;
    v_narrative := 'Cash collection undone';
  ELSE
    SELECT x.customer_id, x.amount_minor, ARRAY[x.entry_id],
           CASE x.kind WHEN 'to_target' THEN 'Move to target savings undone' ELSE 'Cash withdrawal undone' END
      INTO v_customer, v_amount, v_entries, v_narrative
      FROM savings.movements x WHERE x.merchant_id = v_merchant AND x.id = v_subject;
  END IF;
  SELECT array_agg(DISTINCT l.account_id ORDER BY l.account_id) INTO v_accounts
    FROM ledger.journal_lines l WHERE l.entry_id = ANY (v_entries);
  SELECT array_agg(e.id ORDER BY e.id) INTO v_enrolments
    FROM savings.enrolments e WHERE e.merchant_id = v_merchant AND e.customer_id = v_customer;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  -- The asker is held too: what they may do is judged below and must not change before this commits.
  PERFORM tenancy.lock_memberships(ARRAY[v_request.requested_by_membership_id], ARRAY[v_actor]);
  SELECT mm.role_id INTO v_asker_role FROM tenancy.merchant_memberships mm
   WHERE mm.id = v_request.requested_by_membership_id AND mm.merchant_id = v_merchant;
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role] || v_asker_role, NULL);
  PERFORM tenancy.lock_branches(ARRAY[v_actor_branch], NULL);
  IF tenancy.assert_authority(p_session_id, v_permission) <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  PERFORM 1 FROM util.idempotency_records r WHERE r.id = v_claim FOR NO KEY UPDATE;
  IF NOT EXISTS (SELECT 1 FROM util.idempotency_records r
                  WHERE r.id = v_claim AND r.fingerprint = p_fingerprint AND r.state = 'in_progress') THEN
    RETURN QUERY SELECT 'not_claimed';
    RETURN;
  END IF;
  SELECT * INTO v_taken FROM tenancy.take_confirmation(v_merchant, p_confirmation_id, v_request.kind);
  IF v_taken.outcome <> 'ok' THEN
    RETURN QUERY SELECT v_taken.outcome::text;
    RETURN;
  END IF;
  PERFORM ledger.lock_projections(NULL, v_accounts);
  PERFORM 1 FROM customers.customers c WHERE c.id = v_customer FOR SHARE;
  PERFORM savings.lock_enrolments(NULL, v_enrolments);
  IF v_request.subject_type = 'savings_collection' THEN
    PERFORM savings.lock_collections(NULL, ARRAY[v_subject]);
    PERFORM 1 FROM savings.cycles y WHERE y.id = v_cycle FOR NO KEY UPDATE;
  END IF;
  SELECT * INTO v_judged
    FROM tenancy.judge_confirmation(v_merchant, v_actor, p_confirmation_id,
                                    tenancy.confirmation_branch(v_merchant, v_request.subject_type, v_request.subject_id),
                                    tenancy.confirmation_excluded(v_merchant, v_request.kind, v_request.subject_id));
  IF v_judged.outcome <> 'ok' THEN
    RETURN QUERY SELECT v_judged.outcome::text;
    RETURN;
  END IF;
  v_refusal := savings.reversal_refusal(v_merchant, v_request.subject_type, v_subject);
  IF v_refusal IS NOT NULL THEN
    RETURN QUERY SELECT v_refusal;
    RETURN;
  END IF;
  BEGIN
    FOREACH v_entry IN ARRAY v_entries LOOP
      v_n := v_n + 1;
      SELECT * INTO v_post
        FROM ledger.post_reversal_locked(v_ledger, v_entry,
                                         'savings.reversal.' || v_subject::text || '.' || v_n::text, util.wat_date(),
                                         v_narrative, v_actor_identity, v_actor);
      IF v_post.outcome = 'insufficient_balance' THEN
        RAISE EXCEPTION 'insufficient_balance' USING ERRCODE = 'SV002';
      END IF;
      IF v_post.outcome IS DISTINCT FROM 'ok' THEN
        RAISE EXCEPTION 'savings: the reversal of entry % was not posted (%)', v_entry, v_post.outcome;
      END IF;
    END LOOP;
  EXCEPTION WHEN SQLSTATE 'SV002' THEN
    RETURN QUERY SELECT 'insufficient_balance';
    RETURN;
  END;
  IF v_cycle IS NOT NULL THEN
    UPDATE savings.cycles y SET voided_at = now()
     WHERE y.id = v_cycle
       AND NOT EXISTS (SELECT 1 FROM savings.collections o
                        WHERE o.merchant_id = v_merchant AND o.cycle_id = v_cycle AND o.id <> v_subject
                          AND NOT EXISTS (SELECT 1 FROM savings.reversals r
                                           WHERE r.subject_type = 'savings_collection' AND r.subject_id = o.id));
  END IF;
  PERFORM tenancy.complete_confirmation(p_confirmation_id, v_actor, v_actor_identity, p_ip, p_user_agent,
                                        p_request_id);
  -- One statement for each action, each naming its own.
  IF v_request.subject_type = 'savings_collection' THEN
    INSERT INTO audit.audit_events
      (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
       ip, user_agent, request_id, summary)
    VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'savings.collection_reversed', v_request.subject_type, v_subject::text,
            'success', p_ip, left(p_user_agent, 512), p_request_id,
            jsonb_build_object('customerId', v_customer::text, 'amountMinor', v_amount::text,
                               'secondPerson', v_judged.second_person));
  ELSE
    INSERT INTO audit.audit_events
      (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
       ip, user_agent, request_id, summary)
    VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'savings.movement_reversed', v_request.subject_type, v_subject::text,
            'success', p_ip, left(p_user_agent, 512), p_request_id,
            jsonb_build_object('customerId', v_customer::text, 'amountMinor', v_amount::text,
                               'secondPerson', v_judged.second_person));
  END IF;
  UPDATE util.idempotency_records r
     SET state = 'completed', completed_at = now(), response = jsonb_build_object('confirmationId', p_confirmation_id::text)
   WHERE r.id = v_claim;
  -- Last: the insert under the contested key. Nothing is waited for after it.
  INSERT INTO savings.reversals
    (merchant_id, customer_id, subject_type, subject_id, requested_by_membership_id, reversed_by_membership_id,
     confirmation_id)
  VALUES (v_merchant, v_customer, v_request.subject_type, v_subject,
          v_request.requested_by_membership_id, v_actor, p_confirmation_id);
  RETURN QUERY SELECT 'ok';
END
$function$;
REVOKE ALL ON FUNCTION savings.confirm_reversal(uuid, uuid, text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION savings.confirm_reversal(uuid, uuid, text, text, text, text, text, text) TO alphakolect_app;

DROP FUNCTION tenancy.withdraw_confirmation(uuid, uuid, text, text, text);
CREATE FUNCTION tenancy.withdraw_confirmation(p_session_id uuid, p_request_id uuid, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_ref text DEFAULT NULL::text, p_subject_type text DEFAULT NULL::text)
 RETURNS TABLE(outcome text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_merchant uuid;
  v_actor uuid;
  v_actor_identity uuid;
  v_actor_role uuid;
  v_request tenancy.confirmation_requests%ROWTYPE;
  v_ask text;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM 1 FROM tenancy.confirmation_requests r
    WHERE r.id = p_request_id AND r.merchant_id = v_merchant FOR NO KEY UPDATE;
  SELECT * INTO v_request FROM tenancy.confirmation_requests r
   WHERE r.id = p_request_id AND r.merchant_id = v_merchant
     AND (p_subject_type IS NULL OR r.subject_type = p_subject_type);
  IF v_request.id IS NULL THEN
    RETURN QUERY SELECT 'not_found';
    RETURN;
  END IF;
  SELECT k.ask INTO v_ask FROM tenancy.confirmation_permissions(v_request.kind) k;
  IF tenancy.assert_authority(p_session_id, v_ask) <> 'ok'
     OR (v_request.requested_by_membership_id <> v_actor AND NOT tenancy.is_owner(v_actor)) THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  IF NOT tenancy.member_may(v_actor, v_ask,
                            tenancy.confirmation_branch(v_merchant, v_request.subject_type, v_request.subject_id)) THEN
    RETURN QUERY SELECT 'not_found';
    RETURN;
  END IF;
  IF v_request.status = 'withdrawn' THEN
    RETURN QUERY SELECT 'replayed';
    RETURN;
  END IF;
  IF v_request.status <> 'waiting' THEN
    RETURN QUERY SELECT 'decided';
    RETURN;
  END IF;
  UPDATE tenancy.confirmation_requests r SET status = 'withdrawn', decided_at = now(), decided_by_membership_id = v_actor
   WHERE r.id = p_request_id;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'confirmation.withdrawn', 'confirmation_request',
          p_request_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_ref,
          jsonb_build_object('kind', v_request.kind, 'subject', v_request.subject_id));
  RETURN QUERY SELECT 'ok';
END
$function$;
REVOKE ALL ON FUNCTION tenancy.withdraw_confirmation(uuid, uuid, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tenancy.withdraw_confirmation(uuid, uuid, text, text, text, text) TO alphakolect_app;
