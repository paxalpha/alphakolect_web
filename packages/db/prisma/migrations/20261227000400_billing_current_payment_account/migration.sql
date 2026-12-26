-- P10: the account, for a business's people who see its subscription and for the billing team. No one else gets a row.
-- Forward-only.

CREATE FUNCTION billing.current_payment_account(p_session_id uuid)
RETURNS TABLE (account_name text, bank_name text, account_number text, instructions text, updated_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT a.account_name, a.bank_name, a.account_number, a.instructions, a.updated_at
    FROM identity.session_authority(p_session_id) s
    JOIN billing.payment_account a ON a.id = 1
   WHERE s.scope = 'full'
     AND ((s.audience = 'merchant' AND 'merchant.subscription.read' = ANY (s.permissions))
       OR (s.audience = 'platform' AND ('platform.billing.read' = ANY (s.permissions)
             OR 'platform.billing.account' = ANY (s.permissions))));
$fn$;
REVOKE ALL ON FUNCTION billing.current_payment_account(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.current_payment_account(uuid) TO alphakolect_app;
