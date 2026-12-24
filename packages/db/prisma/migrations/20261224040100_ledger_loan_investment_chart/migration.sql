-- The accounts and templates the loan and investment accounting contracts name. Nothing posts them: the money
-- work waits for the contracts to be accepted. Forward-only.

-- A business may have given one of these codes to an account of its own. Posting to it by code would put the
-- money in the wrong account, so the upgrade stops and names the problem instead.
DO $$
DECLARE
  v_taken integer;
BEGIN
  SELECT count(*) INTO v_taken FROM ledger.accounts a
    JOIN ledger.ledgers l ON l.id = a.ledger_id
   WHERE l.owner_kind = 'merchant' AND a.code IN ('2310', '5400');
  IF v_taken > 0 THEN
    RAISE EXCEPTION 'ledger: % account(s) already use code 2310 or 5400; give them another code first', v_taken;
  END IF;
END
$$;

INSERT INTO ledger.chart_template (ledger_kind, code, name, type, non_negative, subject_type, purpose) VALUES
  ('merchant', '2310', 'Accrued interest on investments', 'liability', true, NULL,
   'interest customers have earned on investments that have not matured'),
  ('merchant', '5400', 'Bad debts', 'expense', false, NULL, 'loan principal written off');
-- The ledgers that exist already get the new accounts and their projections, as a new ledger does at opening.
WITH added AS (
  INSERT INTO ledger.accounts (merchant_id, ledger_id, code, name, type, is_system, non_negative)
  SELECT l.merchant_id, l.id, t.code, t.name, t.type, true, t.non_negative
    FROM ledger.ledgers l
    JOIN ledger.chart_template t ON t.ledger_kind = l.owner_kind AND t.code IN ('2310', '5400')
  RETURNING id, merchant_id)
INSERT INTO ledger.balance_projection (account_id, merchant_id) SELECT id, merchant_id FROM added;

INSERT INTO ledger.posting_templates (code, ledger_kind, description, lines) VALUES
  ('charge.loan_disbursement', 'merchant', 'A loan charge taken from the customer''s savings at disbursement',
   '[{"side":"debit","code":"2100","subject":"customer"},{"side":"credit","code":"4300"}]'),
  ('loan.written_off_interest', 'merchant', 'Unearned interest cancelled when a loan is written off',
   '[{"side":"debit","code":"2300"},{"side":"credit","code":"1300","subject":"customer"}]'),
  ('loan.written_off_principal', 'merchant', 'Unpaid loan principal written off as a bad debt',
   '[{"side":"debit","code":"5400"},{"side":"credit","code":"1300","subject":"customer"}]'),
  ('cash.drawn_from_bank', 'merchant', 'Cash brought from the bank to the office',
   '[{"side":"debit","code":"1200"},{"side":"credit","code":"1000"}]'),
  ('investment.interest_accrued', 'merchant', 'Interest earned on a customer''s investment before it matures',
   '[{"side":"debit","code":"5300"},{"side":"credit","code":"2310"}]'),
  ('investment.interest_matured', 'merchant', 'Accrued interest made payable to the customer at maturity',
   '[{"side":"debit","code":"2310"},{"side":"credit","code":"2120","subject":"customer"}]');
