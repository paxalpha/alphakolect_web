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

-- One open finding per event, naming it (F-5). The rows that exist keep their meaning: an event finding without an event is
-- the old shared marker, which nothing writes any more.
ALTER TABLE payments.reconciliation_findings
  ADD COLUMN provider_event_id uuid,
  ADD COLUMN reason text,
  ADD CONSTRAINT reconciliation_findings_event_fkey FOREIGN KEY (provider_event_id)
    REFERENCES payments.provider_events (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT reconciliation_findings_event_scope CHECK (provider_event_id IS NULL OR scope = 'event'),
  ADD CONSTRAINT reconciliation_findings_reason_valid CHECK (reason IS NULL OR (scope = 'event' AND reason ~ '^[a-z_]{1,40}$'));
DROP INDEX payments.reconciliation_findings_one_open;
CREATE UNIQUE INDEX reconciliation_findings_one_open ON payments.reconciliation_findings
  (scope, coalesce(wallet_id, '00000000-0000-0000-0000-000000000000'::uuid),
   coalesce(provider_event_id, '00000000-0000-0000-0000-000000000000'::uuid))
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
BEGIN
  IF p_provider_minor = p_books_minor THEN
    RETURN 'match';
  END IF;
  UPDATE payments.reconciliation_findings f
     SET last_seen_at = now(), provider_balance_minor = p_provider_minor, books_balance_minor = p_books_minor, reason = p_reason
   WHERE f.status = 'open' AND f.scope = p_scope AND f.wallet_id IS NOT DISTINCT FROM p_wallet_id
     AND f.provider_event_id IS NOT DISTINCT FROM p_event_id
  RETURNING f.id INTO v_id;
  IF v_id IS NOT NULL THEN
    RETURN 'seen_again';
  END IF;
  INSERT INTO payments.reconciliation_findings
    (scope, wallet_id, provider_balance_minor, books_balance_minor, provider_event_id, reason)
  VALUES (p_scope, p_wallet_id, p_provider_minor, p_books_minor, p_event_id, p_reason)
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
          jsonb_strip_nulls(jsonb_build_object('scope', p_scope, 'providerMinor', p_provider_minor::text,
                             'booksMinor', p_books_minor::text, 'eventId', p_event_id::text, 'reason', p_reason)));
  RETURN 'recorded';
END
$function$;

REVOKE ALL ON FUNCTION payments.record_finding(text, uuid, bigint, bigint, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION payments.record_finding(text, uuid, bigint, bigint, uuid, text) TO alphakolect_worker;
