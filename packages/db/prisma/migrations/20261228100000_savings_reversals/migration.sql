-- Undoing a withdrawal, a move to target savings and an approved cash collection (the owner's answer Q6, P8_OWNER_SAVINGS.md;
-- rule 11.1: a mistake is corrected by a reversing entry). Nothing is edited or deleted: the mirror of each entry is
-- posted, whole amounts only, and savings.reversals records that it was. The record's own status does not change, so a
-- release before this one reads every row as it did.
--
-- [D] choices (no accountant has confirmed them): two people, by the confirmation mechanism of SECOND_PERSON_RULE.md;
-- whoever approved the hand-in or made the movement may not confirm; the collection that opened a cycle is undone only
-- after the others of that cycle, and a cycle with nothing left standing is set aside.

CREATE TABLE savings.reversals (
  id                         uuid NOT NULL DEFAULT util.uuid_v7(),
  merchant_id                uuid NOT NULL,
  customer_id                uuid NOT NULL,
  subject_type               text NOT NULL,
  subject_id                 uuid NOT NULL,
  -- The asker's words. They go when the customer's details are removed.
  reason                     text,
  requested_by_membership_id uuid NOT NULL,
  reversed_by_membership_id  uuid NOT NULL,
  confirmation_id            uuid NOT NULL,
  created_at                 timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT reversals_pkey PRIMARY KEY (id),
  CONSTRAINT reversals_merchant_id_id_key UNIQUE (merchant_id, id),
  -- Once.
  CONSTRAINT reversals_subject_key UNIQUE (subject_type, subject_id),
  CONSTRAINT reversals_merchant_fkey FOREIGN KEY (merchant_id) REFERENCES tenancy.merchants (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT reversals_customer_fkey FOREIGN KEY (merchant_id, customer_id)
    REFERENCES customers.customers (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT reversals_requested_by_fkey FOREIGN KEY (merchant_id, requested_by_membership_id)
    REFERENCES tenancy.merchant_memberships (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT reversals_reversed_by_fkey FOREIGN KEY (merchant_id, reversed_by_membership_id)
    REFERENCES tenancy.merchant_memberships (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT reversals_confirmation_fkey FOREIGN KEY (merchant_id, confirmation_id)
    REFERENCES tenancy.confirmation_requests (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT reversals_subject_known CHECK (subject_type IN ('savings_collection', 'savings_movement'))
);
CREATE INDEX reversals_customer_idx ON savings.reversals (merchant_id, customer_id);
ALTER TABLE savings.reversals ENABLE ROW LEVEL SECURITY;
CREATE POLICY reversals_app_own_tenant ON savings.reversals TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
CREATE POLICY reversals_readonly_all ON savings.reversals FOR SELECT TO alphakolect_readonly USING (true);
REVOKE ALL ON savings.reversals FROM alphakolect_app, alphakolect_readonly;
GRANT SELECT (id, merchant_id, customer_id, subject_type, subject_id, requested_by_membership_id, reversed_by_membership_id,
              confirmation_id, created_at) ON savings.reversals TO alphakolect_readonly;

-- A cycle whose every approved collection was undone never ran: it is set aside, and its number is free again. Without
-- this the collection entered anew would not be the cycle's first, and no first-contribution fee would be taken.
ALTER TABLE savings.cycles ADD COLUMN voided_at timestamptz(6);
ALTER TABLE savings.cycles DROP CONSTRAINT cycles_customer_number_key;
CREATE UNIQUE INDEX cycles_customer_number_key ON savings.cycles (customer_id, number) WHERE voided_at IS NULL;

INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('savings.collection_reversed', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "amountMinor": {"type": "string", "max": 20}, "secondPerson": {"type": "boolean"}}'),
  ('savings.movement_reversed', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "amountMinor": {"type": "string", "max": 20}, "secondPerson": {"type": "boolean"}}'),
  ('savings.collection_reversed', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}'),
  ('savings.movement_reversed', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}');

-- The confirmation mechanism learns the two kinds. Who records may ask and confirm: no new permission.
CREATE OR REPLACE FUNCTION tenancy.confirmation_permissions(p_kind text)
 RETURNS TABLE(ask text, confirm text)
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT k.ask, k.confirm
    FROM (VALUES ('ledger.period_reopen', 'merchant.periods.close', 'merchant.periods.reopen.confirm'),
                 ('savings.collection_reversal', 'merchant.remittances.approve', 'merchant.remittances.approve'),
                 ('savings.movement_reversal', 'merchant.withdrawals.create', 'merchant.withdrawals.create'))
         AS k(kind, ask, confirm)
   WHERE k.kind = p_kind;
$function$;

CREATE OR REPLACE FUNCTION tenancy.confirmation_branch(p_merchant_id uuid, p_subject_type text, p_subject_id text)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT CASE p_subject_type
    WHEN 'savings_collection' THEN (
      SELECT c.branch_id FROM savings.collections x
        JOIN customers.customers c ON c.merchant_id = x.merchant_id AND c.id = x.customer_id
       WHERE x.merchant_id = p_merchant_id AND x.id::text = p_subject_id)
    WHEN 'savings_movement' THEN (
      SELECT c.branch_id FROM savings.movements x
        JOIN customers.customers c ON c.merchant_id = x.merchant_id AND c.id = x.customer_id
       WHERE x.merchant_id = p_merchant_id AND x.id::text = p_subject_id)
  END;
$function$;

CREATE OR REPLACE FUNCTION tenancy.confirmation_excluded(p_merchant_id uuid, p_kind text, p_subject_id text)
 RETURNS uuid[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT CASE p_kind
    WHEN 'savings.collection_reversal' THEN ARRAY(
      SELECT r.approved_by_membership_id FROM savings.collections x
        JOIN savings.remittances r ON r.merchant_id = x.merchant_id AND r.id = x.remittance_id
       WHERE x.merchant_id = p_merchant_id AND x.id::text = p_subject_id)
    WHEN 'savings.movement_reversal' THEN ARRAY(
      SELECT x.made_by_membership_id FROM savings.movements x
       WHERE x.merchant_id = p_merchant_id AND x.id::text = p_subject_id)
    ELSE '{}'::uuid[]
  END;
$function$;

-- Why this cannot be undone, or NULL. The caller holds the customer, their enrolment and the collection.
CREATE FUNCTION savings.reversal_refusal(p_merchant_id uuid, p_subject_type text, p_subject_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_collection savings.collections%ROWTYPE;
  v_customer uuid;
BEGIN
  IF p_subject_type = 'savings_collection' THEN
    SELECT * INTO v_collection FROM savings.collections x
     WHERE x.merchant_id = p_merchant_id AND x.id = p_subject_id;
    IF v_collection.id IS NULL THEN
      RETURN 'not_found';
    END IF;
    IF v_collection.status <> 'approved' THEN
      RETURN 'invalid_status';
    END IF;
    v_customer := v_collection.customer_id;
  ELSE
    SELECT x.customer_id INTO v_customer FROM savings.movements x
     WHERE x.merchant_id = p_merchant_id AND x.id = p_subject_id;
    IF v_customer IS NULL THEN
      RETURN 'not_found';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM savings.reversals r
              WHERE r.subject_type = p_subject_type AND r.subject_id = p_subject_id) THEN
    RETURN 'already_reversed';
  END IF;
  -- A removed or deactivated customer: the ledger takes no reversal for them. A deactivated one can be reactivated.
  IF EXISTS (SELECT 1 FROM customers.customers c
              WHERE c.merchant_id = p_merchant_id AND c.id = v_customer AND c.status = 'deactivated') THEN
    RETURN 'deactivated_customer';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM customers.customers c
                  WHERE c.merchant_id = p_merchant_id AND c.id = v_customer AND c.status = 'active') THEN
    RETURN 'inactive_customer';
  END IF;
  -- The collection that opened its cycle sets the cycle's days and, for a first-contribution package, carries the fee:
  -- while others of the cycle stand, it stays. Any other may be undone in any order. Which one opened it cannot be told
  -- from the approval times alone: they are the start of each hand-in's transaction, and a hand-in that began first can
  -- commit after the one that opened the cycle. The cycle's own time is that same start for the hand-in that made it,
  -- which takes its collections by id (savings.approve_remittance): the opener is the lowest id approved at that time.
  IF p_subject_type = 'savings_collection'
     AND v_collection.id = (SELECT o.id FROM savings.collections o
                              JOIN savings.cycles y ON y.merchant_id = o.merchant_id AND y.id = o.cycle_id
                             WHERE o.merchant_id = p_merchant_id AND o.cycle_id = v_collection.cycle_id
                               AND o.approved_at = y.created_at
                             ORDER BY o.id LIMIT 1)
     AND EXISTS (SELECT 1 FROM savings.collections o
                  WHERE o.merchant_id = p_merchant_id AND o.cycle_id = v_collection.cycle_id AND o.id <> v_collection.id
                    AND NOT EXISTS (SELECT 1 FROM savings.reversals r
                                     WHERE r.subject_type = 'savings_collection' AND r.subject_id = o.id)) THEN
    RETURN 'later_collections_first';
  END IF;
  RETURN NULL;
END
$function$;

-- Ask to undo. Outcomes: 'ok', 'forbidden', 'not_claimed', 'invalid', 'not_found', 'invalid_status',
-- 'already_reversed', 'inactive_customer', 'deactivated_customer', 'later_collections_first', 'already_waiting' and
-- 'ask_another' (nobody could confirm what this member asks, though another could ask and they confirm).
CREATE FUNCTION savings.request_reversal(p_session_id uuid, p_subject_type text, p_subject_id uuid, p_idempotency_key text, p_fingerprint text, p_reason text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, confirmation_id uuid)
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
  v_kind text;
  v_permission text;
  v_customer uuid;
  v_amount bigint;
  v_refusal text;
  v_outcome text;
  v_id uuid;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id, v.branch_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role, v_actor_branch
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL OR p_subject_type IS NULL
     OR p_subject_type NOT IN ('savings_collection', 'savings_movement') THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  v_kind := CASE p_subject_type WHEN 'savings_collection' THEN 'savings.collection_reversal'
                                ELSE 'savings.movement_reversal' END;
  SELECT k.ask INTO v_permission FROM tenancy.confirmation_permissions(v_kind) k;
  SELECT r.id INTO v_claim FROM util.idempotency_records r
   WHERE r.merchant_id = v_merchant AND r.identity_id = v_actor_identity
     AND r.operation = 'savings.reversal_request' AND r.idem_key = p_idempotency_key;
  IF p_subject_type = 'savings_collection' THEN
    SELECT x.customer_id, x.amount_minor INTO v_customer, v_amount FROM savings.collections x
     WHERE x.merchant_id = v_merchant AND x.id = p_subject_id;
  ELSE
    SELECT x.customer_id, x.amount_minor INTO v_customer, v_amount FROM savings.movements x
     WHERE x.merchant_id = v_merchant AND x.id = p_subject_id;
  END IF;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM tenancy.lock_branches(ARRAY[v_actor_branch], NULL);
  IF tenancy.assert_authority(p_session_id, v_permission) <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  PERFORM 1 FROM util.idempotency_records r WHERE r.id = v_claim FOR NO KEY UPDATE;
  IF NOT EXISTS (SELECT 1 FROM util.idempotency_records r
                  WHERE r.id = v_claim AND r.fingerprint = p_fingerprint AND r.state = 'in_progress') THEN
    RETURN QUERY SELECT 'not_claimed', NULL::uuid;
    RETURN;
  END IF;
  IF char_length(coalesce(btrim(p_reason), '')) NOT BETWEEN 1 AND 500 THEN
    RETURN QUERY SELECT 'invalid', NULL::uuid;
    RETURN;
  END IF;
  IF v_customer IS NULL
     OR NOT tenancy.member_may(v_actor, v_permission,
                               tenancy.confirmation_branch(v_merchant, p_subject_type, p_subject_id::text)) THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid;
    RETURN;
  END IF;
  PERFORM tenancy.hold_waiting_confirmation(v_merchant, p_subject_type, p_subject_id::text);
  PERFORM 1 FROM customers.customers c WHERE c.id = v_customer FOR SHARE;
  v_refusal := savings.reversal_refusal(v_merchant, p_subject_type, p_subject_id);
  IF v_refusal IS NOT NULL THEN
    RETURN QUERY SELECT v_refusal, NULL::uuid;
    RETURN;
  END IF;
  -- No dead end: a request is taken only when somebody could confirm it. Whoever confirms it is judged again then.
  IF NOT EXISTS (SELECT 1 FROM tenancy.confirmation_requests q
                  WHERE q.merchant_id = v_merchant AND q.subject_type = p_subject_type
                    AND q.subject_id = p_subject_id::text AND q.status = 'waiting' AND q.expires_at > now())
     AND NOT EXISTS (SELECT 1 FROM tenancy.merchant_memberships mm
                      WHERE mm.merchant_id = v_merchant AND mm.id <> v_actor
                        AND mm.id <> ALL (tenancy.confirmation_excluded(v_merchant, v_kind, p_subject_id::text))
                        AND tenancy.member_may(mm.id, v_permission,
                                               tenancy.confirmation_branch(v_merchant, p_subject_type, p_subject_id::text)))
     AND (NOT tenancy.is_owner(v_actor)
          OR tenancy.two_people_exist(v_merchant, v_permission, v_permission,
                                      tenancy.confirmation_branch(v_merchant, p_subject_type, p_subject_id::text),
                                      tenancy.confirmation_excluded(v_merchant, v_kind, p_subject_id::text))) THEN
    RETURN QUERY SELECT 'ask_another', NULL::uuid;
    RETURN;
  END IF;
  SELECT o.outcome, o.id INTO v_outcome, v_id
    FROM tenancy.open_confirmation(v_merchant, v_actor, v_actor_identity, v_kind, p_subject_type, p_subject_id::text,
                                   p_reason,
                                   jsonb_build_object('customerId', v_customer::text, 'amountMinor', v_amount::text),
                                   p_ip, p_user_agent, p_request_id, v_customer) o;
  IF v_outcome <> 'ok' THEN
    RETURN QUERY SELECT v_outcome, v_id;
    RETURN;
  END IF;
  UPDATE util.idempotency_records r
     SET state = 'completed', completed_at = now(), response = jsonb_build_object('confirmationId', v_id::text)
   WHERE r.id = v_claim;
  RETURN QUERY SELECT 'ok', v_id;
END
$function$;

-- Confirm: every condition again, under the locks, then the mirror entries, all or none. Outcomes: 'ok', 'forbidden',
-- 'not_claimed', tenancy.take_confirmation's and judge_confirmation's, reversal_refusal's and 'insufficient_balance'.
-- A refusal for the state of things leaves the request waiting.
CREATE FUNCTION savings.confirm_reversal(p_session_id uuid, p_confirmation_id uuid, p_idempotency_key text, p_fingerprint text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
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
     AND q.kind IN ('savings.collection_reversal', 'savings.movement_reversal');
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
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor,
          CASE v_request.subject_type WHEN 'savings_collection' THEN 'savings.collection_reversed'
                                      ELSE 'savings.movement_reversed' END,
          v_request.subject_type, v_subject::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('customerId', v_customer::text, 'amountMinor', v_amount::text,
                             'secondPerson', v_judged.second_person));
  UPDATE util.idempotency_records r
     SET state = 'completed', completed_at = now(), response = jsonb_build_object('confirmationId', p_confirmation_id::text)
   WHERE r.id = v_claim;
  -- Last: the insert under the contested key. Nothing is waited for after it.
  INSERT INTO savings.reversals
    (merchant_id, customer_id, subject_type, subject_id, reason, requested_by_membership_id, reversed_by_membership_id,
     confirmation_id)
  VALUES (v_merchant, v_customer, v_request.subject_type, v_subject, v_request.reason,
          v_request.requested_by_membership_id, v_actor, p_confirmation_id);
  RETURN QUERY SELECT 'ok';
END
$function$;

-- Which of these collections and movements were undone, and when. The ids come from a list the caller could read; the
-- same reach is applied here: the business's readers within their branch, the agent their own, the customer their own.
CREATE FUNCTION savings.reversals_of(p_session_id uuid, p_subject_ids uuid[])
 RETURNS TABLE(subject_id uuid, reversed_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT r.subject_id, r.created_at
    FROM identity.session_authority(p_session_id) s
    JOIN savings.reversals r ON r.merchant_id = s.merchant_id AND r.subject_id = ANY (p_subject_ids)
    JOIN customers.customers c ON c.merchant_id = r.merchant_id AND c.id = r.customer_id
   WHERE (s.audience = 'merchant'
          AND s.permissions && ARRAY['merchant.savings.read', 'merchant.remittances.approve',
                                     'merchant.withdrawals.create']
          AND (s.branch_id IS NULL OR (c.branch_id = s.branch_id AND s.branch_status = 'active')))
      OR (s.audience = 'agent'
          AND EXISTS (SELECT 1 FROM savings.collections x
                       WHERE x.merchant_id = s.merchant_id AND x.id = r.subject_id
                         AND x.agent_membership_id = s.membership_id))
  UNION ALL
  SELECT r.subject_id, r.created_at
    FROM identity.validate_session(p_session_id) s
    JOIN savings.reversals r ON r.merchant_id = s.merchant_id AND r.customer_id = s.membership_id
                            AND r.subject_id = ANY (p_subject_ids)
   WHERE s.audience = 'customer';
$function$;

-- How much of each of these hand-ins was undone since. The hand-in itself keeps what was handed in. Read by whoever may
-- read the hand-ins, with the same reach as savings.list_remittances.
CREATE FUNCTION savings.remittance_reversals(p_session_id uuid, p_remittance_ids uuid[])
 RETURNS TABLE(remittance_id uuid, undone_count integer, undone_minor bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT x.remittance_id, count(*)::integer, sum(x.amount_minor)::bigint
    FROM identity.session_authority(p_session_id) s
    JOIN savings.reversals r ON r.merchant_id = s.merchant_id AND r.subject_type = 'savings_collection'
    JOIN savings.collections x ON x.merchant_id = r.merchant_id AND x.id = r.subject_id
                              AND x.remittance_id = ANY (p_remittance_ids)
    JOIN customers.customers c ON c.merchant_id = x.merchant_id AND c.id = x.customer_id
   WHERE s.audience = 'merchant' AND 'merchant.savings.read' = ANY (s.permissions)
     AND (s.branch_id IS NULL OR (c.branch_id = s.branch_id AND s.branch_status = 'active'))
   GROUP BY x.remittance_id;
$function$;

REVOKE ALL ON FUNCTION savings.remittance_reversals(uuid, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION savings.remittance_reversals(uuid, uuid[]) TO alphakolect_app;

-- The undoings waiting that the member may ask for or confirm (tenancy.list_confirmations decides which), with whose
-- money and how much, so that whoever confirms sees what they confirm.
CREATE FUNCTION savings.reversal_requests(p_session_id uuid)
 RETURNS TABLE(id uuid, kind text, subject_id text, customer_id uuid, amount_minor bigint, reason text,
               requested_by_membership_id uuid, requested_at timestamp with time zone,
               expires_at timestamp with time zone, mine boolean, may_confirm boolean, would_be_alone boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT l.id, l.kind, l.subject_id, r.about_customer_id, (r.facts ->> 'amountMinor')::bigint, l.reason,
         l.requested_by_membership_id, l.requested_at, l.expires_at, l.mine, l.may_confirm, l.would_be_alone
    FROM identity.session_authority(p_session_id) s
    JOIN tenancy.confirmation_requests r ON r.merchant_id = s.merchant_id
    JOIN tenancy.list_confirmations(p_session_id) l ON l.id = r.id
   WHERE l.kind IN ('savings.collection_reversal', 'savings.movement_reversal')
   ORDER BY l.requested_at DESC, l.id;
$function$;

REVOKE ALL ON FUNCTION savings.reversal_requests(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION savings.reversal_requests(uuid) TO alphakolect_app;
REVOKE ALL ON FUNCTION savings.reversal_refusal(uuid, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION savings.request_reversal(uuid, text, uuid, text, text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION savings.confirm_reversal(uuid, uuid, text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION savings.reversals_of(uuid, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION savings.request_reversal(uuid, text, uuid, text, text, text, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION savings.confirm_reversal(uuid, uuid, text, text, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION savings.reversals_of(uuid, uuid[]) TO alphakolect_app;

-- The readers of cycles pass over one that was set aside, and the agent's day leaves out what was undone. Each as it
-- stood before, with that alone changed.
CREATE OR REPLACE FUNCTION savings.approve_remittance(p_session_id uuid, p_agent_membership_id uuid, p_collection_ids uuid[], p_cash_minor bigint, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, id uuid, agent_membership_id uuid, cash_minor bigint, collection_count integer, fee_total_minor bigint, created_at timestamp with time zone)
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
  v_merchant_name text;
  v_ids uuid[];
  v_mine uuid[];
  v_customers uuid[];
  v_enrolments uuid[];
  v_accounts uuid[];
  v_collection savings.collections%ROWTYPE;
  v_cycle savings.cycles%ROWTYPE;
  v_enrolment savings.enrolments%ROWTYPE;
  v_package savings.packages%ROWTYPE;
  v_first boolean;
  v_fee bigint;
  v_template text;
  v_narrative text;
  v_when text;
  v_post record;
  v_remittance uuid;
  v_done_ids uuid[] := '{}';
  v_done_cycles uuid[] := '{}';
  v_done_confirmed uuid[] := '{}';
  v_done_fee_entries uuid[] := '{}';
  v_done_fees bigint[] := '{}';
  v_fee_total bigint := 0;
  v_fee_entry uuid;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id, v.branch_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role, v_actor_branch
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::uuid, NULL::bigint, NULL::integer, NULL::bigint, NULL::timestamptz;
    RETURN;
  END IF;
  SELECT l.id INTO v_ledger FROM ledger.ledgers l WHERE l.merchant_id = v_merchant;
  SELECT array_agg(DISTINCT x ORDER BY x) INTO v_ids FROM unnest(p_collection_ids) x WHERE x IS NOT NULL;
  -- The business's collections among them, their customers, enrolments and every projection the approval posts to
  -- (a collection's customer and agent never change).
  SELECT array_agg(c.id ORDER BY c.id), array_agg(DISTINCT c.customer_id ORDER BY c.customer_id)
    INTO v_mine, v_customers
    FROM savings.collections c WHERE c.merchant_id = v_merchant AND c.id = ANY (v_ids);
  SELECT array_agg(e.id ORDER BY e.id) INTO v_enrolments
    FROM savings.enrolments e WHERE e.merchant_id = v_merchant AND e.customer_id = ANY (v_customers);
  SELECT array_agg(a.id ORDER BY a.id) INTO v_accounts
    FROM ledger.accounts a
   WHERE a.ledger_id = v_ledger
     AND ((a.subject_type IS NULL AND a.code IN ('1200', '2190', '4100', '4110'))
          OR (a.code = '1210' AND a.subject_type = 'agent' AND a.subject_id = p_agent_membership_id)
          OR (a.code = '2100' AND a.subject_type = 'customer' AND a.subject_id = ANY (v_customers)));
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM tenancy.lock_branches(ARRAY[v_actor_branch], NULL);
  -- P8-3: every projection posted to, in one sorted acquisition, before the rows of category 17.
  PERFORM ledger.lock_projections(NULL, v_accounts);
  -- A removed customer still owed money is held too: approving may be the last of what they are owed.
  PERFORM 1 FROM customers.customers c
   WHERE c.merchant_id = v_merchant AND c.id = ANY (v_customers) AND c.settlement_open_at IS NOT NULL
   ORDER BY c.id FOR NO KEY UPDATE;
  PERFORM savings.lock_enrolments(NULL, v_enrolments);
  -- TA-13: the collections FOR NO KEY UPDATE, in ascending id, in one call.
  PERFORM savings.lock_collections(NULL, v_mine);
  IF tenancy.assert_authority(p_session_id, 'merchant.remittances.approve') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::uuid, NULL::bigint, NULL::integer, NULL::bigint, NULL::timestamptz;
    RETURN;
  END IF;
  IF v_ids IS NULL OR cardinality(v_ids) NOT BETWEEN 1 AND 200
     OR cardinality(v_ids) <> cardinality(p_collection_ids) OR p_cash_minor IS NULL OR p_cash_minor <= 0 THEN
    RETURN QUERY SELECT 'invalid', NULL::uuid, NULL::uuid, NULL::bigint, NULL::integer, NULL::bigint, NULL::timestamptz;
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM tenancy.merchant_memberships mm
                  WHERE mm.merchant_id = v_merchant AND mm.id = p_agent_membership_id AND mm.kind = 'agent') THEN
    RETURN QUERY SELECT 'invalid_agent', NULL::uuid, NULL::uuid, NULL::bigint, NULL::integer, NULL::bigint, NULL::timestamptz;
    RETURN;
  END IF;
  -- Every collection the agent's, of the business, and in the actor's branch when restricted (P5 §7.6).
  IF (SELECT count(*) FROM savings.collections c
       WHERE c.merchant_id = v_merchant AND c.id = ANY (v_ids) AND c.agent_membership_id = p_agent_membership_id)
       <> cardinality(v_ids)
     OR (v_actor_branch IS NOT NULL AND (
           NOT EXISTS (SELECT 1 FROM tenancy.branches b WHERE b.id = v_actor_branch AND b.status = 'active')
           OR EXISTS (SELECT 1 FROM savings.collections c
                        JOIN customers.customers cu ON cu.merchant_id = c.merchant_id AND cu.id = c.customer_id
                       WHERE c.merchant_id = v_merchant AND c.id = ANY (v_ids) AND cu.branch_id <> v_actor_branch))) THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid, NULL::uuid, NULL::bigint, NULL::integer, NULL::bigint, NULL::timestamptz;
    RETURN;
  END IF;
  -- TA-13: still recorded, read under the locks — a collection approved or cancelled meanwhile is refused.
  IF EXISTS (SELECT 1 FROM savings.collections c WHERE c.id = ANY (v_ids) AND c.status <> 'recorded') THEN
    RETURN QUERY SELECT 'invalid_status', NULL::uuid, NULL::uuid, NULL::bigint, NULL::integer, NULL::bigint, NULL::timestamptz;
    RETURN;
  END IF;
  IF (SELECT sum(c.amount_minor) FROM savings.collections c WHERE c.id = ANY (v_ids)) <> p_cash_minor THEN
    RETURN QUERY SELECT 'cash_mismatch', NULL::uuid, NULL::uuid, NULL::bigint, NULL::integer, NULL::bigint, NULL::timestamptz;
    RETURN;
  END IF;
  -- P8-5: a customer no longer active is credited nothing (the status read under the customer's balances, which a
  -- status change holds).
  IF EXISTS (SELECT 1 FROM savings.collections c
               JOIN customers.customers cu ON cu.merchant_id = c.merchant_id AND cu.id = c.customer_id
              WHERE c.id = ANY (v_ids) AND cu.status <> 'active'
                AND NOT coalesce(cu.status = 'anonymised' AND cu.settlement_open_at IS NOT NULL, false)) THEN
    RETURN QUERY SELECT 'inactive_customer', NULL::uuid, NULL::uuid, NULL::bigint, NULL::integer, NULL::bigint, NULL::timestamptz;
    RETURN;
  END IF;
  -- Money of a removed customer is the owner's to handle: who may both pay out and remove customers.
  IF EXISTS (SELECT 1 FROM customers.customers cu
              WHERE cu.merchant_id = v_merchant AND cu.id = ANY (v_customers) AND cu.settlement_open_at IS NOT NULL)
     AND (tenancy.assert_authority(p_session_id, 'merchant.withdrawals.create') <> 'ok'
          OR tenancy.assert_authority(p_session_id, 'merchant.customers.anonymise') <> 'ok') THEN
    -- 'forbidden', which the release before knows too: after a rollback its API must still refuse out loud.
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::uuid, NULL::bigint, NULL::integer, NULL::bigint, NULL::timestamptz;
    RETURN;
  END IF;
  SELECT m.name INTO v_merchant_name FROM tenancy.merchants m WHERE m.id = v_merchant;
  v_when := to_char(now() AT TIME ZONE 'Africa/Lagos', 'DD Mon YYYY HH24:MI');
  v_remittance := util.uuid_v7();
  BEGIN
  FOR v_collection IN SELECT * FROM savings.collections c WHERE c.id = ANY (v_ids) ORDER BY c.id LOOP
    -- The customer's cycle (Q3, P8-12 as revised): the one whose 31 days hold the day the contribution was collected;
    -- a new one when it falls after the last cycle; otherwise (a day in no cycle, before a later one was opened) the
    -- last one.
    v_cycle := NULL;
    SELECT * INTO v_cycle FROM savings.cycles y
     WHERE y.merchant_id = v_merchant AND y.customer_id = v_collection.customer_id
       AND y.voided_at IS NULL AND v_collection.collected_on BETWEEN y.starts_on AND y.ends_on;
    IF v_cycle.id IS NULL THEN
      SELECT * INTO v_cycle FROM savings.cycles y
       WHERE y.merchant_id = v_merchant AND y.customer_id = v_collection.customer_id AND y.voided_at IS NULL ORDER BY y.number DESC LIMIT 1;
    END IF;
    v_first := v_cycle.id IS NULL OR v_collection.collected_on > v_cycle.ends_on;
    IF v_first THEN
      SELECT * INTO v_enrolment FROM savings.enrolments e WHERE e.customer_id = v_collection.customer_id;
      -- Q10: a waiting change of package takes effect with the new cycle.
      IF v_enrolment.next_package_id IS NOT NULL THEN
        UPDATE savings.enrolments e SET package_id = e.next_package_id, next_package_id = NULL, updated_at = now()
         WHERE e.id = v_enrolment.id;
      END IF;
      INSERT INTO savings.cycles (merchant_id, customer_id, package_id, number, starts_on, ends_on)
      VALUES (v_merchant, v_collection.customer_id, coalesce(v_enrolment.next_package_id, v_enrolment.package_id),
              coalesce(v_cycle.number, 0) + 1, v_collection.collected_on, v_collection.collected_on + 30)
      RETURNING * INTO v_cycle;
    END IF;
    SELECT * INTO v_package FROM savings.packages p WHERE p.id = v_cycle.package_id;
    -- R1: a collection is approved only under the package it was recorded and checked against (Q1's amounts).
    IF v_collection.package_id <> v_package.id THEN
      RAISE EXCEPTION 'package_changed' USING ERRCODE = 'SV001';
    END IF;
    v_fee := 0;
    v_template := NULL;
    IF v_package.fee_rule = 'first_contribution' AND v_first THEN
      v_fee := CASE WHEN v_package.kind = 'fixed' THEN least(v_package.amount_minor, v_collection.amount_minor)
                    ELSE v_collection.amount_minor END;
      v_template := 'fee.first_contribution';
      v_narrative := format('First contribution of cycle %s taken as fee for %s on %s', v_cycle.number,
                            v_merchant_name, v_when);
    ELSIF v_package.fee_rule = 'percentage' THEN
      v_fee := (v_collection.amount_minor * v_package.fee_rate_bp) / 10000;
      v_template := 'fee.percentage';
      v_narrative := format('%s%% deducted for %s on %s', trim_scale(v_package.fee_rate_bp::numeric / 100),
                            v_merchant_name, v_when);
    END IF;
    SELECT * INTO v_post
      FROM ledger.post_template_locked(v_ledger, 'collection.cash_confirmed', v_collection.amount_minor,
                                jsonb_build_object('agent', v_collection.agent_membership_id,
                                                   'customer', v_collection.customer_id),
                                'savings.collection.' || v_collection.id::text || '.confirmed', util.wat_date(),
                                'Cash collection confirmed', 'savings_collection', v_collection.id::text,
                                v_actor_identity, v_actor);
    IF v_post.outcome IS DISTINCT FROM 'ok' THEN
      RAISE EXCEPTION 'savings: collection % was not confirmed (%)', v_collection.id, v_post.outcome;
    END IF;
    v_done_confirmed := v_done_confirmed || v_post.entry_id;
    v_fee_entry := NULL;
    IF v_fee > 0 THEN
      SELECT * INTO v_post
        FROM ledger.post_template_locked(v_ledger, v_template, v_fee, jsonb_build_object('customer', v_collection.customer_id),
                                  'savings.collection.' || v_collection.id::text || '.fee', util.wat_date(), v_narrative,
                                  'savings_collection', v_collection.id::text, v_actor_identity, v_actor);
      IF v_post.outcome IS DISTINCT FROM 'ok' THEN
        RAISE EXCEPTION 'savings: the fee on collection % was not posted (%)', v_collection.id, v_post.outcome;
      END IF;
      v_fee_entry := v_post.entry_id;
    END IF;
    v_done_ids := v_done_ids || v_collection.id;
    v_done_cycles := v_done_cycles || v_cycle.id;
    v_done_fee_entries := v_done_fee_entries || v_fee_entry;
    v_done_fees := v_done_fees || v_fee;
    v_fee_total := v_fee_total + v_fee;
  END LOOP;
  EXCEPTION WHEN SQLSTATE 'SV001' THEN
    RETURN QUERY SELECT 'package_changed', NULL::uuid, NULL::uuid, NULL::bigint, NULL::integer, NULL::bigint,
                        NULL::timestamptz;
    RETURN;
  END;
  INSERT INTO savings.remittances
    (id, merchant_id, agent_membership_id, cash_minor, collection_count, fee_total_minor, approved_by_membership_id)
  VALUES (v_remittance, v_merchant, p_agent_membership_id, p_cash_minor, cardinality(v_ids), v_fee_total, v_actor);
  -- The collections are held (NKU): approved here, under those locks.
  UPDATE savings.collections c
     SET status = 'approved', remittance_id = v_remittance, cycle_id = d.cycle_id, confirmed_entry_id = d.confirmed,
         fee_entry_id = d.fee_entry, fee_minor = d.fee, approved_at = now()
    FROM (SELECT unnest(v_done_ids) AS id, unnest(v_done_cycles) AS cycle_id, unnest(v_done_confirmed) AS confirmed,
                 unnest(v_done_fee_entries) AS fee_entry, unnest(v_done_fees) AS fee) d
   WHERE c.id = d.id;
  PERFORM savings.close_settlement(v_merchant, v_customers);
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'savings.remittance_approved', 'savings_remittance',
          v_remittance::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('agentMembershipId', p_agent_membership_id::text,
                             'collectionCount', cardinality(v_ids)::text, 'cashMinor', p_cash_minor::text,
                             'feeTotalMinor', v_fee_total::text));
  RETURN QUERY SELECT 'ok', r.id, r.agent_membership_id, r.cash_minor, r.collection_count, r.fee_total_minor,
                      r.created_at
                 FROM savings.remittances r WHERE r.id = v_remittance;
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
   WHERE y.merchant_id = v_merchant AND y.customer_id = v_customer.id AND y.voided_at IS NULL
   ORDER BY y.number DESC LIMIT 1;
  SELECT * INTO v_package FROM savings.packages p
   WHERE p.id = CASE WHEN v_enrolment.next_package_id IS NOT NULL
                          AND (v_cycle_end IS NULL OR util.wat_date() > v_cycle_end)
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
                              'savings.collection.' || v_id::text || '.recorded', util.wat_date(),
                              'Cash collection recorded by agent', 'savings_collection', v_id::text,
                              v_actor_identity, v_actor);
  IF v_post.outcome IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'savings: collection % was not posted (%)', v_id, v_post.outcome;
  END IF;
  INSERT INTO savings.collections
    (id, merchant_id, customer_id, agent_membership_id, package_id, amount_minor, days, collected_on, idem_key,
     recorded_entry_id)
  VALUES (v_id, v_merchant, v_customer.id, v_actor, v_package.id, p_amount_minor, v_days, util.wat_date(), p_idem_key,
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

CREATE OR REPLACE FUNCTION savings.enrol_customer(p_session_id uuid, p_customer_id uuid, p_package_id uuid, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, customer_id uuid, package_id uuid, next_package_id uuid, effective text, enrolled_at timestamp with time zone, updated_at timestamp with time zone)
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
  v_enrolment savings.enrolments%ROWTYPE;
  v_cycle_end date;
  v_effective text;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id, v.branch_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role, v_actor_branch
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::uuid, NULL::uuid, NULL::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;
  SELECT * INTO v_customer FROM customers.customers c WHERE c.id = p_customer_id AND c.merchant_id = v_merchant;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM tenancy.lock_branches(ARRAY[v_actor_branch], NULL);
  -- The customer (NKU): its enrolment changes only here, under that lock.
  PERFORM 1 FROM customers.customers c WHERE c.id = v_customer.id FOR NO KEY UPDATE;
  PERFORM 1 FROM savings.packages p WHERE p.id = p_package_id FOR SHARE;
  PERFORM 1 FROM savings.enrolments e WHERE e.customer_id = v_customer.id FOR NO KEY UPDATE;
  IF tenancy.assert_authority(p_session_id, 'merchant.packages.manage') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::uuid, NULL::uuid, NULL::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;
  SELECT * INTO v_customer FROM customers.customers c WHERE c.id = v_customer.id;
  IF v_customer.id IS NULL
     OR (v_actor_branch IS NOT NULL AND (v_customer.branch_id <> v_actor_branch OR NOT EXISTS (
           SELECT 1 FROM tenancy.branches b WHERE b.id = v_actor_branch AND b.status = 'active'))) THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid, NULL::uuid, NULL::uuid, NULL::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;
  IF v_customer.status <> 'active' THEN
    RETURN QUERY SELECT 'invalid_status', NULL::uuid, NULL::uuid, NULL::uuid, NULL::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM savings.packages p
                  WHERE p.id = p_package_id AND p.merchant_id = v_merchant AND p.status = 'active') THEN
    RETURN QUERY SELECT 'invalid_package', NULL::uuid, NULL::uuid, NULL::uuid, NULL::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;
  SELECT * INTO v_enrolment FROM savings.enrolments e WHERE e.customer_id = v_customer.id;
  SELECT y.ends_on INTO v_cycle_end FROM savings.cycles y
   WHERE y.merchant_id = v_merchant AND y.customer_id = v_customer.id AND y.voided_at IS NULL
   ORDER BY y.number DESC LIMIT 1;
  IF v_enrolment.id IS NOT NULL AND v_enrolment.package_id = p_package_id AND v_enrolment.next_package_id IS NULL THEN
    -- Nothing changes and nothing is recorded.
    RETURN QUERY SELECT 'ok', e.customer_id, e.package_id, e.next_package_id, 'now', e.enrolled_at, e.updated_at
                   FROM savings.enrolments e WHERE e.id = v_enrolment.id;
    RETURN;
  END IF;
  IF v_enrolment.id IS NOT NULL THEN
    IF v_enrolment.package_id <> p_package_id AND v_cycle_end IS NOT NULL AND v_cycle_end >= util.wat_date() THEN
      v_effective := 'next_cycle';
      UPDATE savings.enrolments e SET next_package_id = p_package_id, updated_at = now() WHERE e.id = v_enrolment.id;
    ELSE
      v_effective := 'now';
      UPDATE savings.enrolments e SET package_id = p_package_id, next_package_id = NULL, updated_at = now()
       WHERE e.id = v_enrolment.id;
    END IF;
  ELSE
    v_effective := 'now';
    -- The contested insert last (L3): one enrolment per customer (BR-5.1).
    INSERT INTO savings.enrolments (merchant_id, customer_id, package_id, enrolled_by_membership_id)
    VALUES (v_merchant, v_customer.id, p_package_id, v_actor);
  END IF;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'savings.customer_enrolled', 'customer',
          v_customer.id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('packageId', p_package_id::text, 'effective', v_effective));
  RETURN QUERY SELECT 'ok', e.customer_id, e.package_id, e.next_package_id, v_effective, e.enrolled_at, e.updated_at
                 FROM savings.enrolments e WHERE e.customer_id = v_customer.id;
END
$function$;

CREATE OR REPLACE FUNCTION savings.summary_of(p_merchant_id uuid, p_customer_id uuid)
 RETURNS TABLE(customer_id uuid, package_id uuid, next_package_id uuid, enrolled_at timestamp with time zone, cycle_number integer, cycle_starts_on date, cycle_ends_on date, savings_minor bigint, target_minor bigint, pending_minor bigint, goal_amount_minor bigint, goal_date date)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT p_customer_id, e.package_id, e.next_package_id, e.enrolled_at, y.number, y.starts_on, y.ends_on,
         coalesce((SELECT p.balance_minor FROM ledger.accounts a
                     JOIN ledger.balance_projection p ON p.merchant_id = a.merchant_id AND p.account_id = a.id
                    WHERE a.merchant_id = p_merchant_id AND a.code = '2100' AND a.subject_type = 'customer'
                      AND a.subject_id = p_customer_id), 0),
         coalesce((SELECT p.balance_minor FROM ledger.accounts a
                     JOIN ledger.balance_projection p ON p.merchant_id = a.merchant_id AND p.account_id = a.id
                    WHERE a.merchant_id = p_merchant_id AND a.code = '2110' AND a.subject_type = 'customer'
                      AND a.subject_id = p_customer_id), 0),
         (SELECT coalesce(sum(x.amount_minor), 0)::bigint FROM savings.collections x
           WHERE x.merchant_id = p_merchant_id AND x.customer_id = p_customer_id AND x.status = 'recorded'),
         g.goal_amount_minor, g.goal_date
    FROM (SELECT 1) one
    LEFT JOIN savings.enrolments e ON e.merchant_id = p_merchant_id AND e.customer_id = p_customer_id
    LEFT JOIN LATERAL (SELECT c.number, c.starts_on, c.ends_on FROM savings.cycles c
                        WHERE c.merchant_id = p_merchant_id AND c.customer_id = p_customer_id AND c.voided_at IS NULL
                        ORDER BY c.number DESC LIMIT 1) y ON true
    LEFT JOIN savings.target_goals g ON g.merchant_id = p_merchant_id AND g.customer_id = p_customer_id;
$function$;

CREATE OR REPLACE FUNCTION savings.agent_collection_totals(p_session_id uuid)
 RETURNS TABLE(day date, today_minor bigint, today_count integer, waiting_minor bigint, waiting_count integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT util.wat_date(),
         coalesce(sum(x.amount_minor) FILTER (WHERE x.collected_on = util.wat_date() AND x.status <> 'cancelled'), 0)::bigint,
         (count(x.id) FILTER (WHERE x.collected_on = util.wat_date() AND x.status <> 'cancelled'))::integer,
         coalesce(sum(x.amount_minor) FILTER (WHERE x.status = 'recorded'), 0)::bigint,
         (count(x.id) FILTER (WHERE x.status = 'recorded'))::integer
    FROM identity.session_authority(p_session_id) s
    LEFT JOIN savings.collections x ON x.merchant_id = s.merchant_id AND x.agent_membership_id = s.membership_id
                                   AND (x.collected_on = util.wat_date() OR x.status = 'recorded')
                                   AND NOT EXISTS (SELECT 1 FROM savings.reversals r
                                                    WHERE r.merchant_id = s.merchant_id AND r.subject_type = 'savings_collection' AND r.subject_id = x.id)
   WHERE s.audience = 'agent'
   GROUP BY s.membership_id;
$function$;

-- The words given for an undoing go with the customer's details, as the other typed words do. Each removal as it stood
-- before, with that alone added.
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
  IF EXISTS (SELECT 1 FROM ledger.balance_projection p WHERE p.account_id = ANY (v_accounts) AND p.balance_minor <> 0)
  THEN
    RETURN QUERY SELECT * FROM customers.customer_result('balance_not_zero', NULL);
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM savings.collections x
              WHERE x.merchant_id = v_merchant AND x.customer_id = v_customer.id AND x.status = 'recorded') THEN
    RETURN QUERY SELECT * FROM customers.customer_result('balance_not_zero', NULL);
    RETURN;
  END IF;
  UPDATE customers.customers c
     SET full_name = 'Removed customer', phone = NULL, email = NULL, address = NULL, nickname = NULL,
         identity_id = NULL, status = 'anonymised', deactivated_at = NULL, anonymised_at = now(), updated_at = now()
   WHERE c.id = v_customer.id;
  UPDATE customers.assignments a SET ended_at = now(), ended_by_membership_id = v_actor
   WHERE a.customer_id = v_customer.id AND a.ended_at IS NULL;
  UPDATE customers.app_invitations a SET revoked_at = now()
   WHERE a.customer_id = v_customer.id AND a.accepted_at IS NULL AND a.revoked_at IS NULL;
  UPDATE savings.opening_balances o SET reason = NULL, reversal_reason = NULL
   WHERE o.customer_id = v_customer.id;
  UPDATE savings.reversals o SET reason = NULL
   WHERE o.merchant_id = v_merchant AND o.customer_id = v_customer.id;
  UPDATE tenancy.confirmation_requests r
     SET reason = 'Removed with the customer''s details',
         status = CASE WHEN r.status = 'waiting' THEN 'stale' ELSE r.status END,
         decided_at = coalesce(r.decided_at, now())
   WHERE r.merchant_id = v_merchant AND r.about_customer_id = v_customer.id;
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
  v_was_removed boolean;
  v_money_left boolean;
BEGIN
  SELECT * INTO v_customer FROM customers.customers c WHERE c.id = p_customer_id;
  SELECT array_agg(a.id ORDER BY a.id) INTO v_accounts FROM ledger.accounts a
   WHERE a.merchant_id = v_customer.merchant_id AND a.subject_type = 'customer' AND a.subject_id = v_customer.id;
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
  UPDATE savings.reversals o SET reason = NULL
   WHERE o.merchant_id = v_customer.merchant_id AND o.customer_id = v_customer.id;
  UPDATE tenancy.confirmation_requests r
     SET reason = 'Removed with the customer''s details',
         status = CASE WHEN r.status = 'waiting' THEN 'stale' ELSE r.status END,
         decided_at = coalesce(r.decided_at, now())
   WHERE r.merchant_id = v_customer.merchant_id AND r.about_customer_id = v_customer.id;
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
  UPDATE customers.customers c
     SET settlement_open_at = CASE WHEN v_money_left THEN coalesce(c.settlement_open_at, now()) END
   WHERE c.id = v_customer.id;
  RETURN CASE WHEN v_money_left THEN 'money_left' WHEN v_was_removed THEN 'already' ELSE 'removed' END;
END
$function$;
