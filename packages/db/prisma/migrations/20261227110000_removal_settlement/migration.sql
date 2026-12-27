-- A customer whose money came back with a restore after their details were removed keeps their right to it
-- (SECURITY_REVIEW: the independent reviewer's gate before real customers). Only customers.repeat_anonymisation opens
-- the way, and it closes when nothing is held, owed or waiting. While it is open: a payout of savings or target
-- savings, asked by one person and confirmed by another where the business has one, and the approval of collections
-- recorded before the removal. Nothing else, and no details come back.
--
-- [D] chosen under the owner's delegation; no accountant has confirmed it.

ALTER TABLE customers.customers ADD COLUMN settlement_open_at timestamptz(6);

-- Kept with the movement: was the money already handed over before the restore lost the record, or is it paid now.
ALTER TABLE savings.movements
  ADD COLUMN settlement_payment text,
  ADD COLUMN settlement_paid_on date,
  ADD CONSTRAINT movements_settlement_payment_valid CHECK (settlement_payment IN ('paid_now', 'already_paid')),
  ADD CONSTRAINT movements_settlement_date_given
    CHECK (coalesce(settlement_payment = 'already_paid', false) = (settlement_paid_on IS NOT NULL));

INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('savings.settlement_paid', 'success', 'atomic', 'A',
   '{"wallet": {"type": "string", "max": 16}, "amountMinor": {"type": "string", "max": 20}, "payment": {"type": "string", "max": 16}, "paidOn": {"type": "string", "max": 10}}');

-- Closes the way once nothing is held, owed or waiting. The caller holds the customers' rows.
CREATE FUNCTION savings.close_settlement(p_merchant_id uuid, p_customer_ids uuid[])
 RETURNS void
 LANGUAGE sql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  UPDATE customers.customers c
     SET settlement_open_at = NULL
   WHERE c.merchant_id = p_merchant_id AND c.id = ANY (p_customer_ids) AND c.settlement_open_at IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM ledger.accounts a JOIN ledger.balance_projection p ON p.account_id = a.id
                      WHERE a.merchant_id = c.merchant_id AND a.subject_type = 'customer' AND a.subject_id = c.id
                        AND p.balance_minor <> 0)
     AND NOT EXISTS (SELECT 1 FROM savings.collections x
                      WHERE x.merchant_id = c.merchant_id AND x.customer_id = c.id AND x.status = 'recorded');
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
  -- While money is left the customer can still be given it, and only then. Asked again, the first time stands.
  UPDATE customers.customers c
     SET settlement_open_at = CASE WHEN v_money_left THEN coalesce(c.settlement_open_at, now()) END
   WHERE c.id = v_customer.id;
  -- Money owed never passes quietly: said every time while it is left, however long ago the details went.
  RETURN CASE WHEN v_money_left THEN 'money_left' WHEN v_was_removed THEN 'already' ELSE 'removed' END;
END
$function$;

