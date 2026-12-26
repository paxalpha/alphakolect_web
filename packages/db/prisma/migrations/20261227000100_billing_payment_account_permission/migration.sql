-- P10: who may say where businesses pay AlphaKolect, and what the activity record keeps of it. Forward-only.

INSERT INTO identity.permission_catalog (identifier, scope, grantable, description) VALUES
  ('platform.billing.account', 'platform', true, 'Say where businesses pay AlphaKolect: the account and instructions');

INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('billing.payment_account_set', 'success', 'atomic', 'A',
   '{"oldAccountName": {"type": "string", "max": 100, "nullable": true}, "oldBankName": {"type": "string", "max": 100, "nullable": true},
     "oldAccountNumber": {"type": "string", "max": 10, "nullable": true}, "oldInstructions": {"type": "string", "max": 500, "nullable": true},
     "accountName": {"type": "string", "max": 100}, "bankName": {"type": "string", "max": 100},
     "accountNumber": {"type": "string", "max": 10}, "instructions": {"type": "string", "max": 500}}'),
  ('billing.payment_account_set', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}');
