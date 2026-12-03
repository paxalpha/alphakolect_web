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
