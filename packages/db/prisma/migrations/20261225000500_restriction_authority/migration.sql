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

-- The write-time re-check, as it was, with the restriction.
CREATE OR REPLACE FUNCTION "tenancy"."assert_authority"(p_session_id uuid, p_permission text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_scope    text;
  v_audience text;
  v_merchant uuid;
  v_member   uuid;
  v_role     uuid;
  v_session  record;
BEGIN
  SELECT c."scope" INTO v_scope FROM identity.permission_catalog c WHERE c."identifier" = p_permission;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'assert_authority: % is not a catalog permission', p_permission
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- Unlocked lookup: which rows carry the actor's authority.
  SELECT v.audience, v.merchant_id, v.membership_id INTO v_audience, v_merchant, v_member
    FROM identity.validate_session(p_session_id) v;
  IF NOT FOUND THEN
    RETURN 'unauthenticated';
  END IF;
  -- A permission of the other scope is never held; no lock is needed to know it.
  IF (v_scope = 'platform') <> (v_audience = 'platform') THEN
    RETURN 'forbidden';
  END IF;

  -- Re-assert the caller's authority locks, in category order, never waiting.
  IF v_audience = 'platform' THEN
    PERFORM 1 FROM identity.platform_memberships pm WHERE pm."id" = v_member FOR SHARE NOWAIT;
  ELSE
    PERFORM 1 FROM tenancy.merchants m WHERE m."id" = v_merchant FOR SHARE NOWAIT;
    SELECT mm."role_id" INTO v_role FROM tenancy.merchant_memberships mm WHERE mm."id" = v_member FOR SHARE NOWAIT;
    IF v_role IS NOT NULL THEN
      PERFORM 1 FROM tenancy.roles r WHERE r."merchant_id" = v_merchant AND r."id" = v_role FOR SHARE NOWAIT;
    END IF;
  END IF;

  -- Re-read under the locks: at READ COMMITTED this statement sees every revocation committed before they were held.
  SELECT v.* INTO v_session FROM identity.validate_session(p_session_id) v;
  IF NOT FOUND THEN
    RETURN 'unauthenticated';
  END IF;
  IF p_permission = ANY (identity.permissions_of(v_session.audience, v_session.scope, v_session.kind,
                                                v_session.membership_id, v_session.merchant_id, v_session.role_id)) THEN
    -- A restricted business keeps only the kept permissions (BR-10.4); the resolver withholds the same.
    IF v_audience = 'merchant' AND billing.is_restricted(v_merchant)
       AND NOT (SELECT c.kept_when_restricted FROM identity.permission_catalog c WHERE c."identifier" = p_permission)
    THEN
      RETURN 'forbidden';
    END IF;
    RETURN 'ok';
  END IF;
  RETURN 'forbidden';
END
$fn$;
