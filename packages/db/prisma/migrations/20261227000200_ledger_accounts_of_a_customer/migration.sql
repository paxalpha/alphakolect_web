-- ledger.list_accounts can answer one customer's sub-accounts alone, so that their page need not read every customer's
-- and agent's. A customer of another business has none here.
DROP FUNCTION ledger.list_accounts(uuid, boolean);
CREATE FUNCTION ledger.list_accounts(p_session_id uuid, p_include_subaccounts boolean DEFAULT false, p_customer_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(id uuid, code text, name text, type text, status text, non_negative boolean, is_system boolean, parent_account_id uuid, subject_type text, subject_id uuid, balance_minor text, created_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT a.id, a.code, a.name, a.type, a.status, a.non_negative, a.is_system, a.parent_account_id, a.subject_type,
         a.subject_id,
         (p.balance_minor + coalesce((SELECT sum(cp.balance_minor)
                                        FROM ledger.accounts c
                                        JOIN ledger.balance_projection cp
                                          ON cp.merchant_id = s.merchant_id AND cp.account_id = c.id
                                       WHERE c.merchant_id = s.merchant_id AND c.parent_account_id = a.id), 0))::text,
         a.created_at
    FROM identity.session_authority(p_session_id) s
    JOIN ledger.accounts a ON a.merchant_id = s.merchant_id
    JOIN ledger.balance_projection p ON p.merchant_id = s.merchant_id AND p.account_id = a.id
   WHERE s.audience = 'merchant' AND 'merchant.ledger.read' = ANY (s.permissions)
     AND CASE WHEN p_customer_id IS NULL THEN p_include_subaccounts OR a.subject_type IS NULL
              ELSE a.subject_type = 'customer' AND a.subject_id = p_customer_id END
   ORDER BY a.code, a.subject_type NULLS FIRST, a.subject_id NULLS FIRST;
$function$;

REVOKE ALL ON FUNCTION ledger.list_accounts(uuid, boolean, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ledger.list_accounts(uuid, boolean, uuid) TO alphakolect_app;