CREATE OR REPLACE FUNCTION ledger.post_entry_locked(p_ledger_id uuid, p_idempotency_key text, p_entry_type text, p_effective_date date, p_narrative text, p_source_type text, p_source_id text, p_lines jsonb, p_actor_identity_id uuid, p_actor_membership_id uuid, p_reverses_entry_id uuid DEFAULT NULL::uuid, p_template_version integer DEFAULT NULL::integer)
 RETURNS TABLE(outcome text, entry_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_ledger ledger.ledgers%ROWTYPE;
  v_accounts uuid[];
  v_entry uuid;
  v_same boolean;
  v_constraint text;
  v_account uuid;
BEGIN
  SELECT * INTO v_ledger FROM ledger.ledgers l WHERE l.id = p_ledger_id;
  IF v_ledger.id IS NULL THEN
    RETURN QUERY SELECT 'unknown_ledger', NULL::uuid;
    RETURN;
  END IF;

  -- The lines' shape: 2 to 200 objects, each an account id, a side and a positive amount in kobo; debits = credits.
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) NOT BETWEEN 2 AND 200
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) x
                 WHERE jsonb_typeof(x) <> 'object'
                    OR coalesce(x ->> 'accountId', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                    OR coalesce(x ->> 'side', '') NOT IN ('debit', 'credit')
                    OR coalesce(x ->> 'amountMinor', '') !~ '^[1-9][0-9]{0,17}$')
     OR p_idempotency_key IS NULL OR p_entry_type IS NULL OR p_effective_date IS NULL
     OR coalesce(btrim(p_narrative), '') = '' THEN
    RETURN QUERY SELECT 'invalid_lines', NULL::uuid;
    RETURN;
  END IF;
  IF (SELECT sum((x ->> 'amountMinor')::numeric) FILTER (WHERE x ->> 'side' = 'debit')
        IS DISTINCT FROM sum((x ->> 'amountMinor')::numeric) FILTER (WHERE x ->> 'side' = 'credit')
        FROM jsonb_array_elements(p_lines) x) THEN
    RETURN QUERY SELECT 'unbalanced', NULL::uuid;
    RETURN;
  END IF;

  -- Every account of this ledger, active, and not a control account (whose balance lives in its sub-accounts).
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) x
               LEFT JOIN ledger.accounts a ON a.id = (x ->> 'accountId')::uuid AND a.ledger_id = p_ledger_id
              WHERE a.id IS NULL) THEN
    RETURN QUERY SELECT 'unknown_account', NULL::uuid;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) x
               JOIN ledger.accounts a ON a.id = (x ->> 'accountId')::uuid
              WHERE a.status <> 'active') THEN
    RETURN QUERY SELECT 'inactive_account', NULL::uuid;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) x
               JOIN ledger.accounts a ON a.id = (x ->> 'accountId')::uuid
               JOIN ledger.chart_template t ON t.ledger_kind = v_ledger.owner_kind AND t.code = a.code
              WHERE a.is_system AND a.subject_type IS NULL AND t.subject_type IS NOT NULL) THEN
    RETURN QUERY SELECT 'control_account', NULL::uuid;
    RETURN;
  END IF;

  -- TA-7, P8 review (R2): the lines' projections, in ascending account id, re-asserted NOWAIT — the caller holds them
  -- (ledger.post_entry, or a domain command that took them in its own footprint). A projection the caller does not
  -- hold is taken at once if it is free, or the command fails (lock_not_available); it is never waited for.
  SELECT array_agg(DISTINCT (x ->> 'accountId')::uuid ORDER BY (x ->> 'accountId')::uuid) INTO v_accounts
    FROM jsonb_array_elements(p_lines) x;
  FOREACH v_account IN ARRAY v_accounts LOOP
    PERFORM 1 FROM ledger.balance_projection p WHERE p.account_id = v_account FOR NO KEY UPDATE NOWAIT;
  END LOOP;
  -- Again under the locks: an account archived while this posting waited (ledger.update_account holds the
  -- projection while it archives) is refused, not posted to.
  IF EXISTS (SELECT 1 FROM ledger.accounts a WHERE a.id = ANY (v_accounts) AND a.status <> 'active') THEN
    RETURN QUERY SELECT 'inactive_account', NULL::uuid;
    RETURN;
  END IF;
  -- P7 (owner Q8, Q9): nothing new is recorded for a customer who is deactivated or whose details were removed — read
  -- under the same locks, which removing the details also takes.
  IF EXISTS (SELECT 1 FROM ledger.accounts a
               JOIN customers.customers c ON c.merchant_id = a.merchant_id AND c.id = a.subject_id
              WHERE a.id = ANY (v_accounts) AND a.subject_type = 'customer' AND c.status <> 'active'
                -- The one exception, for a removed customer still owed money (customers.settlement_open_at): the two
                -- cash withdrawals, and what approving a collection recorded before the removal posts to them.
                AND NOT coalesce(
                      c.status = 'anonymised' AND c.settlement_open_at IS NOT NULL AND (
                        (p_source_type = 'savings_movement'
                         AND p_entry_type IN ('withdrawal.savings_cash', 'withdrawal.target_cash'))
                        OR (p_source_type = 'savings_collection'
                            AND p_entry_type IN ('collection.cash_confirmed', 'fee.first_contribution', 'fee.percentage')
                            AND EXISTS (SELECT 1 FROM savings.collections x
                                         WHERE x.merchant_id = c.merchant_id AND x.id::text = p_source_id
                                           AND x.customer_id = c.id AND x.status = 'recorded'))), false)) THEN
    RETURN QUERY SELECT 'inactive_account', NULL::uuid;
    RETURN;
  END IF;

  -- A replay: the key was used in this ledger. The same lines (and reversal) return the entry; others are refused.
  SELECT e.id INTO v_entry FROM ledger.journal_entries e
   WHERE e.ledger_id = p_ledger_id AND e.idempotency_key = p_idempotency_key;
  IF v_entry IS NOT NULL THEN
    SELECT (SELECT array_agg(s ORDER BY s) FROM (SELECT l.account_id::text || ':' || l.side || ':' || l.amount_minor::text AS s
                                                   FROM ledger.journal_lines l WHERE l.entry_id = v_entry) a)
           = (SELECT array_agg(s ORDER BY s) FROM (SELECT (x ->> 'accountId') || ':' || (x ->> 'side') || ':' || (x ->> 'amountMinor') AS s
                                                     FROM jsonb_array_elements(p_lines) x) b)
       AND (SELECT e.reverses_entry_id FROM ledger.journal_entries e WHERE e.id = v_entry)
           IS NOT DISTINCT FROM p_reverses_entry_id
      INTO v_same;
    RETURN QUERY SELECT CASE WHEN v_same THEN 'replayed' ELSE 'key_reused' END,
                        CASE WHEN v_same THEN v_entry END;
    RETURN;
  END IF;

  -- Period close: nothing new is dated into a closed month. Read here, under the projections' locks, which a close
  -- takes: a close in flight has been waited for.
  IF p_effective_date <= (SELECT l.closed_through FROM ledger.ledgers l WHERE l.id = p_ledger_id) THEN
    RETURN QUERY SELECT 'period_closed', NULL::uuid;
    RETURN;
  END IF;

  IF p_reverses_entry_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM ledger.journal_entries e WHERE e.reverses_entry_id = p_reverses_entry_id) THEN
    RETURN QUERY SELECT 'already_reversed', NULL::uuid;
    RETURN;
  END IF;

  -- The non-negative rule, on the held projections (a balance is kept in the account's normal direction).
  IF EXISTS (
    SELECT 1
      FROM (SELECT a.non_negative, p.balance_minor
                   + sum(CASE WHEN x ->> 'side' = CASE WHEN a.type IN ('asset', 'expense') THEN 'debit' ELSE 'credit' END
                              THEN (x ->> 'amountMinor')::numeric ELSE -(x ->> 'amountMinor')::numeric END) AS after
              FROM jsonb_array_elements(p_lines) x
              JOIN ledger.accounts a ON a.id = (x ->> 'accountId')::uuid
              JOIN ledger.balance_projection p ON p.account_id = a.id
             GROUP BY a.id, a.non_negative, p.balance_minor) s
     WHERE s.non_negative AND s.after < 0) THEN
    RETURN QUERY SELECT 'insufficient_balance', NULL::uuid;
    RETURN;
  END IF;

  -- The contested insert (L3: nothing is waited for after it): the key, and a reversal's original, are unique.
  BEGIN
    INSERT INTO ledger.journal_entries
      (merchant_id, ledger_id, effective_date, entry_type, narrative, source_type, source_id, idempotency_key,
       reverses_entry_id, created_by, template_version)
    VALUES (v_ledger.merchant_id, p_ledger_id, p_effective_date, p_entry_type, btrim(p_narrative), p_source_type,
            p_source_id, p_idempotency_key, p_reverses_entry_id, p_actor_identity_id, p_template_version)
    RETURNING id INTO v_entry;
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
    RETURN QUERY SELECT CASE WHEN v_constraint = 'journal_entries_reversed_once' THEN 'already_reversed'
                             ELSE 'key_reused' END, NULL::uuid;
    RETURN;
  END;
  INSERT INTO ledger.journal_lines (merchant_id, entry_id, account_id, side, amount_minor, currency)
  SELECT v_ledger.merchant_id, v_entry, (t.value ->> 'accountId')::uuid, t.value ->> 'side',
         (t.value ->> 'amountMinor')::bigint, v_ledger.currency
    FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS t
   ORDER BY t.ordinality;
  UPDATE ledger.balance_projection p
     SET balance_minor = p.balance_minor + d.delta, version = p.version + 1, updated_at = now()
    FROM (SELECT a.id,
                 sum(CASE WHEN x ->> 'side' = CASE WHEN a.type IN ('asset', 'expense') THEN 'debit' ELSE 'credit' END
                          THEN (x ->> 'amountMinor')::bigint ELSE -(x ->> 'amountMinor')::bigint END)::bigint AS delta
            FROM jsonb_array_elements(p_lines) x
            JOIN ledger.accounts a ON a.id = (x ->> 'accountId')::uuid
           GROUP BY a.id) d
   WHERE p.account_id = d.id;

  -- Owner Q4: every debit to a capital or an income account, in the activity record (one statement per event, so
  -- each names its own catalog pair).
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     summary)
  SELECT v_ledger.merchant_id, p_actor_identity_id,
         CASE WHEN p_actor_membership_id IS NOT NULL THEN 'merchant' END, p_actor_membership_id,
         'ledger.capital_debited', 'ledger_entry', v_entry::text, 'success',
         jsonb_build_object('entryId', v_entry::text, 'entryType', left(p_entry_type, 100), 'accountId', a.id::text,
                            'accountCode', a.code, 'amountMinor', t.value ->> 'amountMinor')
    FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS t
    JOIN ledger.accounts a ON a.id = (t.value ->> 'accountId')::uuid
   WHERE t.value ->> 'side' = 'debit' AND a.type = 'equity'
   ORDER BY t.ordinality;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     summary)
  SELECT v_ledger.merchant_id, p_actor_identity_id,
         CASE WHEN p_actor_membership_id IS NOT NULL THEN 'merchant' END, p_actor_membership_id,
         'ledger.income_debited', 'ledger_entry', v_entry::text, 'success',
         jsonb_build_object('entryId', v_entry::text, 'entryType', left(p_entry_type, 100), 'accountId', a.id::text,
                            'accountCode', a.code, 'amountMinor', t.value ->> 'amountMinor')
    FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS t
    JOIN ledger.accounts a ON a.id = (t.value ->> 'accountId')::uuid
   WHERE t.value ->> 'side' = 'debit' AND a.type = 'revenue'
   ORDER BY t.ordinality;

  RETURN QUERY SELECT 'ok', v_entry;
