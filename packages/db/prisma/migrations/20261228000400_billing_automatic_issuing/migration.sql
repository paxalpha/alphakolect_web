-- P10: whether invoices are issued by the scheduler as they fall due. Off until the team switches it on. Forward-only.

CREATE TABLE billing.automatic_issuing (
  id         smallint NOT NULL DEFAULT 1,
  enabled    boolean NOT NULL DEFAULT false,
  updated_at timestamptz(6),
  CONSTRAINT automatic_issuing_pkey PRIMARY KEY (id),
  CONSTRAINT automatic_issuing_single CHECK (id = 1)
);
INSERT INTO billing.automatic_issuing (id) VALUES (1);
REVOKE ALL ON billing.automatic_issuing FROM alphakolect_app;
GRANT SELECT ON billing.automatic_issuing TO alphakolect_readonly;

CREATE FUNCTION billing.set_automatic_issuing(p_session_id uuid, p_enabled boolean, p_ip text DEFAULT NULL,
  p_user_agent text DEFAULT NULL, p_request_id text DEFAULT NULL)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
  v_was boolean;
BEGIN
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  IF tenancy.assert_authority(p_session_id, 'platform.billing.manage') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  SELECT a.enabled INTO v_was FROM billing.automatic_issuing a WHERE a.id = 1 FOR NO KEY UPDATE;
  IF p_enabled IS NOT DISTINCT FROM v_was THEN
    RETURN QUERY SELECT 'ok';
    RETURN;
  END IF;
  UPDATE billing.automatic_issuing SET enabled = p_enabled, updated_at = now() WHERE id = 1;
  INSERT INTO audit.audit_events
      (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
       ip, user_agent, request_id, summary)
    VALUES (NULL, v_actor_identity, 'platform', v_actor, 'billing.automatic_issuing_set', 'billing_automatic_issuing',
            NULL, 'success', p_ip, left(p_user_agent, 512), p_request_id, jsonb_build_object('enabled', p_enabled));
  RETURN QUERY SELECT 'ok';
END
$fn$;
REVOKE ALL ON FUNCTION billing.set_automatic_issuing(uuid, boolean, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.set_automatic_issuing(uuid, boolean, text, text, text) TO alphakolect_app;

CREATE FUNCTION billing.automatic_issuing_state(p_session_id uuid)
RETURNS TABLE (enabled boolean, updated_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT a.enabled, a.updated_at
    FROM identity.session_authority(p_session_id) s
    JOIN billing.automatic_issuing a ON a.id = 1
   WHERE s.scope = 'full' AND s.audience = 'platform' AND 'platform.billing.read' = ANY (s.permissions);
$fn$;
REVOKE ALL ON FUNCTION billing.automatic_issuing_state(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.automatic_issuing_state(uuid) TO alphakolect_app;
