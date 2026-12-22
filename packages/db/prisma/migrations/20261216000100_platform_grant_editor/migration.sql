UPDATE identity.permission_catalog c SET description = wording.description
  FROM (VALUES
    ('platform.merchants.read', 'View the businesses on AlphaKolect and their members.'),
    ('platform.audit.read', 'Read platform audit history, including recorded access refusals.')
  ) AS wording(identifier, description)
 WHERE c.identifier = wording.identifier;

ALTER TABLE identity.permission_catalog
  ADD CONSTRAINT permission_catalog_platform_editor_described
    CHECK (scope <> 'platform' OR NOT grantable OR status <> 'active'
      OR identifier ~ '(^|\.)(payments?|wallets?|providers?|payouts?)(\.|$)'
      OR (description IS NOT NULL AND char_length(description) BETWEEN 1 AND 200));

INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('platform.grant_catalogue_read', 'success', 'sensitive_read', NULL, '{}'),
  ('platform.grant_catalogue_read', 'denied', 'best_effort', NULL, '{"reason":{"type":"string","max":64}}'),
  ('platform.grants_edited', 'success', 'atomic', 'A',
   '{"before":{"type":"string_list","maxItems":32,"max":100},"after":{"type":"string_list","maxItems":32,"max":100}}'),
  ('platform.grants_edited', 'denied', 'best_effort', NULL, '{"reason":{"type":"string","max":64}}'),
  ('platform.grants_edited', 'failure', 'best_effort', NULL, '{"reason":{"type":"string","max":64}}');

CREATE FUNCTION identity.editable_platform_permissions()
RETURNS TABLE(identifier text, description text)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT c.identifier, c.description
    FROM identity.permission_catalog c
   WHERE c.scope = 'platform' AND c.grantable AND c.status = 'active'
     AND c.identifier !~ '(^|\.)(payments?|wallets?|providers?|payouts?)(\.|$)';
$function$;
REVOKE ALL ON FUNCTION identity.editable_platform_permissions() FROM PUBLIC;

CREATE FUNCTION identity.read_platform_grant_catalogue(
  p_session_id uuid, p_ip text, p_user_agent text, p_request_id text
)
RETURNS TABLE(outcome text, identifier text, description text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
BEGIN
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::text, NULL::text;
    RETURN;
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  IF tenancy.assert_authority(p_session_id, 'platform.staff.manage') IS DISTINCT FROM 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::text, NULL::text;
    RETURN;
  END IF;

  INSERT INTO audit.audit_events
    (actor_identity_id, actor_audience, actor_membership_id, action, outcome, ip, user_agent, request_id, summary)
  VALUES (v_actor_identity, 'platform', v_actor, 'platform.grant_catalogue_read', 'success',
          p_ip, left(p_user_agent, 512), p_request_id, '{}');
  RETURN QUERY SELECT 'ok', c.identifier, c.description
    FROM identity.editable_platform_permissions() c ORDER BY c.identifier;
END
$function$;
REVOKE ALL ON FUNCTION identity.read_platform_grant_catalogue(uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.read_platform_grant_catalogue(uuid, text, text, text) TO alphakolect_app;

CREATE FUNCTION identity.edit_platform_grants(
  p_session_id uuid, p_membership_id uuid, p_permissions text[], p_expected text[],
  p_ip text, p_user_agent text, p_request_id text
)
RETURNS TABLE(outcome text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
  v_target identity.platform_memberships%ROWTYPE;
  v_before text[];
  v_after text[];
  v_editable text[];
BEGIN
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  -- Same sorted membership locks as the full grant writer, so either operation invalidates a stale snapshot.
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], ARRAY[p_membership_id]);
  IF tenancy.assert_authority(p_session_id, 'platform.staff.manage') IS DISTINCT FROM 'ok' THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  SELECT * INTO v_target FROM identity.platform_memberships pm WHERE pm.id = p_membership_id;
  IF v_target.id IS NULL OR v_target.role = 'super_admin' THEN
    RETURN QUERY SELECT 'not_found';
    RETURN;
  END IF;
  IF v_target.status <> 'active' THEN
    RETURN QUERY SELECT 'invalid_transition';
    RETURN;
  END IF;

  v_editable := ARRAY(SELECT c.identifier FROM identity.editable_platform_permissions() c);
  IF p_permissions IS NULL OR p_expected IS NULL
     OR cardinality(p_permissions) > 32 OR cardinality(p_expected) > 32
     OR cardinality(p_permissions) <> (SELECT count(DISTINCT x) FROM unnest(p_permissions) x)
     OR cardinality(p_expected) <> (SELECT count(DISTINCT x) FROM unnest(p_expected) x)
     OR NOT p_permissions <@ v_editable THEN
    RETURN QUERY SELECT 'invalid_permissions';
    RETURN;
  END IF;

  v_before := ARRAY(SELECT g.permission FROM identity.platform_membership_grants g
                     WHERE g.platform_membership_id = v_target.id ORDER BY g.permission);
  IF v_before IS DISTINCT FROM ARRAY(SELECT x FROM unnest(p_expected) x ORDER BY x) THEN
    RETURN QUERY SELECT 'stale_permissions';
    RETURN;
  END IF;
  v_after := ARRAY(SELECT x FROM unnest(v_before) x WHERE x <> ALL (v_editable)
                   UNION SELECT x FROM unnest(p_permissions) x ORDER BY x);
  IF cardinality(v_after) > 32 THEN
    RETURN QUERY SELECT 'invalid_permissions';
    RETURN;
  END IF;

  DELETE FROM identity.platform_membership_grants g
   WHERE g.platform_membership_id = v_target.id AND g.permission <> ALL (v_after);
  INSERT INTO identity.platform_membership_grants (platform_membership_id, permission)
  SELECT v_target.id, x FROM unnest(p_permissions) x WHERE x <> ALL (v_before);
  INSERT INTO audit.audit_events
    (actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_actor_identity, 'platform', v_actor, 'platform.grants_edited', 'platform_membership',
          v_target.id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('before', to_jsonb(v_before), 'after', to_jsonb(v_after)));
  RETURN QUERY SELECT 'ok';
END
$function$;
REVOKE ALL ON FUNCTION identity.edit_platform_grants(uuid, uuid, text[], text[], text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.edit_platform_grants(uuid, uuid, text[], text[], text, text, text) TO alphakolect_app;
