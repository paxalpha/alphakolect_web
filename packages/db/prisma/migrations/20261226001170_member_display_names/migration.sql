-- Names for members (P14 walk, finding 15). A display name belongs to the membership, not the identity: one person can
-- work for two businesses, or in two roles, under different names. It is personal data, so it is in no audit summary,
-- log or outbox payload. Only new columns and new functions: nothing the previous release calls changes.

ALTER TABLE tenancy.merchant_memberships ADD COLUMN display_name text
  CONSTRAINT merchant_memberships_display_name_valid CHECK (
    display_name IS NULL OR (char_length(display_name) BETWEEN 1 AND 100 AND display_name = btrim(display_name)
                             AND display_name !~ '[[:cntrl:]]'));
ALTER TABLE tenancy.invitations ADD COLUMN display_name text
  CONSTRAINT invitations_display_name_valid CHECK (
    display_name IS NULL OR (char_length(display_name) BETWEEN 1 AND 100 AND display_name = btrim(display_name)
                             AND display_name !~ '[[:cntrl:]]'));
ALTER TABLE identity.platform_memberships ADD COLUMN display_name text
  CONSTRAINT platform_memberships_display_name_valid CHECK (
    display_name IS NULL OR (char_length(display_name) BETWEEN 1 AND 100 AND display_name = btrim(display_name)
                             AND display_name !~ '[[:cntrl:]]'));

-- The name given with an invitation becomes the membership's when the invitation is accepted, whatever the path.
CREATE FUNCTION tenancy.carry_invited_name()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  UPDATE tenancy.merchant_memberships mm SET display_name = NEW.display_name WHERE mm.id = NEW.accepted_membership_id;
  RETURN NULL;
END
$function$;
REVOKE ALL ON FUNCTION tenancy.carry_invited_name() FROM PUBLIC;
CREATE TRIGGER invitations_carry_name AFTER UPDATE OF accepted_membership_id ON tenancy.invitations
  FOR EACH ROW WHEN (NEW.accepted_membership_id IS NOT NULL AND NEW.display_name IS NOT NULL)
  EXECUTE FUNCTION tenancy.carry_invited_name();

