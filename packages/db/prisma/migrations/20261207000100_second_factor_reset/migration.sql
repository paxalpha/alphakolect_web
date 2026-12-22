-- MVP pilot: the way back in for a business user who lost both the authenticator and the recovery codes
-- (docs/operations/SECOND_FACTOR_RESET.md; docs/mvp/MERCHANT_MFA.md section 6). Operator only: no application role may
-- execute it, and no API endpoint calls it. PILOT ONLY: an operator command replaces the manual script before wider
-- rollout. Forward-only; earlier migrations untouched.

INSERT INTO "audit"."event_catalog" ("identifier", "outcome", "class", "writer_pattern", "summary_allowlist") VALUES
  ('platform.second_factor_reset', 'success', 'atomic', 'A',
   '{"reason": {"type": "string", "max": 200}, "operator": {"type": "string", "max": 120}, "secondPerson": {"type": "string", "max": 120}}');

-- Removes the factor and its recovery codes, spends every open challenge, ends every session and records who did it
-- and why, all in the caller's transaction. The next sign-in of an owner or administrator forces enrolment again.
-- Two different people must be named. Platform accounts are refused: this is for business users only.
CREATE FUNCTION "identity"."reset_second_factor"(p_email text, p_operator text, p_second_person text, p_reason text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_operator text := btrim(coalesce(p_operator, ''));
  v_second text := btrim(coalesce(p_second_person, ''));
  v_reason text := btrim(coalesce(p_reason, ''));
  v_identity uuid;
BEGIN
  IF v_operator = '' OR v_second = '' OR lower(v_operator) = lower(v_second) THEN
    RAISE EXCEPTION 'name the operator and a second, different person' USING ERRCODE = 'check_violation';
  END IF;
  IF v_reason = '' THEN
    RAISE EXCEPTION 'give the reason or incident reference' USING ERRCODE = 'check_violation';
  END IF;
  SELECT i.id INTO v_identity FROM identity.identities i WHERE i.email = lower(btrim(p_email));
  IF v_identity IS NULL THEN
    RAISE EXCEPTION 'no account with that email' USING ERRCODE = 'check_violation';
  END IF;

  UPDATE identity.mfa_challenges SET consumed_at = now() WHERE identity_id = v_identity AND consumed_at IS NULL;
  PERFORM 1 FROM identity.identities i WHERE i.id = v_identity FOR NO KEY UPDATE;
  IF EXISTS (SELECT 1 FROM identity.platform_memberships pm WHERE pm.identity_id = v_identity) THEN
    RAISE EXCEPTION 'a platform account is not reset here' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM tenancy.merchant_memberships mm WHERE mm.identity_id = v_identity) THEN
    RAISE EXCEPTION 'this account belongs to no business' USING ERRCODE = 'check_violation';
  END IF;

  DELETE FROM identity.recovery_codes WHERE identity_id = v_identity;
  DELETE FROM identity.totp_credentials WHERE identity_id = v_identity;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'this account has no second factor to reset' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE identity.sessions SET revoked_at = now(), revoke_reason = 'second_factor_reset'
   WHERE identity_id = v_identity AND revoked_at IS NULL;

  INSERT INTO audit.audit_events (actor_identity_id, actor_audience, action, target_type, target_id, outcome, summary)
  VALUES (NULL, 'platform', 'platform.second_factor_reset', 'identity', v_identity::text, 'success',
          jsonb_build_object('reason', v_reason, 'operator', v_operator, 'secondPerson', v_second));

  RETURN v_identity;
END
$fn$;

REVOKE ALL ON FUNCTION "identity"."reset_second_factor"(text, text, text, text) FROM PUBLIC;
