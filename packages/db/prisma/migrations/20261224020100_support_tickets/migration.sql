-- P12 platform services: support tickets (docs/architecture/P12_IMPLEMENTATION_PLAN.md §4.6; manifest S-01 to S-08;
-- the owner's Q7: the business owner and staff the owner allows open tickets to AlphaKolect). The first real outbox
-- events (§19.1).
--
-- - support.tickets and support.messages: a business's own records (RLS, no application privilege; functions only).
--   A message is never edited or deleted. Message text is plain text; it goes into no audit record and no event.
-- - Every change locks the ticket's own row (a new ticket: the business's row) before its events, and writes its audit
--   event and its outbox event in the same transaction.
-- Not in this slice: attachments (documents do not exist), email, internal notes, assignment and the close-after-14-days
-- task. A billing-restricted business is not treated differently (S11b is not answered; nothing restricts one yet).
-- Forward-only; earlier migrations untouched.

-- ── permissions (D12) ──
INSERT INTO identity.permission_catalog (identifier, scope, grantable, description) VALUES
  ('merchant.support.read', 'merchant', true, 'Read the business''s support tickets to AlphaKolect.'),
  ('merchant.support.create', 'merchant', true, 'Open support tickets to AlphaKolect and reply to them.'),
  ('platform.support.read', 'platform', true, 'Read every business''s support tickets.'),
  ('platform.support.manage', 'platform', true, 'Reply to support tickets and change their state.');

-- ── audit events: ids and closed values only ──
INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('support.ticket_opened', 'success', 'atomic', 'A', '{"category": {"type": "string", "max": 16}}'),
  ('support.message_added', 'success', 'atomic', 'A', '{"reopened": {"type": "boolean"}}'),
  ('support.ticket_status_changed', 'success', 'atomic', 'A',
   '{"from": {"type": "string", "max": 24}, "to": {"type": "string", "max": 24}}'),
  ('platform.support_queue_read', 'success', 'sensitive_read', NULL,
   '{"limit": {"type": "integer"}, "continued": {"type": "boolean"}}'),
  ('platform.support_ticket_read', 'success', 'sensitive_read', NULL, '{}');

-- ── the outbox events: the ticket's id and nothing of its text ──
INSERT INTO jobs.event_types (name, schema_version, scope, owner_module, payload_spec) VALUES
  ('support.ticket.opened', 1, 'platform', 'support', '{"ticketId": {"type": "uuid", "required": true}}'),
  ('support.request.replied', 1, 'platform', 'support', '{"ticketId": {"type": "uuid", "required": true}}'),
  ('support.message.added', 1, 'tenant', 'support', '{"ticketId": {"type": "uuid", "required": true}}'),
  ('support.ticket.status_changed', 1, 'tenant', 'support', '{"ticketId": {"type": "uuid", "required": true}}');
