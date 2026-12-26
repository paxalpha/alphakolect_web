-- P10: what the activity record says of switching automatic issuing. Forward-only.

INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('billing.automatic_issuing_set', 'success', 'atomic', 'A', '{"enabled": {"type": "boolean"}}'),
  ('billing.automatic_issuing_set', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}');
