-- P10 slice 2: the permissions, activity events and functions of payments. Each takes the caller's session and decides
-- the permission inside (ADR-16). Lock order: the business (2), the actor (1, 3, 7), billing (19). Nothing here posts
-- to the ledger or calls a provider.

INSERT INTO identity.permission_catalog (identifier, scope, grantable, description) VALUES
  ('merchant.subscription.pay', 'merchant', true,
   'Report a payment made to AlphaKolect for an invoice'),
  ('platform.billing.record', 'platform', true,
   'Record a payment a business made outside the app'),
  ('platform.billing.verify', 'platform', true,
   'Confirm or reject a payment somebody else reported or recorded');

INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('billing.payment_submitted', 'success', 'atomic', 'A',
   '{"amountMinor": {"type": "string", "max": 20}, "method": {"type": "string", "max": 16}}'),
  ('billing.payment_confirmed', 'success', 'atomic', 'A', '{"amountMinor": {"type": "string", "max": 20}}'),
  ('billing.payment_rejected', 'success', 'atomic', 'A', '{"reason": {"type": "string", "max": 200}}'),
  ('billing.payment_submitted', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}'),
  ('billing.payment_confirmed', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}'),
  ('billing.payment_rejected', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}'),
  ('platform.billing_payments_read', 'success', 'sensitive_read', NULL,
   '{"limit": {"type": "integer"}, "continued": {"type": "boolean"}}'),
  ('platform.billing_payments_read', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}');
