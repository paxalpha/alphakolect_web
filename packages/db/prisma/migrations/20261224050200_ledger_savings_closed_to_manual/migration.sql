-- Stage 2 of the ledger controls: customer savings and target savings are no longer posted to by hand. Opening balances
-- have their own command now (savings.record_opening_balance). Reversing an older manual entry on them still works.
-- Forward-only.
UPDATE ledger.chart_template SET domain_posted = true
 WHERE ledger_kind = 'merchant' AND code IN ('2100', '2110');
