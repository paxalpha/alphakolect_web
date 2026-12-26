-- P10 slice 4: what the activity record says of a cancellation. Forward-only.

INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('billing.cancellation_requested', 'success', 'atomic', 'A',
   '{"billingOn": {"type": "string", "max": 10}, "reason": {"type": "string", "max": 200}}'),
  ('billing.invoice_cancelled', 'success', 'atomic', 'A', '{"billingOn": {"type": "string", "max": 10}}'),
  ('billing.cancellation_declined', 'success', 'atomic', 'A', '{"billingOn": {"type": "string", "max": 10}}'),
  ('billing.cancellation_requested', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}'),
  ('billing.invoice_cancelled', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}'),
  ('billing.cancellation_declined', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}'),
  ('platform.billing_cancellations_read', 'success', 'sensitive_read', NULL,
   '{"limit": {"type": "integer"}, "continued": {"type": "boolean"}}'),
  ('platform.billing_cancellations_read', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}');
