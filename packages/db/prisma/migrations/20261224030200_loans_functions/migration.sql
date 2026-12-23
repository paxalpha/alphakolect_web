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

-- The schedule of a loan: the principal and the interest each divided into p_count whole-kobo parts, the odd kobo in the
-- last instalment, so the parts always add up to the principal and to the interest (owner Q5).
CREATE FUNCTION loans.schedule(p_principal_minor bigint, p_interest_minor bigint, p_count integer)
 RETURNS TABLE(number integer, principal_minor bigint, interest_minor bigint, amount_minor bigint)
 LANGUAGE sql
 IMMUTABLE
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT n, p, i, p + i
    FROM (SELECT n,
                 CASE WHEN n < p_count THEN p_principal_minor / p_count
                      ELSE p_principal_minor - (p_principal_minor / p_count) * (p_count - 1) END AS p,
                 CASE WHEN n < p_count THEN p_interest_minor / p_count
                      ELSE p_interest_minor - (p_interest_minor / p_count) * (p_count - 1) END AS i
            FROM generate_series(1, p_count) AS n) s
   ORDER BY n;
$function$;
REVOKE ALL ON FUNCTION loans.schedule(bigint, bigint, integer) FROM PUBLIC;

-- A product command's answer, so a member who may change products but not read them still gets what they changed.
CREATE FUNCTION loans.product_result(p_outcome text, p_product_id uuid)
 RETURNS TABLE(outcome text, id uuid, name text, interest_rate_bp integer, frequency text, installments integer, charge_minor bigint, min_principal_minor bigint, max_principal_minor bigint, status text, created_at timestamp with time zone, updated_at timestamp with time zone, archived_at timestamp with time zone)
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT p_outcome, p.id, p.name, p.interest_rate_bp, p.frequency, p.installments, p.charge_minor,
         p.min_principal_minor, p.max_principal_minor, p.status, p.created_at, p.updated_at, p.archived_at
    FROM (SELECT 1) x LEFT JOIN loans.products p ON p.id = p_product_id;
$function$;
REVOKE ALL ON FUNCTION loans.product_result(text, uuid) FROM PUBLIC;
