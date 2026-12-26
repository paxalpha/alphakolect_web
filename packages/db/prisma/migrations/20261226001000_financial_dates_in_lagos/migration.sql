-- Every financial date is the Lagos business date (util.wat_date()), not the database server's: for the hour after
-- midnight in Lagos the server is still on the day before, which refused a manual entry dated today and dated
-- collections, movements, payments and reversals on the previous day. Each function is as it was in the migration
-- named above it, with the server's date replaced; nothing else changes. Forward-only.
--
-- It sorts after every migration that replaces one of these functions, so that none of them puts the server's date
-- back; migrations.test.ts reads the final definitions and fails if one does.

-- ledger.post_manual_entry, as of 20261224040200_ledger_domain_accounts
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

-- ledger.post_reversal, as of 20261023000200_ledger_posting
CREATE OR REPLACE FUNCTION ledger.post_reversal(p_ledger_id uuid, p_entry_id uuid, p_idempotency_key text, p_effective_date date, p_narrative text, p_actor_identity_id uuid, p_actor_membership_id uuid)
 RETURNS TABLE(outcome text, entry_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_original ledger.journal_entries%ROWTYPE;
  v_lines jsonb;
BEGIN
  SELECT * INTO v_original FROM ledger.journal_entries e WHERE e.id = p_entry_id AND e.ledger_id = p_ledger_id;
  IF v_original.id IS NULL THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid;
    RETURN;
  END IF;
  IF v_original.reverses_entry_id IS NOT NULL THEN
    RETURN QUERY SELECT 'is_reversal', NULL::uuid;
    RETURN;
  END IF;
  SELECT jsonb_agg(jsonb_build_object('accountId', l.account_id::text,
                                      'side', CASE l.side WHEN 'debit' THEN 'credit' ELSE 'debit' END,
                                      'amountMinor', l.amount_minor::text) ORDER BY l.id)
    INTO v_lines
    FROM ledger.journal_lines l WHERE l.entry_id = p_entry_id;
  RETURN QUERY
    SELECT r.outcome, r.entry_id
      FROM ledger.post_entry(p_ledger_id, p_idempotency_key, 'reversal', coalesce(p_effective_date, util.wat_date()),
                             coalesce(nullif(btrim(p_narrative), ''), 'Reversal: ' || v_original.narrative),
                             'journal_entry', p_entry_id::text, v_lines, p_actor_identity_id, p_actor_membership_id,
                             p_entry_id) r;
END
$function$;

-- ledger.post_reversal_locked, as of 20261027000300_savings_review
CREATE OR REPLACE FUNCTION ledger.post_reversal_locked(p_ledger_id uuid, p_entry_id uuid, p_idempotency_key text, p_effective_date date, p_narrative text, p_actor_identity_id uuid, p_actor_membership_id uuid)
 RETURNS TABLE(outcome text, entry_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_original ledger.journal_entries%ROWTYPE;
  v_lines jsonb;
BEGIN
  SELECT * INTO v_original FROM ledger.journal_entries e WHERE e.id = p_entry_id AND e.ledger_id = p_ledger_id;
  IF v_original.id IS NULL THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid;
    RETURN;
  END IF;
  IF v_original.reverses_entry_id IS NOT NULL THEN
    RETURN QUERY SELECT 'is_reversal', NULL::uuid;
    RETURN;
  END IF;
  SELECT jsonb_agg(jsonb_build_object('accountId', l.account_id::text,
                                      'side', CASE l.side WHEN 'debit' THEN 'credit' ELSE 'debit' END,
                                      'amountMinor', l.amount_minor::text) ORDER BY l.id)
    INTO v_lines
    FROM ledger.journal_lines l WHERE l.entry_id = p_entry_id;
  RETURN QUERY
    SELECT r.outcome, r.entry_id
      FROM ledger.post_entry_locked(p_ledger_id, p_idempotency_key, 'reversal', coalesce(p_effective_date, util.wat_date()),
                             coalesce(nullif(btrim(p_narrative), ''), 'Reversal: ' || v_original.narrative),
                             'journal_entry', p_entry_id::text, v_lines, p_actor_identity_id, p_actor_membership_id,
                             p_entry_id) r;
END
$function$;

-- ledger.reverse_entry, as of 20261023000300_ledger_commands_and_reads
CREATE OR REPLACE FUNCTION ledger.reverse_entry(p_session_id uuid, p_entry_id uuid, p_idempotency_key text, p_fingerprint text, p_narrative text DEFAULT NULL::text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, entry_id uuid)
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
  v_type text;
  v_outcome text;
  v_entry uuid;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id INTO v_merchant, v_actor, v_actor_identity, v_actor_role
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  SELECT r.id INTO v_claim FROM util.idempotency_records r
   WHERE r.merchant_id = v_merchant AND r.identity_id = v_actor_identity AND r.operation = 'ledger.entry_reversal'
     AND r.idem_key = p_idempotency_key;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  IF tenancy.assert_authority(p_session_id, 'merchant.ledger.post') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  PERFORM 1 FROM util.idempotency_records r WHERE r.id = v_claim FOR NO KEY UPDATE;
  IF NOT EXISTS (SELECT 1 FROM util.idempotency_records r
                  WHERE r.id = v_claim AND r.fingerprint = p_fingerprint AND r.state = 'in_progress') THEN
    RETURN QUERY SELECT 'not_claimed', NULL::uuid;
    RETURN;
  END IF;
  IF p_narrative IS NOT NULL AND char_length(btrim(p_narrative)) NOT BETWEEN 1 AND 500 THEN
    RETURN QUERY SELECT 'invalid', NULL::uuid;
    RETURN;
  END IF;
  SELECT l.id INTO v_ledger FROM ledger.ledgers l WHERE l.merchant_id = v_merchant;
  SELECT e.entry_type INTO v_type FROM ledger.journal_entries e
   WHERE e.id = p_entry_id AND e.ledger_id = v_ledger AND e.merchant_id = v_merchant;
  IF v_type IS NULL THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid;
    RETURN;
  END IF;
  IF v_type <> 'manual' THEN
    RETURN QUERY SELECT 'not_reversible', NULL::uuid;
    RETURN;
  END IF;

  SELECT r.outcome, r.entry_id INTO v_outcome, v_entry
    FROM ledger.post_reversal(v_ledger, p_entry_id, 'reversal:' || v_actor_identity::text || ':' || p_idempotency_key,
                              util.wat_date(), p_narrative, v_actor_identity, v_actor) r;
  IF v_outcome NOT IN ('ok', 'replayed') THEN
    RETURN QUERY SELECT v_outcome, NULL::uuid;
    RETURN;
  END IF;
  IF v_outcome = 'ok' THEN
    INSERT INTO audit.audit_events
      (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
       ip, user_agent, request_id, summary)
    VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'ledger.entry_reversed', 'ledger_entry',
            p_entry_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
            jsonb_build_object('entryId', p_entry_id::text, 'reversalId', v_entry::text));
  END IF;
  UPDATE util.idempotency_records r
     SET state = 'completed', completed_at = now(), response = jsonb_build_object('entryId', v_entry::text)
   WHERE r.id = v_claim;
  RETURN QUERY SELECT 'ok', v_entry;
END
$function$;

-- payments.classify_receipt, as of 20261224040200_ledger_domain_accounts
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
                                  'payments.receipt_classified', util.wat_date(),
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

-- payments.record_event, as of 20261130000100_payments_gross_and_fee
CREATE OR REPLACE FUNCTION payments.record_event(p_event_id uuid, p_lease_token uuid, p_found boolean, p_provider_tx_id text, p_account_number text, p_gross_amount_minor bigint, p_provider_fee_minor bigint, p_amount_minor bigint, p_currency text, p_status text, p_occurred_at timestamp with time zone, p_max_attempts integer)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_event payments.provider_events%ROWTYPE;
  v_wallet payments.live_wallets%ROWTYPE;
  v_existing payments.provider_transactions%ROWTYPE;
  v_ledger uuid;
  v_accounts uuid[];
  v_matched text;
  v_tx uuid := util.uuid_v7();
  v_receipt uuid := util.uuid_v7();
  v_inserted uuid;
  v_post record;
  v_entry uuid;
  v_outcome text;
  v_invalid text;
BEGIN
  SELECT * INTO v_event FROM payments.provider_events e WHERE e.id = p_event_id;
  IF v_event.id IS NULL THEN
    RETURN 'not_found';
  END IF;
  IF p_found AND p_status IN ('successful', 'failed', 'reversed') THEN
    SELECT * INTO v_wallet FROM payments.live_wallets w
     WHERE w.provider = v_event.provider AND w.account_number = p_account_number;
    IF v_wallet.owner_kind IN ('merchant', 'platform') AND v_wallet.status = 'active' THEN
      SELECT l.id INTO v_ledger FROM ledger.ledgers l
       WHERE (v_wallet.owner_kind = 'merchant' AND l.merchant_id = v_wallet.merchant_id)
          OR (v_wallet.owner_kind = 'platform' AND l.owner_kind = 'platform');
      SELECT array_agg(a.id ORDER BY a.id) INTO v_accounts
        FROM ledger.accounts a WHERE a.ledger_id = v_ledger AND a.code IN ('1100', '2290') AND a.subject_type IS NULL;
    END IF;
  END IF;
  -- The footprint: the projections a credit posts to (14), then the event (18).
  PERFORM ledger.lock_projections(NULL, v_accounts);
  PERFORM 1 FROM payments.provider_events e WHERE e.id = v_event.id FOR NO KEY UPDATE;
  SELECT * INTO v_event FROM payments.provider_events e WHERE e.id = v_event.id;
  IF v_event.status IN ('done', 'rejected') THEN
    RETURN 'duplicate';
  END IF;
  IF p_lease_token IS NULL OR v_event.lease_token IS DISTINCT FROM p_lease_token THEN
    RETURN 'stale';
  END IF;
  IF NOT p_found OR p_status = 'pending' THEN
    v_outcome := CASE WHEN NOT p_found AND v_event.attempts >= p_max_attempts THEN 'rejected' ELSE 'pending' END;
    UPDATE payments.provider_events e
       SET status = v_outcome, outcome = CASE WHEN v_outcome = 'rejected' THEN 'not_confirmed' END,
           processed_at = CASE WHEN v_outcome = 'rejected' THEN now() END, lease_until = NULL, lease_token = NULL,
           next_check_at = now() + make_interval(mins => least(60, power(2, least(e.attempts, 6))::integer))
     WHERE e.id = v_event.id;
    RETURN v_outcome;
  END IF;
  IF p_status NOT IN ('successful', 'failed', 'reversed') OR coalesce(p_provider_tx_id, '') !~ '^[\x21-\x7e]{1,128}$' THEN
    RAISE EXCEPTION 'payments: an unusable confirmation for event %', v_event.id USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- Figures that cannot be recorded credit nothing and raise nothing (F-4): the answer names the rule, nothing is written,
  -- and the caller keeps its claim to refuse the event with refuse_event, which backs it off and opens its finding. The
  -- finding is not written here: a contested insert would then come before the locks this function still waits for. The
  -- adapter refuses these first; this is the books' own refusal. A fee of zero is a value to the table; refusing it until
  -- the provider confirms it is the adapter's rule.
  v_invalid := CASE
    WHEN p_currency IS DISTINCT FROM 'NGN' THEN 'currency_invalid'
    WHEN p_gross_amount_minor IS NULL OR p_gross_amount_minor NOT BETWEEN 1 AND 10000000000000 THEN 'gross_invalid'
    WHEN p_provider_fee_minor IS NULL THEN 'fee_absent'
    WHEN p_provider_fee_minor < 0 THEN 'fee_invalid'
    WHEN p_provider_fee_minor > p_gross_amount_minor THEN 'fee_above_gross'
    WHEN p_amount_minor IS NULL OR p_amount_minor < 1 THEN 'net_below_one'
    WHEN p_amount_minor > 10000000000000 THEN 'net_above_ceiling'
  END;
  IF v_invalid IS NOT NULL THEN
    RETURN 'invalid:' || v_invalid;
  END IF;
  -- Acted on before: the same answer again is a duplicate. An answer that contradicts what was recorded (another status,
  -- amount or destination account) goes to the platform team for review, whatever had been done with it — nothing is
  -- credited or debited automatically (TA-8, E1). The wallet and the entry stay as they were: the row then shows which
  -- wallet was credited beside the account the provider now names.
  SELECT * INTO v_existing FROM payments.provider_transactions t
   WHERE t.provider = v_event.provider AND t.provider_tx_id = p_provider_tx_id;
  IF v_existing.id IS NOT NULL THEN
    v_outcome := 'duplicate';
    IF p_status <> v_existing.provider_status OR p_amount_minor <> v_existing.amount_minor
       OR (v_existing.gross_amount_minor IS NOT NULL
           AND (p_gross_amount_minor, p_provider_fee_minor) IS DISTINCT FROM
               (v_existing.gross_amount_minor, v_existing.provider_fee_minor))
       OR p_account_number IS DISTINCT FROM v_existing.account_number THEN
      UPDATE payments.provider_transactions t
         SET provider_status = p_status, amount_minor = p_amount_minor, account_number = p_account_number,
             -- A row whose split was never kept stays that way: it is not filled in from a later answer.
             gross_amount_minor = CASE WHEN t.gross_amount_minor IS NOT NULL THEN p_gross_amount_minor END,
             provider_fee_minor = CASE WHEN t.provider_fee_minor IS NOT NULL THEN p_provider_fee_minor END,
             matched = 'review', resolution = NULL, resolution_note = NULL, resolved_by = NULL, resolved_at = NULL
       WHERE t.id = v_existing.id;
      v_outcome := 'review';
    END IF;
    UPDATE payments.provider_events e
       SET status = 'done', outcome = v_outcome, processed_at = now(), lease_until = NULL, lease_token = NULL
     WHERE e.id = v_event.id;
    RETURN v_outcome;
  END IF;
  v_matched := CASE WHEN p_status <> 'successful' THEN 'ignored'
                    WHEN v_wallet.id IS NULL OR v_wallet.status <> 'active' THEN 'unmatched'
                    WHEN v_wallet.owner_kind = 'customer' THEN 'held'
                    ELSE 'credited' END;
  IF v_matched = 'credited' THEN
    SELECT * INTO v_post
      FROM ledger.post_template_locked(v_ledger,
                                       CASE v_wallet.owner_kind WHEN 'merchant' THEN 'wallet.received'
                                                                ELSE 'platform.wallet_received' END,
                                       p_amount_minor, '{}'::jsonb,
                                       'payments.tx.' || v_event.provider || '.' || p_provider_tx_id, util.wat_date(),
                                       'Money received in the Live wallet', 'provider_transaction', v_tx::text,
                                       NULL, NULL);
    IF v_post.outcome IS DISTINCT FROM 'ok' THEN
      RAISE EXCEPTION 'payments: transaction % was not posted (%)', p_provider_tx_id, v_post.outcome;
    END IF;
    v_entry := v_post.entry_id;
  END IF;
  -- The contested inserts last (L3): the transaction, once, and the business's receipt. A credit's concurrent duplicate
  -- waits on the projections above and finds it. One with no projections to wait on lost the race here, and has not been
  -- compared with what won: it is looked at again at once, and the comparison above decides (a contradiction is not lost).
  INSERT INTO payments.provider_transactions
    (id, provider, provider_tx_id, wallet_id, account_number, amount_minor, gross_amount_minor, provider_fee_minor,
     currency, provider_status, matched, occurred_at, entry_id)
  VALUES (v_tx, v_event.provider, p_provider_tx_id, CASE WHEN v_matched <> 'unmatched' THEN v_wallet.id END,
          p_account_number, p_amount_minor, p_gross_amount_minor, p_provider_fee_minor, p_currency, p_status,
          v_matched, p_occurred_at, v_entry)
  ON CONFLICT DO NOTHING
  RETURNING payments.provider_transactions.id INTO v_inserted;
  IF v_inserted IS NULL THEN
    IF v_matched = 'credited' THEN
      RAISE EXCEPTION 'payments: transaction % was credited concurrently', p_provider_tx_id;
    END IF;
    UPDATE payments.provider_events e
       SET status = 'pending', lease_until = NULL, lease_token = NULL, next_check_at = now() WHERE e.id = v_event.id;
    RETURN 'pending';
  END IF;
  IF v_matched = 'credited' AND v_wallet.owner_kind = 'merchant' THEN
    INSERT INTO payments.receipts (id, merchant_id, wallet_id, transaction_id, amount_minor, received_entry_id)
    VALUES (v_receipt, v_wallet.merchant_id, v_wallet.id, v_tx, p_amount_minor, v_entry);
    INSERT INTO audit.audit_events
      (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
       summary)
    VALUES (v_wallet.merchant_id, NULL, NULL, NULL, 'payments.money_received', 'live_wallet', v_wallet.id::text,
            'success', jsonb_build_object('amountMinor', p_amount_minor::text, 'receiptId', v_receipt::text));
  END IF;
  UPDATE payments.provider_events e
     SET status = 'done', outcome = v_matched, processed_at = now(), lease_until = NULL, lease_token = NULL
   WHERE e.id = v_event.id;
  RETURN v_matched;
END
$function$;

-- payments.record_order, as of 20261028000200_payments_functions
CREATE OR REPLACE FUNCTION payments.record_order(p_order_id uuid, p_lease_token uuid, p_state text, p_provider_ref text, p_provider_tx_id text, p_error text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_order payments.payment_orders%ROWTYPE;
  v_accounts uuid[];
  v_post record;
  v_entry uuid;
BEGIN
  SELECT * INTO v_order FROM payments.payment_orders o WHERE o.id = p_order_id;
  IF v_order.id IS NULL THEN
    RETURN 'not_found';
  END IF;
  IF p_state = 'succeeded' THEN
    v_accounts := payments.template_accounts(v_order.ledger_id, v_order.posting_template, v_order.posting_subjects);
  END IF;
  PERFORM ledger.lock_projections(NULL, v_accounts);
  PERFORM 1 FROM payments.payment_orders o WHERE o.id = v_order.id FOR NO KEY UPDATE;
  SELECT * INTO v_order FROM payments.payment_orders o WHERE o.id = v_order.id;
  IF p_state IS NULL OR p_state NOT IN ('submitted', 'unknown', 'failed', 'succeeded')
     OR v_order.state NOT IN ('submitted', 'unknown') THEN
    RETURN 'invalid_transition';
  END IF;
  IF p_lease_token IS NULL OR v_order.lease_token IS DISTINCT FROM p_lease_token THEN
    RETURN 'stale';
  END IF;
  IF p_state = 'succeeded' THEN
    SELECT * INTO v_post
      FROM ledger.post_template_locked(v_order.ledger_id, v_order.posting_template, v_order.amount_minor,
                                       v_order.posting_subjects, 'payments.order.' || v_order.id::text, util.wat_date(),
                                       'Payment ' || v_order.reference, 'payment_order', v_order.id::text, NULL, NULL);
    IF v_post.outcome IS DISTINCT FROM 'ok' THEN
      RAISE EXCEPTION 'payments: order % was not posted (%)', v_order.id, v_post.outcome;
    END IF;
    v_entry := v_post.entry_id;
  END IF;
  UPDATE payments.payment_orders o
     SET state = p_state, provider_ref = coalesce(p_provider_ref, o.provider_ref),
         provider_tx_id = coalesce(p_provider_tx_id, o.provider_tx_id), last_error = left(p_error, 500),
         entry_id = v_entry, lease_until = NULL, lease_token = NULL,
         finished_at = CASE WHEN p_state IN ('succeeded', 'failed') THEN now() END,
         next_check_at = now() + make_interval(mins => least(60, power(2, least(o.attempts, 6))::integer))
   WHERE o.id = v_order.id;
  RETURN 'ok';
END
$function$;

-- payments.resolve_unmatched, as of 20261028000200_payments_functions
CREATE OR REPLACE FUNCTION payments.resolve_unmatched(p_session_id uuid, p_transaction_id uuid, p_resolution text, p_wallet_id uuid, p_note text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, id uuid, matched text, resolution text, merchant_id uuid, resolved_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
  v_tx payments.provider_transactions%ROWTYPE;
  v_wallet payments.live_wallets%ROWTYPE;
  v_ledger uuid;
  v_accounts uuid[];
  v_post record;
  v_entry uuid;
  v_receipt uuid := util.uuid_v7();
BEGIN
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::text, NULL::text, NULL::uuid, NULL::timestamptz;
    RETURN;
  END IF;
  SELECT * INTO v_tx FROM payments.provider_transactions t WHERE t.id = p_transaction_id;
  IF p_resolution = 'credited' THEN
    SELECT * INTO v_wallet FROM payments.live_wallets w
     WHERE w.id = p_wallet_id AND w.owner_kind = 'merchant' AND w.status = 'active';
    SELECT l.id INTO v_ledger FROM ledger.ledgers l WHERE l.merchant_id = v_wallet.merchant_id;
    SELECT array_agg(a.id ORDER BY a.id) INTO v_accounts
      FROM ledger.accounts a WHERE a.ledger_id = v_ledger AND a.code IN ('1100', '2290') AND a.subject_type IS NULL;
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  PERFORM ledger.lock_projections(NULL, v_accounts);
  PERFORM 1 FROM payments.provider_transactions t WHERE t.id = v_tx.id FOR NO KEY UPDATE;
  IF tenancy.assert_authority(p_session_id, 'platform.payments.resolve') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::text, NULL::text, NULL::uuid, NULL::timestamptz;
    RETURN;
  END IF;
  SELECT * INTO v_tx FROM payments.provider_transactions t WHERE t.id = v_tx.id;
  IF v_tx.id IS NULL THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid, NULL::text, NULL::text, NULL::uuid, NULL::timestamptz;
    RETURN;
  END IF;
  IF p_resolution IS NULL OR p_resolution NOT IN ('credited', 'returned', 'dismissed')
     OR char_length(coalesce(btrim(p_note), '')) NOT BETWEEN 1 AND 500 THEN
    RETURN QUERY SELECT 'invalid', NULL::uuid, NULL::text, NULL::text, NULL::uuid, NULL::timestamptz;
    RETURN;
  END IF;
  -- Only a successful transaction that has no entry may be credited; one under review that has an entry is closed with
  -- a note (its credit stands, and a correction is a person's manual entry).
  IF v_tx.matched NOT IN ('unmatched', 'review')
     OR (p_resolution = 'credited' AND (v_tx.provider_status <> 'successful' OR v_tx.entry_id IS NOT NULL)) THEN
    RETURN QUERY SELECT 'invalid_status', NULL::uuid, NULL::text, NULL::text, NULL::uuid, NULL::timestamptz;
    RETURN;
  END IF;
  IF p_resolution = 'credited' AND v_wallet.id IS NULL THEN
    RETURN QUERY SELECT 'invalid_wallet', NULL::uuid, NULL::text, NULL::text, NULL::uuid, NULL::timestamptz;
    RETURN;
  END IF;
  IF p_resolution = 'credited' THEN
    SELECT * INTO v_post
      FROM ledger.post_template_locked(v_ledger, 'wallet.received', v_tx.amount_minor, '{}'::jsonb,
                                       'payments.tx.' || v_tx.provider || '.' || v_tx.provider_tx_id, util.wat_date(),
                                       'Money received in the Live wallet (resolved)', 'provider_transaction',
                                       v_tx.id::text, v_actor_identity, NULL);
    IF v_post.outcome IS DISTINCT FROM 'ok' THEN
      RAISE EXCEPTION 'payments: transaction % was not posted (%)', v_tx.id, v_post.outcome;
    END IF;
    v_entry := v_post.entry_id;
  END IF;
  UPDATE payments.provider_transactions t
     SET matched = 'resolved', resolution = p_resolution, resolution_note = btrim(p_note),
         resolved_by = v_actor_identity, resolved_at = now(),
         wallet_id = coalesce(v_wallet.id, t.wallet_id),
         entry_id = coalesce(v_entry, t.entry_id)
   WHERE t.id = v_tx.id;
  IF p_resolution = 'credited' THEN
    INSERT INTO payments.receipts (id, merchant_id, wallet_id, transaction_id, amount_minor, received_entry_id)
    VALUES (v_receipt, v_wallet.merchant_id, v_wallet.id, v_tx.id, v_tx.amount_minor, v_entry);
  END IF;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (NULL, v_actor_identity, 'platform', v_actor, 'payments.unmatched_resolved', 'provider_transaction',
          v_tx.id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('resolution', p_resolution, 'merchantId', v_wallet.merchant_id::text));
  RETURN QUERY SELECT 'ok', t.id, t.matched, t.resolution,
                      (SELECT w.merchant_id FROM payments.live_wallets w WHERE w.id = t.wallet_id), t.resolved_at
                 FROM payments.provider_transactions t WHERE t.id = v_tx.id;
END
$function$;

-- savings.approve_remittance, as of 20261027000300_savings_review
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
              WHERE c.id = ANY (v_ids) AND cu.status <> 'active') THEN
    RETURN QUERY SELECT 'inactive_customer', NULL::uuid, NULL::uuid, NULL::bigint, NULL::integer, NULL::bigint, NULL::timestamptz;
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

-- savings.cancel_collection, as of 20261027000300_savings_review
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
                              'Collection cancelled: ' || btrim(p_reason), v_actor_identity, v_actor);
  IF v_post.outcome IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'savings: the cancellation of % was not posted (%)', v_collection.id, v_post.outcome;
  END IF;
  UPDATE savings.collections c
     SET status = 'cancelled', cancelled_at = now(), cancelled_by_membership_id = v_actor,
         cancel_reason = btrim(p_reason), cancel_entry_id = v_post.entry_id
   WHERE c.id = v_collection.id;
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

-- savings.enrol_customer, as of 20261027000200_savings_functions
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
   WHERE y.merchant_id = v_merchant AND y.customer_id = v_customer.id ORDER BY y.number DESC LIMIT 1;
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

-- savings.move_savings, as of 20261027000300_savings_review
CREATE OR REPLACE FUNCTION savings.move_savings(p_session_id uuid, p_customer_id uuid, p_kind text, p_amount_minor bigint, p_idem_key text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, id uuid, customer_id uuid, kind text, amount_minor bigint, entry_id uuid, created_at timestamp with time zone)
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
  v_customer customers.customers%ROWTYPE;
  v_existing savings.movements%ROWTYPE;
  v_id uuid;
  v_post record;
  v_outcome text;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id, v.branch_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role, v_actor_branch
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::uuid, NULL::text, NULL::bigint, NULL::uuid, NULL::timestamptz;
    RETURN;
  END IF;
  SELECT * INTO v_customer FROM customers.customers c WHERE c.id = p_customer_id AND c.merchant_id = v_merchant;
  SELECT l.id INTO v_ledger FROM ledger.ledgers l WHERE l.merchant_id = v_merchant;
  SELECT array_agg(a.id ORDER BY a.id) INTO v_accounts
    FROM ledger.accounts a
   WHERE a.ledger_id = v_ledger
     AND ((a.code = '2100' AND a.subject_type = 'customer' AND a.subject_id = v_customer.id
           AND p_kind IN ('savings_withdrawal', 'to_target'))
          OR (a.code = '2110' AND a.subject_type = 'customer' AND a.subject_id = v_customer.id
              AND p_kind IN ('target_withdrawal', 'to_target'))
          OR (a.code = '1200' AND a.subject_type IS NULL AND p_kind IN ('savings_withdrawal', 'target_withdrawal')));
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM tenancy.lock_branches(ARRAY[v_actor_branch], NULL);
  -- P8-3: the projections the move posts to; a status change holds the customer's (P7-13).
  PERFORM ledger.lock_projections(NULL, v_accounts);
  IF tenancy.assert_authority(p_session_id, 'merchant.withdrawals.create') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::uuid, NULL::text, NULL::bigint, NULL::uuid, NULL::timestamptz;
    RETURN;
  END IF;
  SELECT * INTO v_existing FROM savings.movements x
   WHERE x.merchant_id = v_merchant AND x.made_by_membership_id = v_actor AND x.idem_key = p_idem_key;
  IF v_existing.id IS NOT NULL THEN
    IF v_existing.customer_id = p_customer_id AND v_existing.kind = p_kind
       AND v_existing.amount_minor = p_amount_minor THEN
      RETURN QUERY SELECT 'replayed', v_existing.id, v_existing.customer_id, v_existing.kind, v_existing.amount_minor,
                          v_existing.entry_id, v_existing.created_at;
    ELSE
      RETURN QUERY SELECT 'key_reused', NULL::uuid, NULL::uuid, NULL::text, NULL::bigint, NULL::uuid, NULL::timestamptz;
    END IF;
    RETURN;
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('savings_withdrawal', 'target_withdrawal', 'to_target')
     OR p_amount_minor IS NULL OR p_amount_minor NOT BETWEEN 1 AND 10000000000000
     OR coalesce(p_idem_key, '') !~ '^[\x21-\x7e]{1,255}$' THEN
    RETURN QUERY SELECT 'invalid', NULL::uuid, NULL::uuid, NULL::text, NULL::bigint, NULL::uuid, NULL::timestamptz;
    RETURN;
  END IF;
  SELECT * INTO v_customer FROM customers.customers c WHERE c.id = v_customer.id;
  IF v_customer.id IS NULL
     OR (v_actor_branch IS NOT NULL AND (v_customer.branch_id <> v_actor_branch OR NOT EXISTS (
           SELECT 1 FROM tenancy.branches b WHERE b.id = v_actor_branch AND b.status = 'active'))) THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid, NULL::uuid, NULL::text, NULL::bigint, NULL::uuid, NULL::timestamptz;
    RETURN;
  END IF;
  IF v_customer.status <> 'active' THEN
    RETURN QUERY SELECT 'invalid_status', NULL::uuid, NULL::uuid, NULL::text, NULL::bigint, NULL::uuid, NULL::timestamptz;
    RETURN;
  END IF;
  v_id := util.uuid_v7();
  -- The posting and the movement together: a key taken meanwhile for another request undoes both.
  BEGIN
    SELECT * INTO v_post
      FROM ledger.post_template_locked(v_ledger,
                                CASE p_kind WHEN 'savings_withdrawal' THEN 'withdrawal.savings_cash'
                                            WHEN 'target_withdrawal' THEN 'withdrawal.target_cash'
                                            ELSE 'savings.to_target' END,
                                p_amount_minor, jsonb_build_object('customer', v_customer.id),
                                'savings.movement.' || v_id::text, util.wat_date(),
                                CASE p_kind WHEN 'savings_withdrawal' THEN 'Cash withdrawal from savings'
                                            WHEN 'target_withdrawal' THEN 'Cash withdrawal from target savings'
                                            ELSE 'Savings moved to target savings' END,
                                'savings_movement', v_id::text, v_actor_identity, v_actor);
    IF v_post.outcome = 'insufficient_balance' THEN
      v_outcome := 'insufficient_balance';
    ELSIF v_post.outcome IS DISTINCT FROM 'ok' THEN
      RAISE EXCEPTION 'savings: movement % was not posted (%)', v_id, v_post.outcome;
    ELSE
      INSERT INTO savings.movements
        (id, merchant_id, customer_id, kind, amount_minor, entry_id, made_by_membership_id, idem_key)
      VALUES (v_id, v_merchant, v_customer.id, p_kind, p_amount_minor, v_post.entry_id, v_actor, p_idem_key);
      v_outcome := 'ok';
    END IF;
  EXCEPTION WHEN unique_violation THEN
    v_outcome := 'key_reused';
  END;
  IF v_outcome <> 'ok' THEN
    RETURN QUERY SELECT v_outcome, NULL::uuid, NULL::uuid, NULL::text, NULL::bigint, NULL::uuid, NULL::timestamptz;
    RETURN;
  END IF;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'savings.money_moved', 'customer', v_customer.id::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('kind', p_kind, 'amountMinor', p_amount_minor::text));
  RETURN QUERY SELECT 'ok', x.id, x.customer_id, x.kind, x.amount_minor, x.entry_id, x.created_at
                 FROM savings.movements x WHERE x.id = v_id;
END
$function$;

-- savings.record_collection, as of 20261225000600_restriction_agents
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

-- savings.set_target_goal, as of 20261027000200_savings_functions
CREATE OR REPLACE FUNCTION savings.set_target_goal(p_session_id uuid, p_customer_id uuid, p_goal_amount_minor bigint, p_goal_date date, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, customer_id uuid, goal_amount_minor bigint, goal_date date, updated_at timestamp with time zone)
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
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id, v.branch_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role, v_actor_branch
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::bigint, NULL::date, NULL::timestamptz;
    RETURN;
  END IF;
  SELECT * INTO v_customer FROM customers.customers c WHERE c.id = p_customer_id AND c.merchant_id = v_merchant;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM tenancy.lock_branches(ARRAY[v_actor_branch], NULL);
  -- The customer (NKU): its goal changes only here, under that lock.
  PERFORM 1 FROM customers.customers c WHERE c.id = v_customer.id FOR NO KEY UPDATE;
  PERFORM 1 FROM savings.target_goals g WHERE g.customer_id = v_customer.id FOR NO KEY UPDATE;
  IF tenancy.assert_authority(p_session_id, 'merchant.withdrawals.create') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::bigint, NULL::date, NULL::timestamptz;
    RETURN;
  END IF;
  SELECT * INTO v_customer FROM customers.customers c WHERE c.id = v_customer.id;
  IF v_customer.id IS NULL
     OR (v_actor_branch IS NOT NULL AND (v_customer.branch_id <> v_actor_branch OR NOT EXISTS (
           SELECT 1 FROM tenancy.branches b WHERE b.id = v_actor_branch AND b.status = 'active'))) THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid, NULL::bigint, NULL::date, NULL::timestamptz;
    RETURN;
  END IF;
  IF (p_goal_amount_minor IS NOT NULL AND p_goal_amount_minor NOT BETWEEN 1 AND 10000000000000)
     OR (p_goal_date IS NOT NULL AND p_goal_date < util.wat_date()) THEN
    RETURN QUERY SELECT 'invalid', NULL::uuid, NULL::bigint, NULL::date, NULL::timestamptz;
    RETURN;
  END IF;
  IF v_customer.status <> 'active' THEN
    RETURN QUERY SELECT 'invalid_status', NULL::uuid, NULL::bigint, NULL::date, NULL::timestamptz;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM savings.target_goals g WHERE g.customer_id = v_customer.id) THEN
    UPDATE savings.target_goals g
       SET goal_amount_minor = p_goal_amount_minor, goal_date = p_goal_date, set_by_membership_id = v_actor,
           updated_at = now()
     WHERE g.customer_id = v_customer.id;
  ELSE
    -- The contested insert last (L3): one goal per customer.
    INSERT INTO savings.target_goals (merchant_id, customer_id, goal_amount_minor, goal_date, set_by_membership_id)
    VALUES (v_merchant, v_customer.id, p_goal_amount_minor, p_goal_date, v_actor);
  END IF;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'savings.target_goal_set', 'customer', v_customer.id::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('goalAmountMinor', p_goal_amount_minor::text, 'goalDate', p_goal_date::text));
  RETURN QUERY SELECT 'ok', g.customer_id, g.goal_amount_minor, g.goal_date, g.updated_at
                 FROM savings.target_goals g WHERE g.customer_id = v_customer.id;
END
$function$;
