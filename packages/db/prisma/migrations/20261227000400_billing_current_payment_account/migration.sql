-- P10: the account as a business's people who see its subscription, and the billing team, read it; and the proposal
-- waiting for a second person, for the team alone. Forward-only.

CREATE FUNCTION billing.current_payment_account(p_session_id uuid)
RETURNS TABLE (account_name text, bank_name text, account_number text, instructions text, hidden boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT c.account_name, c.bank_name, c.account_number, c.instructions, a.hidden
    FROM identity.session_authority(p_session_id) s
    JOIN billing.payment_account a ON a.id = 1
    LEFT JOIN LATERAL (
      SELECT x.account_name, x.bank_name, x.account_number, x.instructions FROM billing.payment_account_changes x
       WHERE x.status = 'confirmed' AND NOT a.hidden ORDER BY x.confirmed_at DESC, x.id DESC LIMIT 1) c ON true
   WHERE s.scope = 'full'
     AND ((s.audience = 'merchant' AND 'merchant.subscription.read' = ANY (s.permissions))
       OR (s.audience = 'platform' AND ('platform.billing.read' = ANY (s.permissions)
             OR 'platform.billing.account' = ANY (s.permissions))));
$fn$;
REVOKE ALL ON FUNCTION billing.current_payment_account(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.current_payment_account(uuid) TO alphakolect_app;

CREATE FUNCTION billing.proposed_payment_account(p_session_id uuid)
RETURNS TABLE (change_id uuid, account_name text, bank_name text, account_number text, instructions text,
  proposed_at timestamptz, proposed_by_you boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT c.id, c.account_name, c.bank_name, c.account_number, c.instructions, c.proposed_at,
         c.proposed_by_identity_id = s.identity_id
    FROM identity.session_authority(p_session_id) s
    JOIN billing.payment_account_changes c ON c.status = 'proposed'
   WHERE s.scope = 'full' AND s.audience = 'platform'
     AND ('platform.billing.read' = ANY (s.permissions) OR 'platform.billing.account' = ANY (s.permissions));
$fn$;
REVOKE ALL ON FUNCTION billing.proposed_payment_account(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.proposed_payment_account(uuid) TO alphakolect_app;
