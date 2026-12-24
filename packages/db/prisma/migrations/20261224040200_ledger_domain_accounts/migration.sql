-- Accounts that only AlphaKolect's own commands post to. Records elsewhere (collections, loans, investments) must
-- stay equal to them, so nobody posts to them by hand: not in a manual journal entry, and not by classifying money
-- received. Reversing a manual entry made before this is still possible (ledger.reverse_entry is unchanged).
--
-- 2100 and 2110 (customer savings) stay open for now: a manual entry is the only way to record a customer's opening
-- balance until a command for it exists.

-- The column has no default once filled: whoever adds an account to the chart says which it is.
ALTER TABLE ledger.chart_template ADD COLUMN domain_posted boolean NOT NULL DEFAULT false;
ALTER TABLE ledger.chart_template ALTER COLUMN domain_posted DROP DEFAULT;
UPDATE ledger.chart_template SET domain_posted = true
 WHERE ledger_kind = 'merchant' AND code IN ('1210', '1300', '2120', '2190', '2300', '2310');

-- A third column, to name the refused account, so the function is made again.
DROP FUNCTION ledger.post_manual_entry(uuid, text, text, date, text, jsonb, text, text, text);
CREATE FUNCTION ledger.post_manual_entry(p_session_id uuid, p_idempotency_key text, p_fingerprint text, p_effective_date date, p_narrative text, p_lines jsonb, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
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
  IF p_effective_date IS NULL OR p_effective_date > current_date
     OR char_length(coalesce(btrim(p_narrative), '')) NOT BETWEEN 1 AND 500 THEN
    RETURN QUERY SELECT 'invalid', NULL::uuid, NULL::text;
    RETURN;
  END IF;
  SELECT l.id INTO v_ledger FROM ledger.ledgers l WHERE l.merchant_id = v_merchant;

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

REVOKE ALL ON FUNCTION ledger.post_manual_entry(uuid, text, text, date, text, jsonb, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ledger.post_manual_entry(uuid, text, text, date, text, jsonb, text, text, text) TO alphakolect_app;

-- Money received cannot be classified into one of these accounts either (only the refused set changes).
CREATE OR REPLACE FUNCTION payments.classify_receipt(p_session_id uuid, p_receipt_id uuid, p_account_id uuid, p_note text DEFAULT NULL::text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, id uuid, amount_minor bigint, classified_account_id uuid, classified_note text, classified_at timestamp with time zone, received_at timestamp with time zone, created_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_merchant uuid;
  v_actor uuid;
  v_actor_identity uuid;
  v_actor_role uuid;
  v_receipt payments.receipts%ROWTYPE;
  v_ledger uuid;
  v_holding uuid;
  v_account ledger.accounts%ROWTYPE;
  v_accounts uuid[];
  v_post record;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::bigint, NULL::uuid, NULL::text, NULL::timestamptz,
                        NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;
  SELECT * INTO v_receipt FROM payments.receipts r WHERE r.id = p_receipt_id AND r.merchant_id = v_merchant;
  SELECT l.id INTO v_ledger FROM ledger.ledgers l WHERE l.merchant_id = v_merchant;
  SELECT a.id INTO v_holding FROM ledger.accounts a
   WHERE a.ledger_id = v_ledger AND a.code = '2290' AND a.subject_type IS NULL;
  SELECT * INTO v_account FROM ledger.accounts a WHERE a.id = p_account_id AND a.ledger_id = v_ledger;
  v_accounts := ARRAY[v_holding, v_account.id];
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM ledger.lock_projections(NULL, v_accounts);
  PERFORM 1 FROM payments.receipts r WHERE r.id = v_receipt.id FOR NO KEY UPDATE;
  IF tenancy.assert_authority(p_session_id, 'merchant.wallet.classify') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::bigint, NULL::uuid, NULL::text, NULL::timestamptz,
                        NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;
  SELECT * INTO v_receipt FROM payments.receipts r WHERE r.id = v_receipt.id;
  IF v_receipt.id IS NULL THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid, NULL::bigint, NULL::uuid, NULL::text, NULL::timestamptz,
                        NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;
  IF p_note IS NOT NULL AND char_length(btrim(p_note)) NOT BETWEEN 1 AND 300 THEN
    RETURN QUERY SELECT 'invalid', NULL::uuid, NULL::bigint, NULL::uuid, NULL::text, NULL::timestamptz,
                        NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;
  IF v_receipt.classified_at IS NOT NULL THEN
    RETURN QUERY SELECT 'invalid_status', NULL::uuid, NULL::bigint, NULL::uuid, NULL::text, NULL::timestamptz,
                        NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;
  -- The business's own account, active: not the wallet or the holding account, not a sub-account of a customer or an
  -- agent, not a control account whose balance lives in sub-accounts.
  IF v_account.id IS NULL OR v_account.status <> 'active' OR v_account.code IN ('1100', '2290')
     OR v_account.subject_type IS NOT NULL
     OR EXISTS (SELECT 1 FROM ledger.chart_template t
                 WHERE t.ledger_kind = 'merchant' AND t.code = v_account.code
                   AND (t.subject_type IS NOT NULL OR t.domain_posted)) THEN
    RETURN QUERY SELECT 'invalid_account', NULL::uuid, NULL::bigint, NULL::uuid, NULL::text, NULL::timestamptz,
                        NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;
  SELECT * INTO v_post
    FROM ledger.post_entry_locked(v_ledger, 'payments.receipt.' || v_receipt.id::text || '.classified',
                                  'payments.receipt_classified', current_date,
                                  coalesce(btrim(p_note), 'Money received, classified'), 'payments_receipt',
                                  v_receipt.id::text,
                                  jsonb_build_array(
                                    jsonb_build_object('accountId', v_holding::text, 'side', 'debit',
                                                       'amountMinor', v_receipt.amount_minor::text),
                                    jsonb_build_object('accountId', v_account.id::text, 'side', 'credit',
                                                       'amountMinor', v_receipt.amount_minor::text)),
                                  v_actor_identity, v_actor);
  IF v_post.outcome IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'payments: receipt % was not classified (%)', v_receipt.id, v_post.outcome;
  END IF;
  UPDATE payments.receipts r
     SET classified_account_id = v_account.id, classified_entry_id = v_post.entry_id, classified_note = btrim(p_note),
         classified_by = v_actor, classified_at = now()
   WHERE r.id = v_receipt.id;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'payments.receipt_classified', 'payments_receipt',
          v_receipt.id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('accountId', v_account.id::text, 'amountMinor', v_receipt.amount_minor::text));
  RETURN QUERY SELECT 'ok', r.id, r.amount_minor, r.classified_account_id, r.classified_note, r.classified_at,
                      t.occurred_at, r.created_at
                 FROM payments.receipts r
                 JOIN payments.provider_transactions t ON t.id = r.transaction_id
                WHERE r.id = v_receipt.id;
END
$function$;
