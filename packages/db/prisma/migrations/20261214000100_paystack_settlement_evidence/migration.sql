-- Settlement evidence is independent of the credited journal entry. Existing payments start with unknown settlement.
ALTER TABLE payments.provider_transactions
  ADD COLUMN settlement_batch_id text,
  ADD COLUMN settlement_confirmed_at timestamptz(6),
  ADD CONSTRAINT provider_transactions_settlement_evidence_valid CHECK (
    (settlement_batch_id IS NULL AND settlement_confirmed_at IS NULL)
    OR (settlement_batch_id ~ '^[1-9][0-9]{0,17}$' AND settlement_confirmed_at IS NOT NULL
        AND settlement_batch_id IS NOT NULL)
  );

CREATE INDEX provider_transactions_paystack_open_settlement
  ON payments.provider_transactions (confirmed_at, id)
  WHERE provider = 'paystack' AND matched = 'credited'
    AND provider_status = 'successful' AND settlement_batch_id IS NULL;

CREATE INDEX provider_events_paystack_credited_reference
  ON payments.provider_events (reference, id)
  WHERE provider = 'paystack' AND outcome = 'credited';

CREATE FUNCTION payments.paystack_open_settlements()
RETURNS TABLE (
  id uuid, reference text, event_id uuid, net_minor bigint, gross_minor bigint, fee_minor bigint, overdue boolean
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
  SELECT t.id, t.provider_tx_id, e.id, t.amount_minor, t.gross_amount_minor, t.provider_fee_minor,
         t.confirmed_at <= now() - interval '7 days'
    FROM payments.provider_transactions t
    JOIN payments.live_wallets w ON w.id = t.wallet_id
    LEFT JOIN LATERAL (
      SELECT lead.id FROM payments.provider_events lead
       WHERE lead.provider = 'paystack' AND lead.outcome = 'credited' AND lead.reference = t.provider_tx_id
       ORDER BY lead.id LIMIT 1
    ) e ON true
   WHERE t.provider = 'paystack' AND t.matched = 'credited' AND t.provider_status = 'successful'
     AND t.settlement_batch_id IS NULL AND w.provider = 'paystack'
     AND w.status = 'active' AND w.owner_kind IN ('merchant', 'platform')
   ORDER BY t.confirmed_at, t.id
   LIMIT 501;
$$;

CREATE FUNCTION payments.record_paystack_settlement(
  p_id uuid, p_batch text, p_gross bigint, p_fee bigint, p_net bigint
)
RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
  UPDATE payments.provider_transactions
     SET settlement_batch_id = p_batch, settlement_confirmed_at = now()
   WHERE id = p_id AND provider = 'paystack' AND matched = 'credited' AND provider_status = 'successful'
     AND settlement_batch_id IS NULL AND p_batch ~ '^[1-9][0-9]{0,17}$'
     AND gross_amount_minor = p_gross AND provider_fee_minor = p_fee AND amount_minor = p_net
     AND p_net = p_gross - p_fee;
$$;

REVOKE ALL ON FUNCTION payments.paystack_open_settlements() FROM PUBLIC;
REVOKE ALL ON FUNCTION payments.record_paystack_settlement(uuid, text, bigint, bigint, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION payments.paystack_open_settlements() TO alphakolect_worker;
GRANT EXECUTE ON FUNCTION payments.record_paystack_settlement(uuid, text, bigint, bigint, bigint) TO alphakolect_worker;