END
$function$;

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
  -- Money of a removed customer is handled only by someone who may both pay out and remove customers.
  IF EXISTS (SELECT 1 FROM customers.customers cu
              WHERE cu.merchant_id = v_merchant AND cu.id = ANY (v_customers) AND cu.settlement_open_at IS NOT NULL)
     AND (tenancy.assert_authority(p_session_id, 'merchant.withdrawals.create') <> 'ok'
          OR tenancy.assert_authority(p_session_id, 'merchant.customers.anonymise') <> 'ok') THEN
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
       AND v_collection.collected_on BETWEEN y.starts_on AND y.ends_on;
    IF v_cycle.id IS NULL THEN
      SELECT * INTO v_cycle FROM savings.cycles y
       WHERE y.merchant_id = v_merchant AND y.customer_id = v_collection.customer_id ORDER BY y.number DESC LIMIT 1;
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
  -- A removed customer still owed money is held to be changed: cancelling may leave nothing owed.
  PERFORM 1 FROM customers.customers c
   WHERE c.merchant_id = v_merchant AND c.id = v_collection.customer_id AND c.settlement_open_at IS NOT NULL
   ORDER BY c.id FOR NO KEY UPDATE;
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
  PERFORM savings.close_settlement(v_merchant, ARRAY[v_collection.customer_id]);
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

