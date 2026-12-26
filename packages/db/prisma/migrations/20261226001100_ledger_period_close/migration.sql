-- Period close (PERIOD_CLOSE_CONTRACT.md): the owner closes a business's months, oldest first, once each has ended.
-- Nothing is dated into a closed month: the posting core refuses it, whatever the path, with 'period_closed'.
--
-- The months closed are exactly those up to ledger.ledgers.closed_through, so they are contiguous by construction and
-- an earlier date than the first month is closed with it.
--
-- A close and a posting are ordered by locks. A close holds the ledger's row, which a manual journal entry (the one
-- command that dates into the past) takes first; then every balance projection of the ledger, which every posting
-- holds before the core reads what is closed (a posting dated today, begun just before midnight at a month's end).
-- Reopening a month needs a second person and comes with that mechanism. Forward-only.

ALTER TABLE ledger.ledgers ADD COLUMN closed_through date;
ALTER TABLE ledger.ledgers ADD CONSTRAINT ledgers_closed_through_month_end
  CHECK (closed_through IS NULL OR extract(day FROM closed_through + 1) = 1);

INSERT INTO identity.permission_catalog (identifier, scope, grantable, description) VALUES
  ('merchant.periods.close', 'merchant', false,
   'Close a month, so that nothing more is dated into it. Owner only.');

INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('ledger.period_closed', 'success', 'atomic', 'A', '{"month": {"type": "string", "max": 7}}'),
  ('ledger.period_closed', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}');

-- It fixes the books, so it forces a second factor like the money permissions.
CREATE OR REPLACE FUNCTION "identity"."second_factor_required"(p_audience text, p_membership_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT CASE
    WHEN p_audience = 'platform' THEN true
    WHEN p_audience = 'merchant' THEN EXISTS (
      SELECT 1 FROM tenancy.merchant_memberships mm
       WHERE mm.id = p_membership_id
         AND identity.permissions_of('merchant', 'full', mm.kind, mm.id, mm.merchant_id, mm.role_id) && ARRAY[
               'merchant.members.manage', 'merchant.invitations.manage', 'merchant.roles.manage',
               'merchant.branches.manage', 'merchant.profile.update', 'merchant.ledger.manage',
               'merchant.ledger.post', 'merchant.customers.anonymise', 'merchant.remittances.approve',
               'merchant.withdrawals.create', 'merchant.wallet.classify',
               'merchant.savings.opening', 'merchant.periods.close'])
    ELSE false
  END;
$fn$;

-- The first month of a business's books that is still open: the one after the last closed, or else the month of its
-- earliest entry or, if earlier, the month its books were opened.
CREATE FUNCTION ledger.first_open_month(p_ledger_id uuid)
 RETURNS date
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT CASE WHEN l.closed_through IS NOT NULL THEN l.closed_through + 1
              ELSE (SELECT make_date(extract(year FROM d)::int, extract(month FROM d)::int, 1)
                      FROM (SELECT least(util.wat_date(l.created_at),
                                         (SELECT min(e.effective_date) FROM ledger.journal_entries e
                                           WHERE e.ledger_id = l.id)) AS d) x)
         END
    FROM ledger.ledgers l WHERE l.id = p_ledger_id;
$function$;
REVOKE ALL ON FUNCTION ledger.first_open_month(uuid) FROM PUBLIC;

-- What has been closed, the month to be closed next and whether it has ended. For a member who may read the ledger.
CREATE FUNCTION ledger.read_periods(p_session_id uuid)
 RETURNS TABLE(closed_through date, next_month date, next_has_ended boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT l.closed_through, m.month, (m.month + interval '1 month')::date <= util.wat_date()
    FROM identity.session_authority(p_session_id) s
    JOIN ledger.ledgers l ON l.merchant_id = s.merchant_id
   CROSS JOIN LATERAL (SELECT ledger.first_open_month(l.id) AS month) m
   WHERE s.audience = 'merchant' AND 'merchant.ledger.read' = ANY (s.permissions);
$function$;
REVOKE ALL ON FUNCTION ledger.read_periods(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ledger.read_periods(uuid) TO alphakolect_app;

-- Close the month beginning p_month. Outcomes: 'ok', 'replayed' (it is closed already), 'forbidden', 'invalid' (not the
-- first day of a month), 'not_ended', 'out_of_order' (an earlier month is still open).
CREATE FUNCTION ledger.close_period(p_session_id uuid, p_month date, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, closed_through date)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_merchant uuid;
  v_actor uuid;
  v_actor_identity uuid;
  v_actor_role uuid;
  v_ledger uuid;
  v_closed date;
  v_end date;
  v_accounts uuid[];
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::date;
    RETURN;
  END IF;
  SELECT l.id INTO v_ledger FROM ledger.ledgers l WHERE l.merchant_id = v_merchant;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM 1 FROM ledger.ledgers l WHERE l.id = v_ledger FOR NO KEY UPDATE;
  SELECT array_agg(p.account_id ORDER BY p.account_id) INTO v_accounts
    FROM ledger.balance_projection p WHERE p.merchant_id = v_merchant;
  PERFORM ledger.lock_projections(NULL, v_accounts);
  IF tenancy.assert_authority(p_session_id, 'merchant.periods.close') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::date;
    RETURN;
  END IF;
  SELECT l.closed_through INTO v_closed FROM ledger.ledgers l WHERE l.id = v_ledger;
  IF p_month IS NULL OR extract(day FROM p_month) <> 1 THEN
    RETURN QUERY SELECT 'invalid', v_closed;
    RETURN;
  END IF;
  v_end := (p_month + interval '1 month')::date - 1;
  IF v_end <= v_closed THEN
    RETURN QUERY SELECT 'replayed', v_closed;
    RETURN;
  END IF;
  IF v_end >= util.wat_date() THEN
    RETURN QUERY SELECT 'not_ended', v_closed;
    RETURN;
  END IF;
  IF p_month <> ledger.first_open_month(v_ledger) THEN
    RETURN QUERY SELECT 'out_of_order', v_closed;
    RETURN;
  END IF;
  UPDATE ledger.ledgers l SET closed_through = v_end WHERE l.id = v_ledger;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'ledger.period_closed', 'ledger', v_ledger::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('month', to_char(p_month, 'YYYY-MM')));
  RETURN QUERY SELECT 'ok', v_end;
END
$function$;
REVOKE ALL ON FUNCTION ledger.close_period(uuid, date, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ledger.close_period(uuid, date, text, text, text) TO alphakolect_app;

-- The posting core, as of 20261027000300_savings_review, with the closed month refused.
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
              WHERE a.id = ANY (v_accounts) AND a.subject_type = 'customer' AND c.status <> 'active') THEN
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

-- The manual entry, as of 20261224060000_financial_dates_in_lagos, ordered against a close.
CREATE OR REPLACE FUNCTION ledger.post_manual_entry(p_session_id uuid, p_idempotency_key text, p_fingerprint text, p_effective_date date, p_narrative text, p_lines jsonb, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, entry_id uuid, refused_account text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_merchant uuid;
  v_actor uuid;
  v_actor_identity uuid;
  v_actor_role uuid;
  v_claim uuid;
  v_ledger uuid;
  v_outcome text;
  v_entry uuid;
  v_refused text;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id INTO v_merchant, v_actor, v_actor_identity, v_actor_role
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::text;
    RETURN;
  END IF;
  SELECT r.id INTO v_claim FROM util.idempotency_records r
   WHERE r.merchant_id = v_merchant AND r.identity_id = v_actor_identity AND r.operation = 'ledger.manual_entry'
     AND r.idem_key = p_idempotency_key;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  IF tenancy.assert_authority(p_session_id, 'merchant.ledger.post') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::text;
    RETURN;
  END IF;
  PERFORM 1 FROM util.idempotency_records r WHERE r.id = v_claim FOR NO KEY UPDATE;
  IF NOT EXISTS (SELECT 1 FROM util.idempotency_records r
                  WHERE r.id = v_claim AND r.fingerprint = p_fingerprint AND r.state = 'in_progress') THEN
    RETURN QUERY SELECT 'not_claimed', NULL::uuid, NULL::text;
    RETURN;
  END IF;
  IF p_effective_date IS NULL OR p_effective_date > util.wat_date()
     OR char_length(coalesce(btrim(p_narrative), '')) NOT BETWEEN 1 AND 500 THEN
    RETURN QUERY SELECT 'invalid', NULL::uuid, NULL::text;
    RETURN;
  END IF;
  SELECT l.id INTO v_ledger FROM ledger.ledgers l WHERE l.merchant_id = v_merchant;
  -- A manual entry may be dated into the past: a month being closed is waited for before the projections.
  PERFORM 1 FROM ledger.ledgers l WHERE l.id = v_ledger FOR SHARE;

  -- An account a domain posts to, or one of its sub-accounts, on either side. A malformed line is left to
  -- ledger.post_entry to refuse.
  SELECT t.code || ' ' || t.name INTO v_refused
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_lines) = 'array' THEN p_lines ELSE '[]'::jsonb END) x
    JOIN ledger.accounts a
      ON a.id = CASE WHEN pg_input_is_valid(x ->> 'accountId', 'uuid') THEN (x ->> 'accountId')::uuid END
     AND a.ledger_id = v_ledger AND a.is_system
    JOIN ledger.chart_template t ON t.ledger_kind = 'merchant' AND t.code = a.code AND t.domain_posted
   ORDER BY t.code
   LIMIT 1;
  IF v_refused IS NOT NULL THEN
    RETURN QUERY SELECT 'domain_account', NULL::uuid, v_refused;
    RETURN;
  END IF;

  -- The entry's key derives from the command's (TA-6): the actor's own key space.
  SELECT r.outcome, r.entry_id INTO v_outcome, v_entry
    FROM ledger.post_entry(v_ledger, 'manual:' || v_actor_identity::text || ':' || p_idempotency_key, 'manual',
                           p_effective_date, p_narrative, NULL, NULL, p_lines, v_actor_identity, v_actor) r;
  IF v_outcome NOT IN ('ok', 'replayed') THEN
    RETURN QUERY SELECT v_outcome, NULL::uuid, NULL::text;
    RETURN;
  END IF;
  IF v_outcome = 'ok' THEN
    INSERT INTO audit.audit_events
      (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
       ip, user_agent, request_id, summary)
    VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'ledger.manual_entry_posted', 'ledger_entry',
            v_entry::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
            jsonb_build_object('entryId', v_entry::text, 'lineCount', jsonb_array_length(p_lines),
                               'totalMinor', (SELECT sum((x ->> 'amountMinor')::numeric)::text
                                                FROM jsonb_array_elements(p_lines) x WHERE x ->> 'side' = 'debit'),
                               'effectiveDate', p_effective_date::text));
  END IF;
  UPDATE util.idempotency_records r
     SET state = 'completed', completed_at = now(), response = jsonb_build_object('entryId', v_entry::text)
   WHERE r.id = v_claim;
  RETURN QUERY SELECT 'ok', v_entry, NULL::text;
END
$function$;
