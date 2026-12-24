-- The savings a customer already had when the business started using AlphaKolect: recorded by the owner, with a
-- reason. Dr 3200 Opening balances / Cr the customer's 2100 or 2110: it records what is owed and claims no cash.
-- One standing opening per customer and wallet; a mistake is reversed, with a reason, and may then be recorded again.
-- A first opening only on a wallet with no history, so that nothing already entered is counted twice. A later one
-- replaces the last, reversed, and says so: original, reversal and replacement stay readable as one chain. The database
-- cannot judge whether the new amount is right.
-- Forward-only.

INSERT INTO identity.permission_catalog (identifier, scope, grantable, description) VALUES
  ('merchant.savings.opening', 'merchant', false,
   'Record the savings a customer already had before the business used AlphaKolect, and reverse a mistake. Owner only.');

INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('savings.opening_balance_recorded', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "wallet": {"type": "string", "max": 16}, "amountMinor": {"type": "string", "max": 20}, "replacesId": {"type": "string", "max": 36}, "replacedAmountMinor": {"type": "string", "max": 20}, "reversalEntryId": {"type": "string", "max": 36}}'),
  ('savings.opening_balance_reversed', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "wallet": {"type": "string", "max": 16}, "amountMinor": {"type": "string", "max": 20}}'),
  ('savings.opening_balance_recorded', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}'),
  ('savings.opening_balance_reversed', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}');

-- It posts to the ledger, so it forces a second factor like the other money permissions.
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
               'merchant.savings.opening'])
    ELSE false
  END;
$fn$;

