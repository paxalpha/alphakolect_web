-- P10: what the activity record says of sending a notice again, and of reading the list of those needing attention.
-- Forward-only.

INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('billing.notice_resent', 'success', 'atomic', 'A',
   '{"billingOn": {"type": "string", "max": 10}, "attempt": {"type": "integer"}}'),
  ('billing.notice_resent', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}'),
  ('platform.billing_notices_read', 'success', 'sensitive_read', NULL,
   '{"limit": {"type": "integer"}, "continued": {"type": "boolean"}}'),
  ('platform.billing_notices_read', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}');
