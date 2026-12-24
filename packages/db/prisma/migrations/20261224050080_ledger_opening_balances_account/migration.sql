-- 3200 Opening balances: the other side of what a business already owed customers when it started using AlphaKolect.
-- The owner enters the cash and bank actually held against it with an ordinary journal entry, so it stays open to
-- manual entries. What is left in it is the part of the opening position not yet explained: other assets, debts and
-- adjustments land there too. Forward-only.

-- A business may have given the code to an account of its own. Posting to it by code would put the money in the
-- wrong account, so the upgrade stops and names the problem; nothing is renumbered (docs/architecture/OPENING_BALANCES.md).
DO $$
DECLARE
  v_taken integer;
BEGIN
  SELECT count(*) INTO v_taken FROM ledger.accounts a
    JOIN ledger.ledgers l ON l.id = a.ledger_id
   WHERE l.owner_kind = 'merchant' AND a.code = '3200';
  IF v_taken > 0 THEN
    RAISE EXCEPTION 'ledger: % account(s) already use code 3200; give them another code first', v_taken;
  END IF;
END
$$;

INSERT INTO ledger.chart_template (ledger_kind, code, name, type, non_negative, subject_type, purpose, domain_posted)
VALUES ('merchant', '3200', 'Opening balances', 'equity', false, NULL,
        'the business’s position when it started using AlphaKolect, until it is fully explained', false);
WITH added AS (
  INSERT INTO ledger.accounts (merchant_id, ledger_id, code, name, type, is_system, non_negative)
  SELECT l.merchant_id, l.id, t.code, t.name, t.type, true, t.non_negative
    FROM ledger.ledgers l
    JOIN ledger.chart_template t ON t.ledger_kind = l.owner_kind AND t.code = '3200'
  RETURNING id, merchant_id)
INSERT INTO ledger.balance_projection (account_id, merchant_id) SELECT id, merchant_id FROM added;
