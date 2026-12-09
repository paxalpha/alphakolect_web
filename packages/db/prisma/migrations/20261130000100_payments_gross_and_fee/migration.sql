-- P9, Option B (docs/architecture/P9_FEE_CORRECTION_PLAN.md; CROSS_PHASE_DECISIONS.md §19.1). Forward only.
--
-- The provider's gross and fee are recorded beside amount_minor, which keeps its meaning: what the books credit. Rows made
-- before this migration keep both new columns NULL, "the split was not kept": nothing is derived or backfilled, and no
-- ledger entry is touched. There is deliberately no amount_minor = gross - fee constraint: how Paystack collects the fee and
-- who bears it are not confirmed, so netting is a provisional policy of the worker, not a rule of the table. Recording the
-- figures says nothing about whether the money has settled.
ALTER TABLE payments.provider_transactions
  ADD COLUMN gross_amount_minor bigint,
  ADD COLUMN provider_fee_minor bigint,
  ADD CONSTRAINT provider_transactions_split_known CHECK ((gross_amount_minor IS NULL) = (provider_fee_minor IS NULL)),
  ADD CONSTRAINT provider_transactions_gross_valid CHECK (gross_amount_minor BETWEEN 1 AND 10000000000000),
  ADD CONSTRAINT provider_transactions_fee_valid CHECK (provider_fee_minor BETWEEN 0 AND gross_amount_minor);

-- One open finding per event, naming it (F-5). "The event" is the provider's transaction a notification names: the same
-- one delivered twice is two stored rows and one finding, so the key is the provider and that reference (the row's own id
-- when it names none). The rows that exist keep their meaning: an event finding without an event is the old shared
-- marker, which nothing writes any more.
ALTER TABLE payments.reconciliation_findings
  ADD COLUMN provider_event_id uuid,
  ADD COLUMN event_key text,
  ADD COLUMN reason text,
  ADD CONSTRAINT reconciliation_findings_event_fkey FOREIGN KEY (provider_event_id)
    REFERENCES payments.provider_events (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT reconciliation_findings_event_scope CHECK (provider_event_id IS NULL OR scope = 'event'),
  ADD CONSTRAINT reconciliation_findings_event_keyed CHECK ((provider_event_id IS NULL) = (event_key IS NULL)),
  ADD CONSTRAINT reconciliation_findings_reason_valid CHECK (reason IS NULL OR (scope = 'event' AND reason ~ '^[a-z_]{1,40}$'));
DROP INDEX payments.reconciliation_findings_one_open;
CREATE UNIQUE INDEX reconciliation_findings_one_open ON payments.reconciliation_findings
  (scope, coalesce(wallet_id, '00000000-0000-0000-0000-000000000000'::uuid),
   coalesce(event_key, ''))
  WHERE status = 'open';

-- record_finding takes the event and the reason; the reconciler calls it with four arguments, as before.
DROP FUNCTION payments.record_finding(text, uuid, bigint, bigint);

CREATE FUNCTION payments.record_finding(p_scope text, p_wallet_id uuid, p_provider_minor bigint, p_books_minor bigint, p_event_id uuid DEFAULT NULL, p_reason text DEFAULT NULL)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_id uuid;
  v_key text;
BEGIN
  IF p_provider_minor = p_books_minor THEN
    RETURN 'match';
  END IF;
  IF p_event_id IS NOT NULL THEN
    SELECT e.provider || ':' || coalesce(e.reference, e.id::text) INTO v_key
      FROM payments.provider_events e WHERE e.id = p_event_id;
  END IF;
  UPDATE payments.reconciliation_findings f
     SET last_seen_at = now(), provider_balance_minor = p_provider_minor, books_balance_minor = p_books_minor, reason = p_reason
   WHERE f.status = 'open' AND f.scope = p_scope AND f.wallet_id IS NOT DISTINCT FROM p_wallet_id
     AND f.event_key IS NOT DISTINCT FROM v_key
  RETURNING f.id INTO v_id;
  IF v_id IS NOT NULL THEN
    RETURN 'seen_again';
  END IF;
  INSERT INTO payments.reconciliation_findings
    (scope, wallet_id, provider_balance_minor, books_balance_minor, provider_event_id, event_key, reason)
  VALUES (p_scope, p_wallet_id, p_provider_minor, p_books_minor, p_event_id, v_key, p_reason)
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    RETURN 'seen_again';
  END IF;
  -- The platform's record (Q5: the business is not told until it is understood).
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     summary)
  VALUES (NULL, NULL, NULL, NULL, 'payments.finding_recorded', 'reconciliation_finding', v_id::text, 'success',
          jsonb_build_object('scope', p_scope, 'providerMinor', p_provider_minor::text,
                             'booksMinor', p_books_minor::text));
  RETURN 'recorded';
END
$function$;

REVOKE ALL ON FUNCTION payments.record_finding(text, uuid, bigint, bigint, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION payments.record_finding(text, uuid, bigint, bigint, uuid, text) TO alphakolect_worker;

-- record_event takes the gross, the fee and what the books are to credit.
DROP FUNCTION payments.record_event(uuid, uuid, boolean, text, text, bigint, text, text, timestamp with time zone, integer);

CREATE FUNCTION payments.record_event(p_event_id uuid, p_lease_token uuid, p_found boolean, p_provider_tx_id text, p_account_number text, p_gross_amount_minor bigint, p_provider_fee_minor bigint, p_amount_minor bigint, p_currency text, p_status text, p_occurred_at timestamp with time zone, p_max_attempts integer)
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
                                       'payments.tx.' || v_event.provider || '.' || p_provider_tx_id, current_date,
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

REVOKE ALL ON FUNCTION payments.record_event(uuid, uuid, boolean, text, text, bigint, bigint, bigint, text, text, timestamp with time zone, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION payments.record_event(uuid, uuid, boolean, text, text, bigint, bigint, bigint, text, text, timestamp with time zone, integer) TO alphakolect_worker;

-- An event whose answer cannot be recorded, as one operation: it stays pending and backs off, and its finding is opened or
-- seen again. The event first, the contested insert last.
CREATE FUNCTION payments.refuse_event(p_event_id uuid, p_lease_token uuid, p_reason text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_event payments.provider_events%ROWTYPE;
BEGIN
  SELECT * INTO v_event FROM payments.provider_events e WHERE e.id = p_event_id FOR NO KEY UPDATE;
  IF v_event.id IS NULL THEN
    RETURN 'not_found';
  END IF;
  IF v_event.status IN ('done', 'rejected') THEN
    RETURN 'duplicate';
  END IF;
  IF p_lease_token IS NULL OR v_event.lease_token IS DISTINCT FROM p_lease_token THEN
    RETURN 'stale';
  END IF;
  UPDATE payments.provider_events e
     SET status = 'pending', lease_until = NULL, lease_token = NULL,
         next_check_at = now() + make_interval(mins => least(60, power(2, least(e.attempts, 6))::integer))
   WHERE e.id = v_event.id;
  PERFORM payments.record_finding('event', NULL, 1, 0, v_event.id, p_reason);
  RETURN 'refused';
END
$function$;

REVOKE ALL ON FUNCTION payments.refuse_event(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION payments.refuse_event(uuid, uuid, text) TO alphakolect_worker;
