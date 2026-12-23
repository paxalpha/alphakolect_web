-- P11 investments, first slice: the permissions, the activity events, the commands and the reads. Same discipline as
-- the loan functions: the caller's session; locks in the global order (the business 2, the actor 3, role 7, branch 8,
-- the customer 16, then the investment rows 21); contested inserts last (L3). Nothing here posts to the ledger.
-- Events carry identifiers, amounts and the member's reason. Forward-only; earlier migrations untouched.

INSERT INTO identity.permission_catalog (identifier, scope, grantable, description) VALUES
  ('merchant.investments.read', 'merchant', true, 'See investment products and investment applications.'),
  ('merchant.investments.manage', 'merchant', true, 'Add, change and archive investment products.'),
  ('merchant.investments.apply', 'merchant', true, 'Record or cancel an investment application for a customer.'),
  ('merchant.investments.approve', 'merchant', true,
   'Approve or reject investment applications that someone else recorded.');

INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('investments.product_created', 'success', 'atomic', 'A', '{}'),
  ('investments.product_updated', 'success', 'atomic', 'A',
   '{"fields": {"type": "string_list", "maxItems": 8, "max": 32}, "status": {"type": "string", "max": 16}}'),
  ('investments.application_submitted', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "principalMinor": {"type": "string", "max": 20}}'),
  ('investments.application_approved', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "principalMinor": {"type": "string", "max": 20}, "reason": {"type": "string", "max": 300}}'),
  ('investments.application_rejected', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "principalMinor": {"type": "string", "max": 20}, "reason": {"type": "string", "max": 300}}'),
  ('investments.application_cancelled', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "principalMinor": {"type": "string", "max": 20}, "reason": {"type": "string", "max": 300}}'),
  -- A refusal by the database alone (a permission withdrawn between the API's check and the command's), best effort.
  ('investments.product_created', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}'),
  ('investments.product_updated', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}'),
  ('investments.application_submitted', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}'),
  ('investments.application_approved', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}'),
  ('investments.application_rejected', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}'),
  ('investments.application_cancelled', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}');

-- A product command's answer, so a member who may change products but not read them still gets what they changed.
CREATE FUNCTION investments.product_result(p_outcome text, p_product_id uuid)
 RETURNS TABLE(outcome text, id uuid, name text, rate_bp integer, term_days integer, min_principal_minor bigint, max_principal_minor bigint, status text, created_at timestamp with time zone, updated_at timestamp with time zone, archived_at timestamp with time zone)
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT p_outcome, p.id, p.name, p.rate_bp, p.term_days, p.min_principal_minor, p.max_principal_minor, p.status, p.created_at, p.updated_at, p.archived_at
    FROM (SELECT 1) x LEFT JOIN investments.products p ON p.id = p_product_id;
$function$;
REVOKE ALL ON FUNCTION investments.product_result(text, uuid) FROM PUBLIC;