CREATE OR REPLACE FUNCTION tenancy.confirmation_permissions(p_kind text)
 RETURNS TABLE(ask text, confirm text)
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT CASE p_kind WHEN 'ledger.period_reopen' THEN 'merchant.periods.close'
                     WHEN 'savings.settlement_payout' THEN 'merchant.withdrawals.create' END,
         CASE p_kind WHEN 'ledger.period_reopen' THEN 'merchant.periods.reopen.confirm'
                     WHEN 'savings.settlement_payout' THEN 'merchant.withdrawals.create' END
   WHERE p_kind IN ('ledger.period_reopen', 'savings.settlement_payout');
$function$;

CREATE OR REPLACE FUNCTION tenancy.confirmation_branch(p_merchant_id uuid, p_subject_type text, p_subject_id text)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  -- A payout is about a customer, and so of their branch; a month belongs to none.
  SELECT (SELECT c.branch_id FROM customers.customers c
           WHERE p_subject_type = 'customer' AND c.merchant_id = p_merchant_id AND c.id::text = p_subject_id);
$function$;

CREATE OR REPLACE FUNCTION tenancy.confirmation_excluded(p_merchant_id uuid, p_kind text, p_subject_id text)
 RETURNS uuid[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  -- A payout to a removed customer is confirmed only by someone who may also remove customers.
  SELECT coalesce(
    (SELECT array_agg(mm.id) FROM tenancy.merchant_memberships mm
      WHERE p_kind = 'savings.settlement_payout' AND mm.merchant_id = p_merchant_id
        AND NOT coalesce('merchant.customers.anonymise' = ANY (tenancy.member_permissions(mm.id)), false)),
    '{}'::uuid[]);
$function$;

-- What a screen shows about a removed customer still owed money: whether the way is open, and the payout waiting.
-- No row at all for one who may not use it, or a customer outside their reach.
CREATE FUNCTION savings.settlement_of(p_session_id uuid, p_customer_id uuid)
 RETURNS TABLE(open boolean, confirmation_id uuid, wallet text, amount_minor bigint, payment text, paid_on date,
               mine boolean, may_confirm boolean, would_be_alone boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT c.settlement_open_at IS NOT NULL, w.id, r.facts ->> 'wallet', (r.facts ->> 'amountMinor')::bigint,
         r.facts ->> 'payment', (r.facts ->> 'paidOn')::date, w.mine, w.may_confirm, w.would_be_alone
    FROM identity.session_authority(p_session_id) s
    JOIN customers.customers c ON c.merchant_id = s.merchant_id AND c.id = p_customer_id
    LEFT JOIN tenancy.list_confirmations(p_session_id) w
      ON w.kind = 'savings.settlement_payout' AND w.subject_id = c.id::text AND c.settlement_open_at IS NOT NULL
    LEFT JOIN tenancy.confirmation_requests r ON r.merchant_id = c.merchant_id AND r.id = w.id
   WHERE s.audience = 'merchant'
     AND 'merchant.withdrawals.create' = ANY (s.permissions) AND 'merchant.customers.anonymise' = ANY (s.permissions)
     AND tenancy.reaches_branch(s.branch_id, c.branch_id);
$function$;

-- Ask for a payout. Nothing is posted. Outcomes: 'ok', 'forbidden', 'not_claimed', 'invalid', 'not_found', 'not_open',
-- 'insufficient_balance', 'already_waiting'.
CREATE FUNCTION savings.request_settlement(p_session_id uuid, p_customer_id uuid, p_idempotency_key text, p_fingerprint text, p_wallet text, p_amount_minor bigint, p_payment text, p_paid_on date, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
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
  v_customer customers.customers%ROWTYPE;
  v_outcome text;
  v_id uuid;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id, v.branch_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role, v_actor_branch
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  SELECT r.id INTO v_claim FROM util.idempotency_records r
   WHERE r.merchant_id = v_merchant AND r.identity_id = v_actor_identity
     AND r.operation = 'savings.settlement_request' AND r.idem_key = p_idempotency_key;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM tenancy.lock_branches(ARRAY[v_actor_branch], NULL);
  IF tenancy.assert_authority(p_session_id, 'merchant.withdrawals.create') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  PERFORM 1 FROM util.idempotency_records r WHERE r.id = v_claim FOR NO KEY UPDATE;
  IF NOT EXISTS (SELECT 1 FROM util.idempotency_records r
                  WHERE r.id = v_claim AND r.fingerprint = p_fingerprint AND r.state = 'in_progress') THEN
    RETURN QUERY SELECT 'not_claimed', NULL::uuid;
    RETURN;
  END IF;
  -- No words are typed: what is asked is these choices alone.
  IF p_wallet IS NULL OR p_wallet NOT IN ('savings', 'target')
     OR p_payment IS NULL OR p_payment NOT IN ('paid_now', 'already_paid')
     OR (p_payment = 'already_paid') <> (p_paid_on IS NOT NULL) OR p_paid_on > util.wat_date()
     OR p_amount_minor IS NULL OR p_amount_minor < 1 OR p_amount_minor > 10000000000000 THEN
    RETURN QUERY SELECT 'invalid', NULL::uuid;
    RETURN;
  END IF;
  SELECT * INTO v_customer FROM customers.customers c WHERE c.id = p_customer_id AND c.merchant_id = v_merchant;
  IF v_customer.id IS NULL OR NOT tenancy.reaches_branch(v_actor_branch, v_customer.branch_id) THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid;
    RETURN;
  END IF;
  IF v_customer.settlement_open_at IS NULL THEN
    RETURN QUERY SELECT 'not_open', NULL::uuid;
    RETURN;
  END IF;
  -- Money of a removed customer is handled only by someone who may also remove customers.
  IF tenancy.assert_authority(p_session_id, 'merchant.customers.anonymise') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  IF p_amount_minor > coalesce(
       (SELECT p.balance_minor FROM ledger.accounts a JOIN ledger.balance_projection p ON p.account_id = a.id
         WHERE a.merchant_id = v_merchant AND a.subject_type = 'customer' AND a.subject_id = v_customer.id
           AND a.code = CASE p_wallet WHEN 'savings' THEN '2100' ELSE '2110' END), 0) THEN
    RETURN QUERY SELECT 'insufficient_balance', NULL::uuid;
    RETURN;
  END IF;
  PERFORM tenancy.hold_waiting_confirmation(v_merchant, 'customer', v_customer.id::text);
  SELECT o.outcome, o.id INTO v_outcome, v_id
    FROM tenancy.open_confirmation(v_merchant, v_actor, v_actor_identity, 'savings.settlement_payout', 'customer',
                                   v_customer.id::text, 'Money owed after a restore',
                                   jsonb_build_object('wallet', p_wallet, 'amountMinor', p_amount_minor::text,
                                                      'payment', p_payment, 'paidOn', p_paid_on::text),
                                   p_ip, p_user_agent, p_request_id, v_customer.id) o;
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

-- Confirm it: every condition is checked again under the locks, and the withdrawal is posted. Outcomes: 'ok',
-- 'forbidden', 'not_claimed', tenancy.take_confirmation's and judge_confirmation's; 'changed' too when the money or the
-- customer is no longer as asked.
CREATE FUNCTION savings.confirm_settlement(p_session_id uuid, p_customer_id uuid, p_confirmation_id uuid, p_idempotency_key text, p_fingerprint text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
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
  v_asker uuid;
  v_asker_role uuid;
  v_taken record;
  v_judged record;
  v_customer customers.customers%ROWTYPE;
  v_ledger uuid;
  v_accounts uuid[];
  v_post record;
  v_id uuid;
  v_wallet text;
  v_amount bigint;
  v_payment text;
  v_paid_on date;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id, v.branch_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role, v_actor_branch
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  SELECT r.id INTO v_claim FROM util.idempotency_records r
   WHERE r.merchant_id = v_merchant AND r.identity_id = v_actor_identity
     AND r.operation = 'savings.settlement_confirm' AND r.idem_key = p_idempotency_key;
  SELECT q.requested_by_membership_id INTO v_asker FROM tenancy.confirmation_requests q
   WHERE q.id = p_confirmation_id AND q.merchant_id = v_merchant;
  SELECT * INTO v_customer FROM customers.customers c WHERE c.id = p_customer_id AND c.merchant_id = v_merchant;
  SELECT l.id INTO v_ledger FROM ledger.ledgers l WHERE l.merchant_id = v_merchant;
  SELECT array_agg(a.id ORDER BY a.id) INTO v_accounts
    FROM ledger.accounts a
   WHERE a.ledger_id = v_ledger
     AND ((a.subject_type = 'customer' AND a.subject_id = v_customer.id AND a.code IN ('2100', '2110'))
          OR (a.subject_type IS NULL AND a.code = '1200'));
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(ARRAY[v_asker], ARRAY[v_actor]);
  SELECT mm.role_id INTO v_asker_role FROM tenancy.merchant_memberships mm
   WHERE mm.id = v_asker AND mm.merchant_id = v_merchant;
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role] || v_asker_role, NULL);
  PERFORM tenancy.lock_branches(ARRAY[v_actor_branch], NULL);
  IF tenancy.assert_authority(p_session_id, 'merchant.withdrawals.create') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  PERFORM 1 FROM util.idempotency_records r WHERE r.id = v_claim FOR NO KEY UPDATE;
  IF NOT EXISTS (SELECT 1 FROM util.idempotency_records r
                  WHERE r.id = v_claim AND r.fingerprint = p_fingerprint AND r.state = 'in_progress') THEN
    RETURN QUERY SELECT 'not_claimed';
    RETURN;
  END IF;
  SELECT * INTO v_taken FROM tenancy.take_confirmation(v_merchant, p_confirmation_id, 'savings.settlement_payout');
  IF v_taken.outcome <> 'ok' THEN
    RETURN QUERY SELECT v_taken.outcome::text;
    RETURN;
  END IF;
  IF v_customer.id IS NULL OR v_taken.subject_id <> v_customer.id::text
     OR NOT tenancy.reaches_branch(v_actor_branch, v_customer.branch_id) THEN
    RETURN QUERY SELECT 'not_found';
    RETURN;
  END IF;
  IF tenancy.assert_authority(p_session_id, 'merchant.customers.anonymise') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  SELECT * INTO v_judged FROM tenancy.judge_confirmation(v_merchant, v_actor, p_confirmation_id, v_customer.branch_id,
    tenancy.confirmation_excluded(v_merchant, 'savings.settlement_payout', v_taken.subject_id));
  IF v_judged.outcome <> 'ok' THEN
    RETURN QUERY SELECT v_judged.outcome::text;
    RETURN;
  END IF;
  -- The balances, then the customer, as removing details and repeating it take them: two payouts cannot both pass.
  PERFORM ledger.lock_projections(NULL, v_accounts);
  PERFORM 1 FROM customers.customers c WHERE c.id = v_customer.id FOR NO KEY UPDATE;
  SELECT * INTO v_customer FROM customers.customers c WHERE c.id = v_customer.id;
  v_wallet := v_taken.facts ->> 'wallet';
  v_amount := (v_taken.facts ->> 'amountMinor')::bigint;
  v_payment := v_taken.facts ->> 'payment';
  v_paid_on := (v_taken.facts ->> 'paidOn')::date;
  IF v_customer.settlement_open_at IS NULL
     OR NOT tenancy.member_may(v_asker, 'merchant.customers.anonymise', v_customer.branch_id) THEN
    PERFORM tenancy.set_aside_confirmation(p_confirmation_id);
    RETURN QUERY SELECT 'changed';
    RETURN;
  END IF;
  v_id := util.uuid_v7();
  SELECT * INTO v_post
    FROM ledger.post_template_locked(v_ledger,
      CASE v_wallet WHEN 'savings' THEN 'withdrawal.savings_cash' ELSE 'withdrawal.target_cash' END,
      v_amount, jsonb_build_object('customer', v_customer.id), 'savings.movement.' || v_id::text, util.wat_date(),
      CASE v_payment WHEN 'already_paid'
           THEN 'Paid out on ' || to_char(v_paid_on, 'DD Mon YYYY') || ', before a restore; recorded again'
           ELSE 'Paid out after a restore' END,
      'savings_movement', v_id::text, v_actor_identity, v_actor);
  IF v_post.outcome = 'insufficient_balance' THEN
    PERFORM tenancy.set_aside_confirmation(p_confirmation_id);
    RETURN QUERY SELECT 'changed';
    RETURN;
  END IF;
  IF v_post.outcome IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'savings: settlement % was not posted (%)', v_id, v_post.outcome;
  END IF;
  -- One movement for one request: its key is the request's own.
  INSERT INTO savings.movements
    (id, merchant_id, customer_id, kind, amount_minor, entry_id, made_by_membership_id, idem_key, settlement_payment,
     settlement_paid_on)
  VALUES (v_id, v_merchant, v_customer.id,
          CASE v_wallet WHEN 'savings' THEN 'savings_withdrawal' ELSE 'target_withdrawal' END,
          v_amount, v_post.entry_id, v_actor, 'settlement:' || p_confirmation_id::text, v_payment, v_paid_on);
  PERFORM tenancy.complete_confirmation(p_confirmation_id, v_actor, v_actor_identity, p_ip, p_user_agent,
                                        p_request_id);
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'savings.settlement_paid', 'customer',
          v_customer.id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_strip_nulls(jsonb_build_object('wallet', v_wallet, 'amountMinor', v_amount::text,
                                               'payment', v_payment, 'paidOn', v_paid_on::text)));
  PERFORM savings.close_settlement(v_merchant, ARRAY[v_customer.id]);
  UPDATE util.idempotency_records r
     SET state = 'completed', completed_at = now(), response = jsonb_build_object('confirmationId', p_confirmation_id::text)
   WHERE r.id = v_claim;
  RETURN QUERY SELECT 'ok';
END
$function$;

-- Is this a payout request about this customer, waiting or not? Read before a withdrawal, in its transaction, so that
-- nothing else is ever withdrawn through a customer's address. A request's kind and subject never change.
CREATE FUNCTION savings.is_settlement_request(p_session_id uuid, p_customer_id uuid, p_confirmation_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM identity.session_authority(p_session_id) s
      JOIN customers.customers c ON c.merchant_id = s.merchant_id AND c.id = p_customer_id
      JOIN tenancy.confirmation_requests r ON r.merchant_id = s.merchant_id AND r.id = p_confirmation_id
       AND r.kind = 'savings.settlement_payout' AND r.subject_type = 'customer' AND r.subject_id = c.id::text
     WHERE s.audience = 'merchant' AND 'merchant.withdrawals.create' = ANY (s.permissions)
       AND tenancy.reaches_branch(s.branch_id, c.branch_id));
$function$;

REVOKE ALL ON FUNCTION savings.is_settlement_request(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION savings.is_settlement_request(uuid, uuid, uuid) TO alphakolect_app;
REVOKE ALL ON FUNCTION savings.close_settlement(uuid, uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION savings.settlement_of(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION savings.request_settlement(uuid, uuid, text, text, text, bigint, text, date, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION savings.confirm_settlement(uuid, uuid, uuid, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION savings.settlement_of(uuid, uuid) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION savings.request_settlement(uuid, uuid, text, text, text, bigint, text, date, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION savings.confirm_settlement(uuid, uuid, uuid, text, text, text, text, text) TO alphakolect_app;
