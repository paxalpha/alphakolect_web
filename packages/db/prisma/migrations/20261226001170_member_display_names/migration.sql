-- Names for members (P14 walk, finding 15). A display name belongs to the membership, not the identity: one person can
-- work for two businesses, or in two roles, under different names. It is personal data, so it is in no audit summary,
-- log or outbox payload. Only new columns and new functions: nothing the previous release calls changes.

-- The length is two comparisons: a BETWEEN inside this AND would be stored differently after a dump and restore.
ALTER TABLE tenancy.merchant_memberships ADD COLUMN display_name text
  CONSTRAINT merchant_memberships_display_name_valid CHECK (
    display_name IS NULL OR (char_length(display_name) >= 1 AND char_length(display_name) <= 100
                             AND display_name = btrim(display_name) AND display_name !~ '[[:cntrl:]]'));
ALTER TABLE tenancy.invitations ADD COLUMN display_name text
  CONSTRAINT invitations_display_name_valid CHECK (
    display_name IS NULL OR (char_length(display_name) >= 1 AND char_length(display_name) <= 100
                             AND display_name = btrim(display_name) AND display_name !~ '[[:cntrl:]]'));
ALTER TABLE identity.platform_memberships ADD COLUMN display_name text
  CONSTRAINT platform_memberships_display_name_valid CHECK (
    display_name IS NULL OR (char_length(display_name) >= 1 AND char_length(display_name) <= 100
                             AND display_name = btrim(display_name) AND display_name !~ '[[:cntrl:]]'));

-- A new row takes its name as it is written, so that no operation gains a second step. The name of a new invitation
-- or platform staff member is given to the issuing transaction as a setting local to it; only the functions that decide
-- who may invite or add staff insert those rows.
CREATE FUNCTION tenancy.name_new_row()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  NEW.display_name := nullif(current_setting('alphakolect.new_display_name', true), '');
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION tenancy.name_new_row() FROM PUBLIC;
CREATE TRIGGER invitations_name BEFORE INSERT ON tenancy.invitations
  FOR EACH ROW EXECUTE FUNCTION tenancy.name_new_row();
CREATE TRIGGER platform_memberships_name BEFORE INSERT ON identity.platform_memberships
  FOR EACH ROW EXECUTE FUNCTION tenancy.name_new_row();

-- A membership made by accepting an invitation takes the invited name, whatever the path: the newest open invitation
-- of this identity to this business (a reissue revokes the earlier ones).
CREATE FUNCTION tenancy.carry_invited_name()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  NEW.display_name := (SELECT i.display_name FROM tenancy.invitations i
                        WHERE i.merchant_id = NEW.merchant_id AND i.identity_id = NEW.identity_id
                          AND i.accepted_at IS NULL AND i.revoked_at IS NULL
                        ORDER BY i.created_at DESC, i.id DESC LIMIT 1);
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION tenancy.carry_invited_name() FROM PUBLIC;
CREATE TRIGGER memberships_carry_name BEFORE INSERT ON tenancy.merchant_memberships
  FOR EACH ROW EXECUTE FUNCTION tenancy.carry_invited_name();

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

-- The platform team's view of one business's members gains the name in the same recorded read. A column is added at the
-- end, so the previous release, which names its columns, reads as before.
DROP FUNCTION tenancy.platform_list_merchant_members(uuid, uuid, integer, timestamp with time zone, uuid, text, text, text);
CREATE FUNCTION tenancy.platform_list_merchant_members(p_session_id uuid, p_merchant_id uuid, p_limit integer, p_after_created_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_id uuid DEFAULT NULL::uuid, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, id uuid, kind text, status text, email text, role_id uuid, branch_id uuid, created_at timestamp with time zone, deactivated_at timestamp with time zone, display_name text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'page size out of range' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF (p_after_created_at IS NULL) <> (p_after_id IS NULL) THEN
    RAISE EXCEPTION 'a cursor position has both its timestamp and its id' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- Unlocked lookup (§7.2): the actor. Then the footprint — the actor's platform membership (S) — and the authority,
  -- under that lock (§7.5).
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::uuid, NULL::uuid,
                        NULL::timestamptz, NULL::timestamptz, NULL::text;
    RETURN;
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  IF tenancy.assert_authority(p_session_id, 'platform.merchants.read') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::uuid, NULL::uuid,
                        NULL::timestamptz, NULL::timestamptz, NULL::text;
    RETURN;
  END IF;
  -- A business that does not exist (none is ever deleted): not found, and nothing was read.
  IF NOT EXISTS (SELECT 1 FROM tenancy.merchants m WHERE m.id = p_merchant_id) THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::uuid, NULL::uuid,
                        NULL::timestamptz, NULL::timestamptz, NULL::text;
    RETURN;
  END IF;

  -- The read event first (§8.2a rule 7), against the business whose members are read.
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (p_merchant_id, v_actor_identity, 'platform', v_actor, 'platform.merchant_members_read', 'merchant',
          p_merchant_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('limit', p_limit, 'continued', p_after_id IS NOT NULL));
  -- Then the page: one statement over the memberships and their identities, no row locks — the first page, or the
  -- rows after the cursor's position.
  IF p_after_id IS NULL THEN
    RETURN QUERY
    SELECT 'ok', mm.id, mm.kind, mm.status, i.email, mm.role_id, mm.branch_id, mm.created_at, mm.deactivated_at, mm.display_name
      FROM tenancy.merchant_memberships mm
      JOIN identity.identities i ON i.id = mm.identity_id
     WHERE mm.merchant_id = p_merchant_id
     ORDER BY mm.created_at DESC, mm.id DESC
     LIMIT p_limit + 1;
  ELSE
    RETURN QUERY
    SELECT 'ok', mm.id, mm.kind, mm.status, i.email, mm.role_id, mm.branch_id, mm.created_at, mm.deactivated_at, mm.display_name
      FROM tenancy.merchant_memberships mm
      JOIN identity.identities i ON i.id = mm.identity_id
     WHERE mm.merchant_id = p_merchant_id AND (mm.created_at, mm.id) < (p_after_created_at, p_after_id)
     ORDER BY mm.created_at DESC, mm.id DESC
     LIMIT p_limit + 1;
  END IF;
END
$function$;

-- ── writes ──
INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('merchant.member_renamed', 'success', 'atomic', 'A', '{}'),
  ('merchant.member_renamed', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}'),
  ('merchant.member_renamed', 'failure', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}'),
  ('platform.staff_renamed', 'success', 'atomic', 'A', '{}'),
  ('platform.staff_renamed', 'denied', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}'),
  ('platform.staff_renamed', 'failure', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}');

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
REVOKE ALL ON FUNCTION tenancy.name_member(uuid, uuid, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tenancy.name_member(uuid, uuid, text, text, text, text) TO alphakolect_app;
REVOKE ALL ON FUNCTION identity.name_platform_staff(uuid, uuid, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.name_platform_staff(uuid, uuid, text, text, text, text) TO alphakolect_app;
REVOKE ALL ON FUNCTION tenancy.platform_list_merchant_members(uuid, uuid, integer, timestamp with time zone, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tenancy.platform_list_merchant_members(uuid, uuid, integer, timestamp with time zone, uuid, text, text, text) TO alphakolect_app;