CREATE TABLE savings.opening_balances (
  id                        uuid NOT NULL DEFAULT util.uuid_v7(),
  merchant_id               uuid NOT NULL,
  customer_id               uuid NOT NULL,
  wallet                    text NOT NULL,
  amount_minor              bigint NOT NULL,
  -- The owner's words. Cleared, with the reversal's, when the customer is anonymised.
  reason                    text,
  entry_id                  uuid NOT NULL,
  recorded_by_membership_id uuid NOT NULL,
  idem_key                  text NOT NULL,
  created_at                timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reversed_at               timestamptz(6),
  reversed_by_membership_id uuid,
  reversal_reason           text,
  reversal_entry_id         uuid,
  -- The reversed opening of the same wallet that this one replaces.
  replaces_id               uuid,
  CONSTRAINT opening_balances_pkey PRIMARY KEY (id),
  CONSTRAINT opening_balances_merchant_id_id_key UNIQUE (merchant_id, id),
  CONSTRAINT opening_balances_actor_key UNIQUE (merchant_id, recorded_by_membership_id, idem_key),
  CONSTRAINT opening_balances_merchant_fkey FOREIGN KEY (merchant_id) REFERENCES tenancy.merchants (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT opening_balances_customer_fkey FOREIGN KEY (merchant_id, customer_id)
    REFERENCES customers.customers (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT opening_balances_recorded_by_fkey FOREIGN KEY (merchant_id, recorded_by_membership_id)
    REFERENCES tenancy.merchant_memberships (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT opening_balances_reversed_by_fkey FOREIGN KEY (merchant_id, reversed_by_membership_id)
    REFERENCES tenancy.merchant_memberships (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT opening_balances_entry_fkey FOREIGN KEY (merchant_id, entry_id)
    REFERENCES ledger.journal_entries (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT opening_balances_reversal_entry_fkey FOREIGN KEY (merchant_id, reversal_entry_id)
    REFERENCES ledger.journal_entries (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT opening_balances_replaces_fkey FOREIGN KEY (merchant_id, replaces_id)
    REFERENCES savings.opening_balances (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT opening_balances_replaces_other CHECK (replaces_id <> id),
  CONSTRAINT opening_balances_wallet_valid CHECK (wallet IN ('savings', 'target_savings')),
  CONSTRAINT opening_balances_amount_valid CHECK (amount_minor BETWEEN 1 AND 10000000000000),
  CONSTRAINT opening_balances_reason_valid CHECK (char_length(btrim(reason)) BETWEEN 1 AND 300),
  CONSTRAINT opening_balances_key_valid CHECK (idem_key ~ '^[\x21-\x7e]{1,255}$'),
  CONSTRAINT opening_balances_reversal_whole CHECK (
    (reversed_at IS NULL) = (reversed_by_membership_id IS NULL)
    AND (reversed_at IS NULL) = (reversal_entry_id IS NULL)
    AND (reversal_reason IS NULL OR reversed_at IS NOT NULL)),
  CONSTRAINT opening_balances_reversal_reason_valid CHECK (
    reversal_reason IS NULL OR char_length(btrim(reversal_reason)) BETWEEN 1 AND 300)
);
CREATE INDEX opening_balances_customer_idx ON savings.opening_balances (customer_id, created_at, id);
-- No duplicate opening: at most one that has not been reversed.
CREATE UNIQUE INDEX opening_balances_standing_key ON savings.opening_balances (customer_id, wallet)
  WHERE reversed_at IS NULL;
-- One chain per wallet: an opening is replaced once.
CREATE UNIQUE INDEX opening_balances_replaces_key ON savings.opening_balances (replaces_id);

ALTER TABLE savings.opening_balances ENABLE ROW LEVEL SECURITY;
CREATE POLICY opening_balances_app_own_tenant ON savings.opening_balances TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
CREATE POLICY opening_balances_readonly_all ON savings.opening_balances FOR SELECT TO alphakolect_readonly USING (true);
REVOKE ALL ON savings.opening_balances FROM alphakolect_app;
-- The reasons are the owner's words about a customer: reporting does not read them.
GRANT SELECT (id, merchant_id, customer_id, wallet, amount_minor, entry_id, recorded_by_membership_id, idem_key,
              created_at, reversed_at, reversed_by_membership_id, reversal_entry_id, replaces_id)
  ON savings.opening_balances TO alphakolect_readonly;

-- A command's answer: the row it wrote, or none with a refusal.
CREATE FUNCTION savings.opening_balance_result(p_outcome text, p_id uuid)
 RETURNS TABLE(outcome text, id uuid, customer_id uuid, wallet text, amount_minor bigint, reason text,
               entry_id uuid, created_at timestamp with time zone, reversed_at timestamp with time zone,
               reversal_reason text, replaces_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT p_outcome, o.id, o.customer_id, o.wallet, o.amount_minor, o.reason, o.entry_id, o.created_at,
         o.reversed_at, o.reversal_reason, o.replaces_id
    FROM (SELECT 1) one LEFT JOIN savings.opening_balances o ON o.id = p_id;
$function$;

-- Outcomes: 'ok', 'replayed', 'key_reused', 'forbidden', 'not_found', 'invalid', 'invalid_status' (the customer is not
-- active), 'already_recorded' (a standing opening exists for the wallet), 'wallet_in_use' (the wallet has had an entry
-- and never an opening).
CREATE FUNCTION savings.record_opening_balance(p_session_id uuid, p_customer_id uuid, p_wallet text, p_amount_minor bigint, p_reason text, p_idem_key text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, id uuid, customer_id uuid, wallet text, amount_minor bigint, reason text,
               entry_id uuid, created_at timestamp with time zone, reversed_at timestamp with time zone,
               reversal_reason text, replaces_id uuid)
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
  v_customer customers.customers%ROWTYPE;
  v_existing savings.opening_balances%ROWTYPE;
  v_replaced savings.opening_balances%ROWTYPE;
  v_savings uuid;
  v_against uuid;
  v_id uuid;
  v_post record;
  v_outcome text;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT * FROM savings.opening_balance_result('forbidden', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_customer FROM customers.customers c WHERE c.id = p_customer_id AND c.merchant_id = v_merchant;
  SELECT l.id INTO v_ledger FROM ledger.ledgers l WHERE l.merchant_id = v_merchant;
  SELECT a.id INTO v_savings FROM ledger.accounts a
   WHERE a.ledger_id = v_ledger AND a.subject_type = 'customer' AND a.subject_id = v_customer.id
     AND a.code = CASE p_wallet WHEN 'savings' THEN '2100' WHEN 'target_savings' THEN '2110' END;
  SELECT a.id INTO v_against FROM ledger.accounts a
   WHERE a.ledger_id = v_ledger AND a.subject_type IS NULL AND a.code = '3200';
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  -- The customer's wallet is held: a second opening for it waits here, and a status change holds it too (P7-13).
  PERFORM ledger.lock_projections(NULL, ARRAY[v_savings, v_against]);
  IF tenancy.assert_authority(p_session_id, 'merchant.savings.opening') <> 'ok' THEN
    RETURN QUERY SELECT * FROM savings.opening_balance_result('forbidden', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_existing FROM savings.opening_balances o
   WHERE o.merchant_id = v_merchant AND o.recorded_by_membership_id = v_actor AND o.idem_key = p_idem_key;
  IF v_existing.id IS NOT NULL THEN
    IF v_existing.customer_id = p_customer_id AND v_existing.wallet = p_wallet
       AND v_existing.amount_minor = p_amount_minor
       AND v_existing.reason = btrim(p_reason) THEN
      RETURN QUERY SELECT * FROM savings.opening_balance_result('replayed', v_existing.id);
    ELSE
      RETURN QUERY SELECT * FROM savings.opening_balance_result('key_reused', NULL);
    END IF;
    RETURN;
  END IF;
  IF coalesce(p_wallet, '') NOT IN ('savings', 'target_savings')
     OR p_amount_minor IS NULL OR p_amount_minor NOT BETWEEN 1 AND 10000000000000
     OR char_length(coalesce(btrim(p_reason), '')) NOT BETWEEN 1 AND 300
     OR coalesce(p_idem_key, '') !~ '^[\x21-\x7e]{1,255}$' THEN
    RETURN QUERY SELECT * FROM savings.opening_balance_result('invalid', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_customer FROM customers.customers c WHERE c.id = v_customer.id;
  IF v_customer.id IS NULL THEN
    RETURN QUERY SELECT * FROM savings.opening_balance_result('not_found', NULL);
    RETURN;
  END IF;
  IF v_customer.status <> 'active' THEN
    RETURN QUERY SELECT * FROM savings.opening_balance_result('invalid_status', NULL);
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM savings.opening_balances o
              WHERE o.customer_id = v_customer.id AND o.wallet = p_wallet AND o.reversed_at IS NULL) THEN
    RETURN QUERY SELECT * FROM savings.opening_balance_result('already_recorded', NULL);
    RETURN;
  END IF;
  -- A wallet with history may already hold this money: it waits for a migration procedure of its own. One that was
  -- opened before was unused then, so it may be opened again after the reversal. The wallet is locked above.
  IF NOT EXISTS (SELECT 1 FROM savings.opening_balances o
                  WHERE o.customer_id = v_customer.id AND o.wallet = p_wallet)
     AND EXISTS (SELECT 1 FROM ledger.journal_lines j WHERE j.account_id = v_savings) THEN
    RETURN QUERY SELECT * FROM savings.opening_balance_result('wallet_in_use', NULL);
    RETURN;
  END IF;
  -- The end of this wallet's chain, if it has one: reversed, as none is standing.
  SELECT * INTO v_replaced FROM savings.opening_balances o
   WHERE o.customer_id = v_customer.id AND o.wallet = p_wallet
     AND NOT EXISTS (SELECT 1 FROM savings.opening_balances n WHERE n.replaces_id = o.id);
  v_id := util.uuid_v7();
  -- The posting and the record together: a key taken meanwhile for another customer undoes both.
  BEGIN
    SELECT * INTO v_post
      FROM ledger.post_entry_locked(v_ledger, 'savings.opening.' || v_id::text || '.recorded',
                                    'savings.opening_balance', util.wat_date(),
                                    CASE p_wallet WHEN 'savings' THEN 'Opening savings balance'
                                                  ELSE 'Opening target savings balance' END,
                                    'savings_opening_balance', v_id::text,
                                    jsonb_build_array(
                                      jsonb_build_object('accountId', v_against::text, 'side', 'debit',
                                                         'amountMinor', p_amount_minor::text),
                                      jsonb_build_object('accountId', v_savings::text, 'side', 'credit',
                                                         'amountMinor', p_amount_minor::text)),
                                    v_actor_identity, v_actor);
    IF v_post.outcome IS DISTINCT FROM 'ok' THEN
      RAISE EXCEPTION 'savings: opening balance % was not posted (%)', v_id, v_post.outcome;
    END IF;
    INSERT INTO savings.opening_balances
      (id, merchant_id, customer_id, wallet, amount_minor, reason, entry_id, recorded_by_membership_id, idem_key,
       replaces_id)
    VALUES (v_id, v_merchant, v_customer.id, p_wallet, p_amount_minor, btrim(p_reason), v_post.entry_id, v_actor,
            p_idem_key, v_replaced.id);
    v_outcome := 'ok';
  EXCEPTION WHEN unique_violation THEN
    v_outcome := 'key_reused';
  END;
  IF v_outcome <> 'ok' THEN
    RETURN QUERY SELECT * FROM savings.opening_balance_result(v_outcome, NULL);
    RETURN;
  END IF;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'savings.opening_balance_recorded',
          'savings_opening_balance', v_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('customerId', v_customer.id::text, 'wallet', p_wallet,
                             'amountMinor', p_amount_minor::text)
          -- A replacement records the chain: what it replaces, that one's amount and its reversal's entry.
          || CASE WHEN v_replaced.id IS NULL THEN '{}'::jsonb
                  ELSE jsonb_build_object('replacesId', v_replaced.id::text,
                                          'replacedAmountMinor', v_replaced.amount_minor::text,
                                          'reversalEntryId', v_replaced.reversal_entry_id::text) END);
  RETURN QUERY SELECT * FROM savings.opening_balance_result('ok', v_id);
END
$function$;

-- Outcomes: 'ok', 'replayed' (the same person's same reversal again), 'forbidden', 'not_found', 'invalid',
-- 'already_reversed', 'invalid_status' (the customer is not active), 'insufficient_balance' (the wallet no longer
-- holds the amount).
CREATE FUNCTION savings.reverse_opening_balance(p_session_id uuid, p_opening_balance_id uuid, p_reason text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, id uuid, customer_id uuid, wallet text, amount_minor bigint, reason text,
               entry_id uuid, created_at timestamp with time zone, reversed_at timestamp with time zone,
               reversal_reason text, replaces_id uuid)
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
  v_opening savings.opening_balances%ROWTYPE;
  v_accounts uuid[];
  v_post record;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT * FROM savings.opening_balance_result('forbidden', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_opening FROM savings.opening_balances o
   WHERE o.id = p_opening_balance_id AND o.merchant_id = v_merchant;
  SELECT l.id INTO v_ledger FROM ledger.ledgers l WHERE l.merchant_id = v_merchant;
  SELECT array_agg(j.account_id ORDER BY j.account_id) INTO v_accounts
    FROM ledger.journal_lines j WHERE j.entry_id = v_opening.entry_id;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM ledger.lock_projections(NULL, v_accounts);
  PERFORM 1 FROM savings.opening_balances o WHERE o.id = v_opening.id FOR NO KEY UPDATE;
  IF tenancy.assert_authority(p_session_id, 'merchant.savings.opening') <> 'ok' THEN
    RETURN QUERY SELECT * FROM savings.opening_balance_result('forbidden', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_opening FROM savings.opening_balances o WHERE o.id = v_opening.id;
  IF v_opening.id IS NULL THEN
    RETURN QUERY SELECT * FROM savings.opening_balance_result('not_found', NULL);
    RETURN;
  END IF;
  IF char_length(coalesce(btrim(p_reason), '')) NOT BETWEEN 1 AND 300 THEN
    RETURN QUERY SELECT * FROM savings.opening_balance_result('invalid', NULL);
    RETURN;
  END IF;
  IF v_opening.reversed_at IS NOT NULL THEN
    IF v_opening.reversed_by_membership_id = v_actor AND v_opening.reversal_reason = btrim(p_reason) THEN
      RETURN QUERY SELECT * FROM savings.opening_balance_result('replayed', v_opening.id);
    ELSE
      RETURN QUERY SELECT * FROM savings.opening_balance_result('already_reversed', NULL);
    END IF;
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM customers.customers c WHERE c.id = v_opening.customer_id AND c.status = 'active') THEN
    RETURN QUERY SELECT * FROM savings.opening_balance_result('invalid_status', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_post
    FROM ledger.post_reversal_locked(v_ledger, v_opening.entry_id, 'savings.opening.' || v_opening.id::text || '.reversed',
                                     util.wat_date(), 'Opening savings balance reversed', v_actor_identity, v_actor);
  IF v_post.outcome = 'insufficient_balance' THEN
    RETURN QUERY SELECT * FROM savings.opening_balance_result('insufficient_balance', NULL);
    RETURN;
  ELSIF v_post.outcome IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'savings: opening balance % was not reversed (%)', v_opening.id, v_post.outcome;
  END IF;
  UPDATE savings.opening_balances o
     SET reversed_at = now(), reversed_by_membership_id = v_actor, reversal_reason = btrim(p_reason),
         reversal_entry_id = v_post.entry_id
   WHERE o.id = v_opening.id;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'savings.opening_balance_reversed',
          'savings_opening_balance', v_opening.id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('customerId', v_opening.customer_id::text, 'wallet', v_opening.wallet,
                             'amountMinor', v_opening.amount_minor::text));
  RETURN QUERY SELECT * FROM savings.opening_balance_result('ok', v_opening.id);
END
$function$;

-- A customer's openings, oldest first, the reversed ones included.
CREATE FUNCTION savings.list_opening_balances(p_session_id uuid, p_customer_id uuid)
 RETURNS TABLE(id uuid, customer_id uuid, wallet text, amount_minor bigint, reason text, entry_id uuid,
               created_at timestamp with time zone, reversed_at timestamp with time zone, reversal_reason text,
               replaces_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT o.id, o.customer_id, o.wallet, o.amount_minor, o.reason, o.entry_id, o.created_at, o.reversed_at,
         o.reversal_reason, o.replaces_id
    FROM identity.session_authority(p_session_id) s
    JOIN savings.opening_balances o ON o.merchant_id = s.merchant_id AND o.customer_id = p_customer_id
   WHERE s.audience = 'merchant' AND 'merchant.savings.opening' = ANY (s.permissions)
   ORDER BY o.created_at, o.id;
$function$;

-- Reconciliation (operator; read only): the businesses whose standing openings differ from what the command posted to
-- 3200 (its own entries and their reversals; the owner's journal entries there are not openings).
CREATE FUNCTION savings.verify_opening_balances()
 RETURNS TABLE(merchant_id uuid, standing_minor numeric, posted_minor numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  WITH standing AS (
    SELECT o.merchant_id, sum(o.amount_minor) AS minor
      FROM savings.opening_balances o WHERE o.reversed_at IS NULL GROUP BY 1),
  posted AS (
    SELECT j.merchant_id, sum(CASE j.side WHEN 'debit' THEN j.amount_minor ELSE -j.amount_minor END) AS minor
      FROM ledger.journal_entries e
      LEFT JOIN ledger.journal_entries r ON r.id = e.reverses_entry_id
      JOIN ledger.journal_lines j ON j.entry_id = e.id
      JOIN ledger.accounts a ON a.id = j.account_id AND a.code = '3200' AND a.subject_type IS NULL
     WHERE coalesce(r.source_type, e.source_type) = 'savings_opening_balance'
     GROUP BY 1)
  SELECT coalesce(s.merchant_id, p.merchant_id), coalesce(s.minor, 0), coalesce(p.minor, 0)
    FROM standing s FULL JOIN posted p ON p.merchant_id = s.merchant_id
   WHERE coalesce(s.minor, 0) <> coalesce(p.minor, 0)
   ORDER BY 1;
$function$;
REVOKE ALL ON FUNCTION savings.verify_opening_balances() FROM PUBLIC;

REVOKE ALL ON FUNCTION savings.opening_balance_result(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION savings.record_opening_balance(uuid, uuid, text, bigint, text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION savings.reverse_opening_balance(uuid, uuid, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION savings.list_opening_balances(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION savings.record_opening_balance(uuid, uuid, text, bigint, text, text, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION savings.reverse_opening_balance(uuid, uuid, text, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION savings.list_opening_balances(uuid, uuid) TO alphakolect_app;
