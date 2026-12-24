-- P10 slice 3: while a business is restricted its members hold only the kept permissions. The restriction is applied
-- where actions are authorised, not in identity.permissions_of: that also decides who must use a second factor, and a
-- restricted owner must still use one. Forward-only; earlier migrations untouched.

-- The resolver also says whether the business is restricted, so the API can say why it refuses. The return type
-- changes, so the function is recreated with the same grant.
DROP FUNCTION identity.session_authority(uuid);
CREATE FUNCTION identity.session_authority(p_session_id uuid)
RETURNS TABLE (
  identity_id uuid, audience text, membership_id uuid, merchant_id uuid, scope text,
  kind text, role_id uuid, branch_id uuid, role_status text, branch_status text, permissions text[],
  restricted boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT v.identity_id, v.audience, v.membership_id, v.merchant_id, v.scope, v.kind, v.role_id, v.branch_id,
         r."status", b."status",
         CASE WHEN x.restricted AND v.audience = 'merchant'
              THEN ARRAY(SELECT c.identifier FROM identity.permission_catalog c
                          WHERE c.kept_when_restricted AND c.identifier = ANY (held.permissions)
                          ORDER BY c.identifier)
              ELSE held.permissions END,
         x.restricted
    FROM identity.validate_session(p_session_id) v
    LEFT JOIN tenancy.roles r ON r."merchant_id" = v.merchant_id AND r."id" = v.role_id
    LEFT JOIN tenancy.branches b ON b."merchant_id" = v.merchant_id AND b."id" = v.branch_id
   -- OFFSET 0 keeps each computed once, not once for every catalogue row read above.
   CROSS JOIN LATERAL (SELECT identity.permissions_of(v.audience, v.scope, v.kind, v.membership_id, v.merchant_id,
                                                      v.role_id) AS permissions OFFSET 0) held
   CROSS JOIN LATERAL (SELECT billing.is_restricted(v.merchant_id) AS restricted OFFSET 0) x;
$fn$;
REVOKE ALL ON FUNCTION identity.session_authority(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.session_authority(uuid) TO alphakolect_app;