-- ── reads, under the same permissions as the lists they accompany ──
CREATE FUNCTION tenancy.member_names(p_session_id uuid, p_membership_ids uuid[])
 RETURNS TABLE(membership_id uuid, display_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT mm.id, mm.display_name
    FROM identity.session_authority(p_session_id) a
    JOIN tenancy.merchant_memberships mm ON mm.merchant_id = a.merchant_id
   WHERE a.audience = 'merchant' AND 'merchant.members.read' = ANY (a.permissions)
     AND mm.id = ANY (p_membership_ids) AND mm.display_name IS NOT NULL;
$function$;

CREATE FUNCTION tenancy.invitation_names(p_session_id uuid, p_invitation_ids uuid[])
 RETURNS TABLE(invitation_id uuid, display_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT i.id, i.display_name
    FROM identity.session_authority(p_session_id) a
    JOIN tenancy.invitations i ON i.merchant_id = a.merchant_id
   WHERE a.audience = 'merchant' AND 'merchant.invitations.read' = ANY (a.permissions)
     AND i.id = ANY (p_invitation_ids) AND i.display_name IS NOT NULL;
$function$;

CREATE FUNCTION identity.platform_staff_names(p_session_id uuid, p_membership_ids uuid[])
 RETURNS TABLE(membership_id uuid, display_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT pm.id, pm.display_name
    FROM identity.session_authority(p_session_id) a
    JOIN identity.platform_memberships pm ON pm.role <> 'super_admin'
   WHERE a.audience = 'platform' AND 'platform.staff.manage' = ANY (a.permissions)
     AND pm.id = ANY (p_membership_ids) AND pm.display_name IS NOT NULL;
$function$;

-- ── writes ──
INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('merchant.member_renamed', 'success', 'atomic', 'A', '{}'),
  ('merchant.member_renamed', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}'),
  ('merchant.member_renamed', 'failure', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}'),
  ('platform.staff_renamed', 'success', 'atomic', 'A', '{}'),
  ('platform.staff_renamed', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}'),
  ('platform.staff_renamed', 'failure', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}');

-- The name of an invitation just issued, in the issuing transaction.
CREATE FUNCTION tenancy.name_invitation(p_session_id uuid, p_invitation_id uuid, p_display_name text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_merchant uuid;
  v_actor uuid;
BEGIN
  SELECT v.merchant_id, v.membership_id INTO v_merchant, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN 'forbidden';
  END IF;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_invitations(NULL, ARRAY[p_invitation_id]);
  IF tenancy.assert_authority(p_session_id, 'merchant.invitations.manage') <> 'ok' THEN
    RETURN 'forbidden';
  END IF;
  UPDATE tenancy.invitations i SET display_name = p_display_name
   WHERE i.id = p_invitation_id AND i.merchant_id = v_merchant AND i.accepted_at IS NULL AND i.revoked_at IS NULL;
  RETURN CASE WHEN FOUND THEN 'ok' ELSE 'not_found' END;
END
$function$;

-- Set or clear a member's name. Only the owner changes the owner's.
CREATE FUNCTION tenancy.name_member(p_session_id uuid, p_membership_id uuid, p_display_name text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_merchant uuid;
  v_actor uuid;
  v_actor_identity uuid;
  v_target_id uuid;
  v_kind text;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id INTO v_merchant, v_actor, v_actor_identity
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN 'forbidden';
  END IF;
  SELECT mm.id INTO v_target_id FROM tenancy.merchant_memberships mm
   WHERE mm.id = p_membership_id AND mm.merchant_id = v_merchant;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor, v_target_id]);
  IF tenancy.assert_authority(p_session_id, 'merchant.members.manage') <> 'ok' THEN
    RETURN 'forbidden';
  END IF;
  SELECT mm.kind INTO v_kind FROM tenancy.merchant_memberships mm
   WHERE mm.id = v_target_id AND mm.merchant_id = v_merchant;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF v_kind = 'owner' AND v_target_id <> v_actor THEN
    RETURN 'owner_protected';
  END IF;
  UPDATE tenancy.merchant_memberships mm SET display_name = p_display_name WHERE mm.id = v_target_id;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'merchant.member_renamed', 'membership',
          v_target_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id, '{}'::jsonb);
  RETURN 'ok';
END
$function$;

CREATE FUNCTION identity.name_platform_staff(p_session_id uuid, p_membership_id uuid, p_display_name text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
BEGIN
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN 'forbidden';
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], ARRAY[p_membership_id]);
  IF tenancy.assert_authority(p_session_id, 'platform.staff.manage') <> 'ok' THEN
    RETURN 'forbidden';
  END IF;
  UPDATE identity.platform_memberships pm SET display_name = p_display_name
   WHERE pm.id = p_membership_id AND pm.role <> 'super_admin';
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (NULL, v_actor_identity, 'platform', v_actor, 'platform.staff_renamed', 'platform_membership',
          p_membership_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id, '{}'::jsonb);
  RETURN 'ok';
END
$function$;

REVOKE ALL ON FUNCTION tenancy.member_names(uuid, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tenancy.member_names(uuid, uuid[]) TO alphakolect_app;
REVOKE ALL ON FUNCTION tenancy.invitation_names(uuid, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tenancy.invitation_names(uuid, uuid[]) TO alphakolect_app;
REVOKE ALL ON FUNCTION identity.platform_staff_names(uuid, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.platform_staff_names(uuid, uuid[]) TO alphakolect_app;
REVOKE ALL ON FUNCTION tenancy.name_invitation(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tenancy.name_invitation(uuid, uuid, text) TO alphakolect_app;
REVOKE ALL ON FUNCTION tenancy.name_member(uuid, uuid, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tenancy.name_member(uuid, uuid, text, text, text, text) TO alphakolect_app;
REVOKE ALL ON FUNCTION identity.name_platform_staff(uuid, uuid, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.name_platform_staff(uuid, uuid, text, text, text, text) TO alphakolect_app;
