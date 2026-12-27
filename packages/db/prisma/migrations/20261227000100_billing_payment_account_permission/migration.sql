-- P10: who may say where businesses pay AlphaKolect, what the activity record keeps of it, and the notices to the team.
-- One person proposes an account and another confirms it; either may hide it. Forward-only.

INSERT INTO identity.permission_catalog (identifier, scope, grantable, description) VALUES
  ('platform.billing.account', 'platform', true, 'Say where businesses pay AlphaKolect: the account and instructions');

INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('billing.payment_account_proposed', 'success', 'atomic', 'A',
   '{"accountName": {"type": "string", "max": 100}, "bankName": {"type": "string", "max": 100},
     "accountNumber": {"type": "string", "max": 10}, "instructions": {"type": "string", "max": 500}}'),
  ('billing.payment_account_confirmed', 'success', 'atomic', 'A',
   '{"accountName": {"type": "string", "max": 100}, "bankName": {"type": "string", "max": 100},
     "accountNumber": {"type": "string", "max": 10}, "instructions": {"type": "string", "max": 500},
     "oldAccountName": {"type": "string", "max": 100, "nullable": true},
     "oldBankName": {"type": "string", "max": 100, "nullable": true},
     "oldAccountNumber": {"type": "string", "max": 10, "nullable": true},
     "oldInstructions": {"type": "string", "max": 500, "nullable": true}}'),
  ('billing.payment_account_hidden', 'success', 'atomic', 'A',
   '{"accountName": {"type": "string", "max": 100, "nullable": true},
     "bankName": {"type": "string", "max": 100, "nullable": true},
     "accountNumber": {"type": "string", "max": 10, "nullable": true},
     "withdrawnChangeId": {"type": "string", "max": 36, "nullable": true}}'),
  ('billing.payment_account_proposed', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}'),
  ('billing.payment_account_confirmed', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}'),
  ('billing.payment_account_hidden', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}');

INSERT INTO jobs.event_types (name, schema_version, scope, owner_module, payload_spec) VALUES
  ('billing.account.proposed', 1, 'platform', 'billing', '{}'),
  ('billing.account.confirmed', 1, 'platform', 'billing', '{}'),
  ('billing.account.hidden', 1, 'platform', 'billing', '{}');
