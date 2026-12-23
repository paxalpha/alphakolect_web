-- P11 loans, first slice: the permissions, the activity events, the commands and the reads. Every merchant command takes
-- the caller's session and locks in the global order (P5 §7.2): the business (2), the actor (3), the actor's role (7)
-- and branch (8), the customer (16), then the loans rows (20); contested inserts last (L3). It asks
-- tenancy.assert_authority, writes, and records its activity event (pattern A). A staff member restricted to a branch
-- reaches only that branch's customers (P5 §7.6). Nothing here posts to the ledger. Events carry identifiers and
-- amounts only (TA-14). Forward-only; earlier migrations untouched.

INSERT INTO identity.permission_catalog (identifier, scope, grantable, description) VALUES
  ('merchant.loans.read', 'merchant', true,
   'See loan products, loan applications and their repayment schedules.'),
  ('merchant.loans.manage', 'merchant', true, 'Add, change and archive loan products.'),
  ('merchant.loans.apply', 'merchant', true, 'Record or cancel a loan application for a customer.'),
  ('merchant.loans.approve', 'merchant', true,
   'Approve or reject loan applications that someone else recorded.');

INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('loans.product_created', 'success', 'atomic', 'A', '{}'),
  ('loans.product_updated', 'success', 'atomic', 'A',
   '{"fields": {"type": "string_list", "maxItems": 8, "max": 32}, "status": {"type": "string", "max": 16}}'),
  ('loans.application_submitted', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "principalMinor": {"type": "string", "max": 20}}'),
  ('loans.application_approved', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "principalMinor": {"type": "string", "max": 20}}'),
  ('loans.application_rejected', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "principalMinor": {"type": "string", "max": 20}}'),
  ('loans.application_cancelled', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "principalMinor": {"type": "string", "max": 20}}'),
  -- A refusal by the database alone (a permission withdrawn between the API's check and the command's), best effort.
  ('loans.product_created', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}'),
  ('loans.product_updated', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}'),
  ('loans.application_submitted', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}'),
  ('loans.application_approved', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}'),
  ('loans.application_rejected', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}'),
  ('loans.application_cancelled', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}');
