-- MVP: a second sign-in factor (TOTP) for the merchant audience (docs/mvp/MERCHANT_MFA.md; extends ADR-14 D8,
-- which covered the platform only). Who must use it is decided here, in one function, so the API and the database
-- cannot disagree: the business owner, and staff whose active role holds a permission that changes who has access,
-- what the books say, or approves money records. Agents and customers are unchanged. Forward-only; earlier
-- migrations untouched.

-- Whether a membership must sign in with a second factor. Read on every request: a promotion applies at once. It asks
-- the one authority rule (identity.permissions_of) what the membership may do; the owner holds every permission, so
-- the owner always must. While staff grants are suspended (containment) a staff member holds none and is not required.
CREATE FUNCTION "identity"."second_factor_required"(p_audience text, p_membership_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT CASE
    WHEN p_audience = 'platform' THEN true
    WHEN p_audience = 'merchant' THEN EXISTS (
      SELECT 1 FROM tenancy.merchant_memberships mm
       WHERE mm.id = p_membership_id
         AND identity.permissions_of('merchant', 'full', mm.kind, mm.id, mm.merchant_id, mm.role_id) && ARRAY[
               'merchant.members.manage', 'merchant.invitations.manage', 'merchant.roles.manage',
               'merchant.branches.manage', 'merchant.profile.update', 'merchant.ledger.manage',
               'merchant.ledger.post', 'merchant.customers.anonymise', 'merchant.remittances.approve',
               'merchant.withdrawals.create', 'merchant.wallet.classify'])
    ELSE false
  END;
$fn$;

CREATE FUNCTION "identity"."second_factor_confirmed"(p_identity_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT EXISTS (SELECT 1 FROM identity.totp_credentials t
                  WHERE t.identity_id = p_identity_id AND t.confirmed_at IS NOT NULL);
$fn$;

-- Inner functions: called by the definer functions below, never by the app.
REVOKE ALL ON FUNCTION "identity"."second_factor_required"(text, uuid), "identity"."second_factor_confirmed"(uuid)
  FROM PUBLIC;

-- ── an enrolment-only session may be a merchant's too (it was the platform's alone, P3) ────────
ALTER TABLE "identity"."sessions"
  DROP CONSTRAINT "sessions_enrollment_scope_is_platform",
  ADD CONSTRAINT "sessions_enrollment_scope_is_web" CHECK ("scope" = 'full' OR "audience" IN ('platform', 'merchant'));

-- ── the challenge may name a merchant membership ──────────────────────────────────────────────
ALTER TABLE "identity"."mfa_challenges"
  ADD COLUMN "merchant_membership_id" UUID,
  ALTER COLUMN "platform_membership_id" DROP NOT NULL,
  ADD CONSTRAINT "mfa_challenges_one_membership"
    CHECK (("platform_membership_id" IS NULL) <> ("merchant_membership_id" IS NULL)),
  ADD CONSTRAINT "mfa_challenges_merchant_membership_id_fkey"
    FOREIGN KEY ("merchant_membership_id") REFERENCES "tenancy"."merchant_memberships" ("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

-- The merchant sign-in's next step after the password (and the business) is settled, decided and written in one call:
--   'challenge'  the identity has a confirmed factor: a challenge is stored under p_token_hash; no session yet
--   'enrol'      the membership requires a factor and there is none: only an enrolment-only session may be started
--   'none'       a full session may be started
CREATE FUNCTION "identity"."begin_merchant_second_factor"(p_identity_id uuid, p_membership_id uuid, p_token_hash text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF identity.active_membership(p_identity_id, 'merchant', p_membership_id) IS NULL THEN
    RAISE EXCEPTION 'no active merchant membership' USING ERRCODE = 'check_violation';
  END IF;
  IF identity.second_factor_confirmed(p_identity_id) THEN
    INSERT INTO identity.mfa_challenges (identity_id, merchant_membership_id, token_hash, expires_at)
    VALUES (p_identity_id, p_membership_id, p_token_hash, now() + interval '5 minutes');
    RETURN 'challenge';
  END IF;
  IF identity.second_factor_required('merchant', p_membership_id) THEN
    RETURN 'enrol';
  END IF;
  RETURN 'none';
END
$fn$;

-- Count an attempt BEFORE the code is checked, for a challenge of either audience (the P3 function stays for the
-- platform only). Returns a row only while the challenge is unexpired, unconsumed, within 5 attempts, and the
-- identity and the membership are still active.
CREATE FUNCTION "identity"."take_second_factor_challenge"(p_token_hash text)
RETURNS TABLE (identity_id uuid, audience text, membership_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_challenge identity.mfa_challenges%ROWTYPE;
  v_audience text;
  v_membership uuid;
BEGIN
  UPDATE identity.mfa_challenges c SET attempts = c.attempts + 1
   WHERE c.token_hash = p_token_hash AND c.consumed_at IS NULL AND c.expires_at > now() AND c.attempts < 5
  RETURNING * INTO v_challenge;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  v_audience := CASE WHEN v_challenge.platform_membership_id IS NOT NULL THEN 'platform' ELSE 'merchant' END;
  v_membership := coalesce(v_challenge.platform_membership_id, v_challenge.merchant_membership_id);
  IF identity.active_membership(v_challenge.identity_id, v_audience, v_membership) IS NULL
     OR NOT EXISTS (SELECT 1 FROM identity.identities i WHERE i.id = v_challenge.identity_id AND i.status = 'active') THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT v_challenge.identity_id, v_audience, v_membership;
END
$fn$;

REVOKE ALL ON FUNCTION
  "identity"."begin_merchant_second_factor"(uuid, uuid, text),
  "identity"."take_second_factor_challenge"(text)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  "identity"."begin_merchant_second_factor"(uuid, uuid, text),
  "identity"."take_second_factor_challenge"(text)
TO alphakolect_app;

-- ── no full merchant session of a membership that requires the factor, without one ─────────────
CREATE OR REPLACE FUNCTION "identity"."create_session"(
  p_identity_id uuid, p_audience text, p_membership_id uuid, p_scope text, p_refresh_hash text,
  p_idle_seconds integer, p_absolute_seconds integer, p_ip text, p_user_agent text
) RETURNS TABLE (session_id uuid, refresh_expires_at timestamptz, absolute_expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_limits record;
  v_session uuid;
  v_absolute timestamptz;
  v_refresh timestamptz;
BEGIN
  SELECT * INTO v_limits FROM identity.session_limits(p_audience, p_scope);
  IF v_limits.idle_max IS NULL THEN
    RAISE EXCEPTION 'unsupported audience' USING ERRCODE = 'check_violation';
  END IF;
  IF p_idle_seconds < 1 OR p_idle_seconds > v_limits.idle_max
     OR p_absolute_seconds < p_idle_seconds OR p_absolute_seconds > v_limits.absolute_max THEN
    RAISE EXCEPTION 'session lifetime out of range for %', p_audience USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM identity.identities i WHERE i.id = p_identity_id AND i.status = 'active') THEN
    RAISE EXCEPTION 'identity is not active' USING ERRCODE = 'check_violation';
  END IF;
  IF identity.active_membership(p_identity_id, p_audience, p_membership_id) IS NULL THEN
    RAISE EXCEPTION 'no active membership for this audience' USING ERRCODE = 'check_violation';
  END IF;
  IF p_audience = 'platform' AND p_scope = 'full' AND NOT EXISTS (
       SELECT 1 FROM identity.totp_credentials t WHERE t.identity_id = p_identity_id AND t.confirmed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'platform sessions require a confirmed second factor' USING ERRCODE = 'check_violation';
  END IF;
  IF p_audience = 'merchant' AND p_scope = 'full'
     AND identity.second_factor_required(p_audience, p_membership_id)
     AND NOT identity.second_factor_confirmed(p_identity_id) THEN
    RAISE EXCEPTION 'this membership requires a confirmed second factor' USING ERRCODE = 'check_violation';
  END IF;

  v_absolute := now() + make_interval(secs => p_absolute_seconds);
  v_refresh := least(now() + make_interval(secs => p_idle_seconds), v_absolute);

  INSERT INTO identity.sessions
    (identity_id, audience, platform_membership_id, merchant_membership_id, customer_id, scope, absolute_expires_at,
     created_ip, user_agent)
  VALUES
    (p_identity_id, p_audience,
     CASE WHEN p_audience = 'platform' THEN p_membership_id END,
     CASE WHEN p_audience IN ('merchant', 'agent') THEN p_membership_id END,
     CASE WHEN p_audience = 'customer' THEN p_membership_id END,
     p_scope, v_absolute, p_ip, left(p_user_agent, 512))
  RETURNING id INTO v_session;

  INSERT INTO identity.refresh_tokens (session_id, token_hash, expires_at) VALUES (v_session, p_refresh_hash, v_refresh);

  RETURN QUERY SELECT v_session, v_refresh, v_absolute;
END
$fn$;

CREATE OR REPLACE FUNCTION "identity"."validate_session"(p_session_id uuid)
RETURNS TABLE (
  identity_id uuid, audience text, membership_id uuid, merchant_id uuid, scope text,
  kind text, role_id uuid, branch_id uuid
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT s.identity_id, s.audience, coalesce(s.platform_membership_id, s.merchant_membership_id, s.customer_id),
         coalesce(mm.merchant_id, c.merchant_id),
         s.scope,
         coalesce(mm.kind, pm.role, CASE WHEN c.id IS NOT NULL THEN 'customer' END), mm.role_id,
         coalesce(mm.branch_id, c.branch_id)
    FROM identity.sessions s
    JOIN identity.identities i ON i.id = s.identity_id AND i.status = 'active'
    LEFT JOIN tenancy.merchant_memberships mm ON mm.id = s.merchant_membership_id
    LEFT JOIN identity.platform_memberships pm ON pm.id = s.platform_membership_id
    LEFT JOIN customers.customers c ON c.id = s.customer_id
   WHERE s.id = p_session_id
     AND s.revoked_at IS NULL
     AND s.absolute_expires_at > now()
     AND identity.active_membership(s.identity_id, s.audience,
                                    coalesce(s.platform_membership_id, s.merchant_membership_id, s.customer_id)) IS NOT NULL
     -- A full merchant session of a membership that requires a second factor is usable only while the identity has a
     -- confirmed one: it ends a session made before the rule, and one of a person since made an administrator.
     AND (s.audience <> 'merchant' OR s.scope <> 'full'
          OR NOT identity.second_factor_required(s.audience, s.merchant_membership_id)
          OR identity.second_factor_confirmed(s.identity_id));
$fn$;

-- A wrong password at optional enrolment is recorded (the catalog stays closed: the pair is added with its writer).
INSERT INTO "audit"."event_catalog" ("identifier", "outcome", "class", "writer_pattern", "summary_allowlist") VALUES
  ('auth.mfa_enrollment_started', 'failure', 'best_effort', NULL, '{"reason": {"type": "string", "max": 64}}');
