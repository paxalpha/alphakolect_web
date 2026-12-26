-- A second person for the sensitive commands (SECOND_PERSON_RULE.md), shared by all of them. One member asks, with a
-- reason; the request records what was asked about and posts nothing; someone else confirms, and the command that
-- confirms checks every condition again under its own locks before it acts. Reopening a month is the first command
-- that uses it; the loan and investment reversals add their kinds here. Forward-only.
--
-- [D] choices (no accountant has confirmed them): a request expires 72 hours after it is made; the one who asked must
-- still be allowed to ask, for the same branch, when it is confirmed; "nobody else" counts every active member who holds the permission,
-- whether or not they have set up their second factor yet.

INSERT INTO identity.permission_catalog (identifier, scope, grantable, description) VALUES
  ('merchant.periods.reopen.confirm', 'merchant', true,
   'Confirm the reopening of a closed month that the owner has asked for.');

INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('confirmation.requested', 'success', 'atomic', 'A',
   '{"kind": {"type": "string", "max": 40}, "subject": {"type": "string", "max": 40}}'),
  ('confirmation.confirmed', 'success', 'atomic', 'A',
   '{"kind": {"type": "string", "max": 40}, "subject": {"type": "string", "max": 40}, "askedByMembershipId": {"type": "string", "max": 36}, "secondPerson": {"type": "boolean"}}'),
  ('confirmation.withdrawn', 'success', 'atomic', 'A',
   '{"kind": {"type": "string", "max": 40}, "subject": {"type": "string", "max": 40}}'),
  ('ledger.period_reopened', 'success', 'atomic', 'A',
   '{"month": {"type": "string", "max": 7}, "secondPerson": {"type": "boolean"}}'),
  ('confirmation.requested', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}'),
  ('confirmation.confirmed', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}'),
  ('confirmation.withdrawn', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}');

-- Confirming changes what the books say, so it forces a second factor like the money permissions.
CREATE OR REPLACE FUNCTION "identity"."second_factor_required"(p_audience text, p_membership_id uuid) RETURNS boolean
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
               'merchant.withdrawals.create', 'merchant.wallet.classify',
               'merchant.savings.opening', 'merchant.periods.close', 'merchant.periods.reopen.confirm'])
    ELSE false
  END;
$fn$;

CREATE TABLE tenancy.confirmation_requests (
  id                         uuid NOT NULL DEFAULT util.uuid_v7(),
  merchant_id                uuid NOT NULL,
  kind                       text NOT NULL,
  subject_type               text NOT NULL,
  subject_id                 text NOT NULL,
  -- The asker's words. Where they are about a customer, they go when the customer's details are removed.
  reason                     text NOT NULL,
  about_customer_id          uuid,
  -- What the confirming command compares with what it finds: amounts and the state asked about.
  facts                      jsonb NOT NULL,
  requested_by_membership_id uuid NOT NULL,
  requested_at               timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at                 timestamptz(6) NOT NULL,
  status                     text NOT NULL DEFAULT 'waiting',
  decided_by_membership_id   uuid,
  decided_at                 timestamptz(6),
  second_person              boolean,
  CONSTRAINT confirmation_requests_pkey PRIMARY KEY (id),
  CONSTRAINT confirmation_requests_merchant_id_id_key UNIQUE (merchant_id, id),
  CONSTRAINT confirmation_requests_merchant_fkey FOREIGN KEY (merchant_id) REFERENCES tenancy.merchants (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT confirmation_requests_about_customer_fkey FOREIGN KEY (merchant_id, about_customer_id)
    REFERENCES customers.customers (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT confirmation_requests_requested_by_fkey FOREIGN KEY (merchant_id, requested_by_membership_id)
    REFERENCES tenancy.merchant_memberships (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT confirmation_requests_decided_by_fkey FOREIGN KEY (merchant_id, decided_by_membership_id)
    REFERENCES tenancy.merchant_memberships (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT confirmation_requests_reason_length CHECK (char_length(btrim(reason)) BETWEEN 1 AND 500),
  CONSTRAINT confirmation_requests_status_known
    CHECK (status IN ('waiting', 'confirmed', 'withdrawn', 'expired', 'stale')),
  CONSTRAINT confirmation_requests_decided CHECK ((status = 'waiting') = (decided_at IS NULL)),
  CONSTRAINT confirmation_requests_confirmed
    CHECK ((status = 'confirmed') = (second_person IS NOT NULL AND decided_by_membership_id IS NOT NULL))
);
-- One request at most waits for each thing.
CREATE UNIQUE INDEX confirmation_requests_one_waiting
  ON tenancy.confirmation_requests (merchant_id, subject_type, subject_id) WHERE status = 'waiting';

ALTER TABLE tenancy.confirmation_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY confirmation_requests_app_own_tenant ON tenancy.confirmation_requests TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
CREATE POLICY confirmation_requests_readonly_all ON tenancy.confirmation_requests
  FOR SELECT TO alphakolect_readonly USING (true);
REVOKE ALL ON tenancy.confirmation_requests FROM alphakolect_app, alphakolect_readonly;
-- The reasons are free text about people: reporting does not read them.
GRANT SELECT (id, merchant_id, kind, subject_type, subject_id, about_customer_id, facts, requested_by_membership_id, requested_at,
              expires_at, status, decided_by_membership_id, decided_at, second_person)
  ON tenancy.confirmation_requests TO alphakolect_readonly;

-- The command of P7 as of 20261224050300, with the requests about the customer cleared: their reasons are words about
-- the customer.
CREATE OR REPLACE FUNCTION customers.anonymise_customer(p_session_id uuid, p_customer_id uuid, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, id uuid, branch_id uuid, full_name text, phone text, email text, address text, nickname text, status text, agent_membership_id uuid, app_access boolean, created_at timestamp with time zone, updated_at timestamp with time zone, deactivated_at timestamp with time zone, anonymised_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_merchant uuid;
  v_actor uuid;
  v_actor_identity uuid;
  v_actor_role uuid;
  v_customer customers.customers%ROWTYPE;
  v_accounts uuid[];
  v_request record;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT * FROM customers.customer_result('forbidden', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_customer FROM customers.customers c WHERE c.id = p_customer_id AND c.merchant_id = v_merchant;
  SELECT array_agg(a.id ORDER BY a.id) INTO v_accounts
    FROM ledger.accounts a
   WHERE a.merchant_id = v_merchant AND a.subject_type = 'customer' AND a.subject_id = v_customer.id;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  -- Requests about the customer, held in the lock order: they are confirmed, or cleared, not both.
  FOR v_request IN SELECT r.id FROM tenancy.confirmation_requests r
                    WHERE r.merchant_id = v_merchant AND r.about_customer_id = v_customer.id ORDER BY r.id LOOP
    PERFORM 1 FROM tenancy.confirmation_requests r WHERE r.id = v_request.id FOR NO KEY UPDATE;
  END LOOP;
  PERFORM ledger.lock_projections(v_accounts, NULL);
  PERFORM 1 FROM customers.customers c WHERE c.id = v_customer.id FOR NO KEY UPDATE;
  IF tenancy.assert_authority(p_session_id, 'merchant.customers.anonymise') <> 'ok' THEN
    RETURN QUERY SELECT * FROM customers.customer_result('forbidden', NULL);
    RETURN;
  END IF;
  SELECT * INTO v_customer FROM customers.customers c WHERE c.id = v_customer.id;
  IF v_customer.id IS NULL THEN
    RETURN QUERY SELECT * FROM customers.customer_result('not_found', NULL);
    RETURN;
  END IF;
  IF v_customer.status = 'anonymised' THEN
    RETURN QUERY SELECT * FROM customers.customer_result('invalid_status', NULL);
    RETURN;
  END IF;
  -- Nothing left with the business: no savings to pay out, no loan still owed (Q9).
  IF EXISTS (SELECT 1 FROM ledger.balance_projection p WHERE p.account_id = ANY (v_accounts) AND p.balance_minor <> 0)
  THEN
    RETURN QUERY SELECT * FROM customers.customer_result('balance_not_zero', NULL);
    RETURN;
  END IF;
  -- Irreversible: the details and the sign-in go; the record, its ids and every money row stay (BR-11.1). Its
  -- sessions fail validation from now on (P7-8).
  UPDATE customers.customers c
     SET full_name = 'Removed customer', phone = NULL, email = NULL, address = NULL, nickname = NULL,
         identity_id = NULL, status = 'anonymised', deactivated_at = NULL, anonymised_at = now(), updated_at = now()
   WHERE c.id = v_customer.id;
  UPDATE customers.assignments a SET ended_at = now(), ended_by_membership_id = v_actor
   WHERE a.customer_id = v_customer.id AND a.ended_at IS NULL;
  UPDATE customers.app_invitations a SET revoked_at = now()
   WHERE a.customer_id = v_customer.id AND a.accepted_at IS NULL AND a.revoked_at IS NULL;
  -- The owner's words about the customer go too; the amounts, who and when stay with the entries.
  UPDATE savings.opening_balances o SET reason = NULL, reversal_reason = NULL
   WHERE o.customer_id = v_customer.id;
  -- And the reasons of requests about them. A waiting one could never be confirmed for a removed customer.
  UPDATE tenancy.confirmation_requests r
     SET reason = 'Removed with the customer''s details',
         status = CASE WHEN r.status = 'waiting' THEN 'stale' ELSE r.status END,
         decided_at = coalesce(r.decided_at, now())
   WHERE r.merchant_id = v_merchant AND r.about_customer_id = v_customer.id;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'customer.anonymised', 'customer', v_customer.id::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id, '{}');
  RETURN QUERY SELECT * FROM customers.customer_result('ok', v_customer.id);
END
$function$;

-- Who may ask and who may confirm, for each kind: the one place that says so.
CREATE FUNCTION tenancy.confirmation_permissions(p_kind text)
 RETURNS TABLE(ask text, confirm text)
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT CASE p_kind WHEN 'ledger.period_reopen' THEN 'merchant.periods.close' END,
         CASE p_kind WHEN 'ledger.period_reopen' THEN 'merchant.periods.reopen.confirm' END
   WHERE p_kind IN ('ledger.period_reopen');
$function$;

CREATE FUNCTION tenancy.is_owner(p_membership_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT EXISTS (SELECT 1 FROM tenancy.merchant_memberships mm WHERE mm.id = p_membership_id AND mm.kind = 'owner');
$function$;

-- The permissions of a member who can act now: none for one deactivated, or whose sign-in is.
CREATE FUNCTION tenancy.member_permissions(p_membership_id uuid)
 RETURNS text[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT coalesce(
    (SELECT identity.permissions_of('merchant', 'full', mm.kind, mm.id, mm.merchant_id, mm.role_id)
       FROM tenancy.merchant_memberships mm
       JOIN identity.identities i ON i.id = mm.identity_id AND i.status = 'active'
      WHERE mm.id = p_membership_id
        AND identity.active_membership(mm.identity_id, 'merchant', mm.id) IS NOT NULL),
    '{}'::text[]);
$function$;

-- The one reach rule. A member restricted to no branch reaches everything; one restricted to a branch reaches that
-- branch alone, and only while it is active. p_branch_id is NULL for something that belongs to no branch.
CREATE FUNCTION tenancy.reaches_branch(p_member_branch_id uuid, p_branch_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT p_branch_id IS NULL
      OR p_member_branch_id IS NULL
      OR (p_member_branch_id = p_branch_id
          AND EXISTS (SELECT 1 FROM tenancy.branches b WHERE b.id = p_member_branch_id AND b.status = 'active'));
$function$;

-- May this member do this, to something of this branch? The rule for the one who asks, the one who confirms and
-- anybody counted as a possible second person.
CREATE FUNCTION tenancy.member_may(p_membership_id uuid, p_permission text, p_branch_id uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT coalesce(
    (SELECT p_permission = ANY (tenancy.member_permissions(mm.id))
            AND tenancy.reaches_branch(mm.branch_id, p_branch_id)
       FROM tenancy.merchant_memberships mm
      WHERE mm.id = p_membership_id),
    false);
$function$;

-- Can two different people be found, one to ask and one to confirm, for something of p_branch_id? p_excluded names
-- those the kind's rule keeps from confirming.
CREATE FUNCTION tenancy.two_people_exist(p_merchant_id uuid, p_ask text, p_confirm text, p_branch_id uuid DEFAULT NULL::uuid, p_excluded uuid[] DEFAULT '{}'::uuid[])
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  WITH able AS (
    SELECT mm.id,
           tenancy.member_may(mm.id, p_ask, p_branch_id) AS may_ask,
           tenancy.member_may(mm.id, p_confirm, p_branch_id) AS may_confirm
      FROM tenancy.merchant_memberships mm
     WHERE mm.merchant_id = p_merchant_id
  )
  SELECT EXISTS (SELECT 1 FROM able a JOIN able c ON c.id <> a.id
                  WHERE a.may_ask AND c.may_confirm AND c.id <> ALL (p_excluded));
$function$;

-- The branch of what a request is about, as it is now: NULL for a month, and for anything of the whole business. A later
-- migration that adds a kind about something of a branch replaces this.
CREATE FUNCTION tenancy.confirmation_branch(p_merchant_id uuid, p_subject_type text, p_subject_id text)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT NULL::uuid;
$function$;

-- Those a kind's rule keeps from confirming a request, besides the one who asked. No kind has any yet.
CREATE FUNCTION tenancy.confirmation_excluded(p_merchant_id uuid, p_kind text, p_subject_id text)
 RETURNS uuid[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT '{}'::uuid[];
$function$;

-- Holds the request already waiting about a subject. Every command that opens a request calls this first, before it
-- locks anything that comes after requests in the lock order (a customer, as removing details takes them);
-- open_confirmation takes no lock of its own.
CREATE FUNCTION tenancy.hold_waiting_confirmation(p_merchant_id uuid, p_subject_type text, p_subject_id text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_old uuid;
BEGIN
  SELECT r.id INTO v_old FROM tenancy.confirmation_requests r
   WHERE r.merchant_id = p_merchant_id AND r.subject_type = p_subject_type AND r.subject_id = p_subject_id
     AND r.status = 'waiting';
  IF v_old IS NOT NULL THEN
    PERFORM 1 FROM tenancy.confirmation_requests r WHERE r.id = v_old FOR NO KEY UPDATE;
  END IF;
END
$function$;

-- Record a request. The caller has checked its own conditions and holds the asker's authority, and the customer it is
-- about, if any (p_about_customer_id). A request that has expired makes way; this is the caller's last waiting step (the
-- insert is contested). Outcomes: 'ok', 'already_waiting'.
CREATE FUNCTION tenancy.open_confirmation(p_merchant_id uuid, p_actor_membership_id uuid, p_actor_identity_id uuid, p_kind text, p_subject_type text, p_subject_id text, p_reason text, p_facts jsonb, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text, p_about_customer_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(outcome text, id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_old uuid;
  v_id uuid;
BEGIN
  SELECT r.id INTO v_old FROM tenancy.confirmation_requests r
   WHERE r.merchant_id = p_merchant_id AND r.subject_type = p_subject_type AND r.subject_id = p_subject_id
     AND r.status = 'waiting';
  IF v_old IS NOT NULL THEN
    UPDATE tenancy.confirmation_requests r SET status = 'expired', decided_at = now()
     WHERE r.id = v_old AND r.status = 'waiting' AND r.expires_at <= now();
    SELECT r.id INTO v_id FROM tenancy.confirmation_requests r WHERE r.id = v_old AND r.status = 'waiting';
    IF v_id IS NOT NULL THEN
      RETURN QUERY SELECT 'already_waiting', v_id;
      RETURN;
    END IF;
  END IF;
  BEGIN
    INSERT INTO tenancy.confirmation_requests
      (merchant_id, kind, subject_type, subject_id, reason, about_customer_id, facts, requested_by_membership_id,
       expires_at)
    VALUES (p_merchant_id, p_kind, p_subject_type, p_subject_id, btrim(p_reason), p_about_customer_id, p_facts,
            p_actor_membership_id, now() + interval '72 hours')
    RETURNING confirmation_requests.id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    RETURN QUERY SELECT 'already_waiting', NULL::uuid;
    RETURN;
  END;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (p_merchant_id, p_actor_identity_id, 'merchant', p_actor_membership_id, 'confirmation.requested',
          'confirmation_request', v_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('kind', p_kind, 'subject', p_subject_id));
  RETURN QUERY SELECT 'ok', v_id;
END
$function$;

-- A command confirming a request takes two steps. It holds the request first, in the lock order; then, with every lock
-- it takes on the thing asked about, it judges who asked and who confirms. Outcomes: 'ok', 'not_found', 'decided',
-- 'expired'.
CREATE FUNCTION tenancy.take_confirmation(p_merchant_id uuid, p_request_id uuid, p_kind text)
 RETURNS TABLE(outcome text, subject_id text, facts jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_request tenancy.confirmation_requests%ROWTYPE;
BEGIN
  PERFORM 1 FROM tenancy.confirmation_requests r
    WHERE r.id = p_request_id AND r.merchant_id = p_merchant_id FOR NO KEY UPDATE;
  SELECT * INTO v_request FROM tenancy.confirmation_requests r
   WHERE r.id = p_request_id AND r.merchant_id = p_merchant_id AND r.kind = p_kind;
  IF v_request.id IS NULL THEN
    RETURN QUERY SELECT 'not_found', NULL::text, NULL::jsonb;
    RETURN;
  END IF;
  IF v_request.status <> 'waiting' THEN
    RETURN QUERY SELECT CASE WHEN v_request.status = 'expired' THEN 'expired' ELSE 'decided' END,
                        v_request.subject_id, NULL::jsonb;
    RETURN;
  END IF;
  IF v_request.expires_at <= now() THEN
    UPDATE tenancy.confirmation_requests r SET status = 'expired', decided_at = now() WHERE r.id = p_request_id;
    RETURN QUERY SELECT 'expired', v_request.subject_id, NULL::jsonb;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'ok', v_request.subject_id, v_request.facts;
END
$function$;

-- Judge a held request. The caller holds the confirmer's authority, the asker's membership and role, and the thing
-- asked about, whose branch it passes. Outcomes: 'ok', 'changed' (the one who asked may no longer ask: the request is
-- set aside), 'not_found' (the branch is not the confirmer's), 'second_person_needed' (the asker, while someone else
-- may confirm; or an asker who is not the owner). The owner who asked may confirm only when no two different people can
-- be found: second_person is then false.
CREATE FUNCTION tenancy.judge_confirmation(p_merchant_id uuid, p_actor_membership_id uuid, p_request_id uuid, p_branch_id uuid DEFAULT NULL::uuid, p_excluded uuid[] DEFAULT '{}'::uuid[])
 RETURNS TABLE(outcome text, second_person boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_asker uuid;
  v_ask text;
  v_confirm text;
  v_second boolean;
BEGIN
  SELECT r.requested_by_membership_id, k.ask, k.confirm INTO v_asker, v_ask, v_confirm
    FROM tenancy.confirmation_requests r
   CROSS JOIN LATERAL tenancy.confirmation_permissions(r.kind) k
   WHERE r.id = p_request_id AND r.merchant_id = p_merchant_id AND r.status = 'waiting';
  IF v_asker IS NULL THEN
    RETURN QUERY SELECT 'not_found', NULL::boolean;
    RETURN;
  END IF;
  IF NOT tenancy.member_may(v_asker, v_ask, p_branch_id) THEN
    UPDATE tenancy.confirmation_requests r SET status = 'stale', decided_at = now() WHERE r.id = p_request_id;
    RETURN QUERY SELECT 'changed', NULL::boolean;
    RETURN;
  END IF;
  v_second := v_asker <> p_actor_membership_id;
  IF v_second AND NOT tenancy.member_may(p_actor_membership_id, v_confirm, p_branch_id) THEN
    RETURN QUERY SELECT 'not_found', NULL::boolean;
    RETURN;
  END IF;
  IF v_second AND p_actor_membership_id = ANY (p_excluded)
     OR NOT v_second AND (NOT tenancy.is_owner(p_actor_membership_id)
                          OR tenancy.two_people_exist(p_merchant_id, v_ask, v_confirm, p_branch_id, p_excluded)) THEN
    RETURN QUERY SELECT 'second_person_needed', NULL::boolean;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'ok', v_second;
END
$function$;

-- What was asked about is no longer as it was: the request is closed, and must be asked again.
CREATE FUNCTION tenancy.set_aside_confirmation(p_request_id uuid)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  UPDATE tenancy.confirmation_requests r SET status = 'stale', decided_at = now()
   WHERE r.id = p_request_id AND r.status = 'waiting';
$function$;

-- The command the request was for has acted: recorded with both people, or with none but the owner.
CREATE FUNCTION tenancy.complete_confirmation(p_request_id uuid, p_actor_membership_id uuid, p_actor_identity_id uuid, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_ref text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_request tenancy.confirmation_requests%ROWTYPE;
BEGIN
  UPDATE tenancy.confirmation_requests r
     SET status = 'confirmed', decided_by_membership_id = p_actor_membership_id, decided_at = now(),
         second_person = (r.requested_by_membership_id <> p_actor_membership_id)
   WHERE r.id = p_request_id AND r.status = 'waiting'
  RETURNING r.* INTO v_request;
  IF v_request.id IS NULL THEN
    RAISE EXCEPTION 'confirmation: request % is not waiting', p_request_id;
  END IF;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_request.merchant_id, p_actor_identity_id, 'merchant', p_actor_membership_id, 'confirmation.confirmed',
          'confirmation_request', p_request_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_ref,
          jsonb_build_object('kind', v_request.kind, 'subject', v_request.subject_id,
                             'askedByMembershipId', v_request.requested_by_membership_id::text,
                             'secondPerson', v_request.second_person));
END
$function$;

-- The one who asked, or the owner, withdraws a waiting request. Outcomes: 'ok', 'replayed' (it was withdrawn),
-- 'forbidden', 'not_found', 'decided'.
CREATE FUNCTION tenancy.withdraw_confirmation(p_session_id uuid, p_request_id uuid, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_ref text DEFAULT NULL::text)
 RETURNS TABLE(outcome text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_merchant uuid;
  v_actor uuid;
  v_actor_identity uuid;
  v_actor_role uuid;
  v_request tenancy.confirmation_requests%ROWTYPE;
  v_ask text;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM 1 FROM tenancy.confirmation_requests r
    WHERE r.id = p_request_id AND r.merchant_id = v_merchant FOR NO KEY UPDATE;
  SELECT * INTO v_request FROM tenancy.confirmation_requests r
   WHERE r.id = p_request_id AND r.merchant_id = v_merchant;
  IF v_request.id IS NULL THEN
    RETURN QUERY SELECT 'not_found';
    RETURN;
  END IF;
  SELECT k.ask INTO v_ask FROM tenancy.confirmation_permissions(v_request.kind) k;
  IF tenancy.assert_authority(p_session_id, v_ask) <> 'ok'
     OR (v_request.requested_by_membership_id <> v_actor AND NOT tenancy.is_owner(v_actor)) THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  IF NOT tenancy.member_may(v_actor, v_ask,
                            tenancy.confirmation_branch(v_merchant, v_request.subject_type, v_request.subject_id)) THEN
    RETURN QUERY SELECT 'not_found';
    RETURN;
  END IF;
  IF v_request.status = 'withdrawn' THEN
    RETURN QUERY SELECT 'replayed';
    RETURN;
  END IF;
  IF v_request.status <> 'waiting' THEN
    RETURN QUERY SELECT 'decided';
    RETURN;
  END IF;
  UPDATE tenancy.confirmation_requests r SET status = 'withdrawn', decided_at = now(), decided_by_membership_id = v_actor
   WHERE r.id = p_request_id;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'confirmation.withdrawn', 'confirmation_request',
          p_request_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_ref,
          jsonb_build_object('kind', v_request.kind, 'subject', v_request.subject_id));
  RETURN QUERY SELECT 'ok';
END
$function$;

-- The requests waiting that the member may ask for or confirm, about something in their reach. may_confirm and
-- would_be_alone are worked out with the branch and the exclusions judge_confirmation uses, so what is offered is what
-- the command allows (which decides it again).
CREATE FUNCTION tenancy.list_confirmations(p_session_id uuid)
 RETURNS TABLE(id uuid, kind text, subject_id text, reason text, requested_by_membership_id uuid,
               requested_at timestamp with time zone, expires_at timestamp with time zone, mine boolean,
               may_confirm boolean, would_be_alone boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT r.id, r.kind, r.subject_id, r.reason, r.requested_by_membership_id, r.requested_at, r.expires_at,
         r.requested_by_membership_id = s.membership_id,
         CASE WHEN r.requested_by_membership_id <> s.membership_id
              THEN k.confirm = ANY (s.permissions) AND s.membership_id <> ALL (about.excluded)
              ELSE alone.yes END,
         alone.yes
    FROM identity.session_authority(p_session_id) s
    JOIN tenancy.confirmation_requests r ON r.merchant_id = s.merchant_id AND r.status = 'waiting'
                                        AND r.expires_at > now()
   CROSS JOIN LATERAL tenancy.confirmation_permissions(r.kind) k
   CROSS JOIN LATERAL (SELECT tenancy.confirmation_branch(r.merchant_id, r.subject_type, r.subject_id) AS branch_id,
                              tenancy.confirmation_excluded(r.merchant_id, r.kind, r.subject_id) AS excluded) about
   CROSS JOIN LATERAL (SELECT r.requested_by_membership_id = s.membership_id AND tenancy.is_owner(s.membership_id)
                              AND NOT tenancy.two_people_exist(s.merchant_id, k.ask, k.confirm, about.branch_id,
                                                               about.excluded) AS yes) alone
   WHERE s.audience = 'merchant' AND (k.ask = ANY (s.permissions) OR k.confirm = ANY (s.permissions))
     AND tenancy.reaches_branch(s.branch_id, about.branch_id)
   ORDER BY r.requested_at DESC, r.id;
$function$;

-- Ask to reopen the latest closed month. Outcomes: 'ok', 'forbidden', 'not_claimed', 'invalid', 'not_latest',
-- 'already_waiting'.
CREATE FUNCTION ledger.request_period_reopen(p_session_id uuid, p_idempotency_key text, p_fingerprint text, p_month date, p_reason text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, confirmation_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_merchant uuid;
  v_actor uuid;
  v_actor_identity uuid;
  v_actor_role uuid;
  v_claim uuid;
  v_closed date;
  v_outcome text;
  v_id uuid;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  SELECT r.id INTO v_claim FROM util.idempotency_records r
   WHERE r.merchant_id = v_merchant AND r.identity_id = v_actor_identity
     AND r.operation = 'ledger.period_reopen_request' AND r.idem_key = p_idempotency_key;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  IF tenancy.assert_authority(p_session_id, 'merchant.periods.close') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  PERFORM 1 FROM util.idempotency_records r WHERE r.id = v_claim FOR NO KEY UPDATE;
  IF NOT EXISTS (SELECT 1 FROM util.idempotency_records r
                  WHERE r.id = v_claim AND r.fingerprint = p_fingerprint AND r.state = 'in_progress') THEN
    RETURN QUERY SELECT 'not_claimed', NULL::uuid;
    RETURN;
  END IF;
  IF p_month IS NULL OR extract(day FROM p_month) <> 1 OR char_length(coalesce(btrim(p_reason), '')) NOT BETWEEN 1 AND 500 THEN
    RETURN QUERY SELECT 'invalid', NULL::uuid;
    RETURN;
  END IF;
  SELECT l.closed_through INTO v_closed FROM ledger.ledgers l WHERE l.merchant_id = v_merchant;
  IF v_closed IS DISTINCT FROM (p_month + interval '1 month')::date - 1 THEN
    RETURN QUERY SELECT 'not_latest', NULL::uuid;
    RETURN;
  END IF;
  PERFORM tenancy.hold_waiting_confirmation(v_merchant, 'ledger_month', to_char(p_month, 'YYYY-MM'));
  SELECT o.outcome, o.id INTO v_outcome, v_id
    FROM tenancy.open_confirmation(v_merchant, v_actor, v_actor_identity, 'ledger.period_reopen', 'ledger_month',
                                   to_char(p_month, 'YYYY-MM'), p_reason,
                                   jsonb_build_object('closedThrough', v_closed::text), p_ip, p_user_agent,
                                   p_request_id) o;
  IF v_outcome <> 'ok' THEN
    RETURN QUERY SELECT v_outcome, v_id;
    RETURN;
  END IF;
  UPDATE util.idempotency_records r
     SET state = 'completed', completed_at = now(), response = jsonb_build_object('confirmationId', v_id::text)
   WHERE r.id = v_claim;
  RETURN QUERY SELECT 'ok', v_id;
END
$function$;

-- Confirm a reopening: the month is open again, and must meet the close's conditions to be closed again. Outcomes: 'ok',
-- 'forbidden', 'not_claimed', and tenancy.take_confirmation's; 'changed' too when the month is no longer the latest
-- closed one.
CREATE FUNCTION ledger.confirm_period_reopen(p_session_id uuid, p_confirmation_id uuid, p_idempotency_key text, p_fingerprint text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_merchant uuid;
  v_actor uuid;
  v_actor_identity uuid;
  v_actor_role uuid;
  v_claim uuid;
  v_asker uuid;
  v_asker_role uuid;
  v_taken record;
  v_judged record;
  v_ledger uuid;
  v_closed date;
  v_month date;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  SELECT r.id INTO v_claim FROM util.idempotency_records r
   WHERE r.merchant_id = v_merchant AND r.identity_id = v_actor_identity
     AND r.operation = 'ledger.period_reopen_confirm' AND r.idem_key = p_idempotency_key;
  SELECT q.requested_by_membership_id INTO v_asker FROM tenancy.confirmation_requests q
   WHERE q.id = p_confirmation_id AND q.merchant_id = v_merchant;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  -- The asker is held too: what they may do is judged below and must not change before this commits.
  PERFORM tenancy.lock_memberships(ARRAY[v_asker], ARRAY[v_actor]);
  SELECT mm.role_id INTO v_asker_role FROM tenancy.merchant_memberships mm
   WHERE mm.id = v_asker AND mm.merchant_id = v_merchant;
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role] || v_asker_role, NULL);
  IF tenancy.assert_authority(p_session_id, 'merchant.periods.reopen.confirm') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  PERFORM 1 FROM util.idempotency_records r WHERE r.id = v_claim FOR NO KEY UPDATE;
  IF NOT EXISTS (SELECT 1 FROM util.idempotency_records r
                  WHERE r.id = v_claim AND r.fingerprint = p_fingerprint AND r.state = 'in_progress') THEN
    RETURN QUERY SELECT 'not_claimed';
    RETURN;
  END IF;
  SELECT * INTO v_taken FROM tenancy.take_confirmation(v_merchant, p_confirmation_id, 'ledger.period_reopen');
  IF v_taken.outcome <> 'ok' THEN
    RETURN QUERY SELECT v_taken.outcome::text;
    RETURN;
  END IF;
  SELECT * INTO v_judged FROM tenancy.judge_confirmation(v_merchant, v_actor, p_confirmation_id);
  IF v_judged.outcome <> 'ok' THEN
    RETURN QUERY SELECT v_judged.outcome::text;
    RETURN;
  END IF;
  SELECT l.id INTO v_ledger FROM ledger.ledgers l WHERE l.merchant_id = v_merchant;
  PERFORM 1 FROM ledger.ledgers l WHERE l.id = v_ledger FOR NO KEY UPDATE;
  SELECT l.closed_through INTO v_closed FROM ledger.ledgers l WHERE l.id = v_ledger;
  IF v_closed IS DISTINCT FROM (v_taken.facts ->> 'closedThrough')::date THEN
    PERFORM tenancy.set_aside_confirmation(p_confirmation_id);
    RETURN QUERY SELECT 'changed';
    RETURN;
  END IF;
  v_month := to_date(v_taken.subject_id, 'YYYY-MM');
  UPDATE ledger.ledgers l SET closed_through = v_month - 1 WHERE l.id = v_ledger;
  PERFORM tenancy.complete_confirmation(p_confirmation_id, v_actor, v_actor_identity, p_ip, p_user_agent,
                                        p_request_id);
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'ledger.period_reopened', 'ledger', v_ledger::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('month', v_taken.subject_id, 'secondPerson', v_judged.second_person));
  UPDATE util.idempotency_records r
     SET state = 'completed', completed_at = now(), response = jsonb_build_object('confirmationId', p_confirmation_id::text)
   WHERE r.id = v_claim;
  RETURN QUERY SELECT 'ok';
END
$function$;

REVOKE ALL ON FUNCTION tenancy.confirmation_permissions(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION tenancy.is_owner(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION tenancy.member_permissions(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION tenancy.reaches_branch(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION tenancy.member_may(uuid, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION tenancy.two_people_exist(uuid, text, text, uuid, uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION tenancy.open_confirmation(uuid, uuid, uuid, text, text, text, text, jsonb, text, text, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION tenancy.take_confirmation(uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION tenancy.confirmation_branch(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION tenancy.confirmation_excluded(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION tenancy.hold_waiting_confirmation(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION tenancy.judge_confirmation(uuid, uuid, uuid, uuid, uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION tenancy.set_aside_confirmation(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION tenancy.complete_confirmation(uuid, uuid, uuid, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION tenancy.withdraw_confirmation(uuid, uuid, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION tenancy.list_confirmations(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION ledger.request_period_reopen(uuid, text, text, date, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION ledger.confirm_period_reopen(uuid, uuid, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tenancy.withdraw_confirmation(uuid, uuid, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION tenancy.list_confirmations(uuid) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION ledger.request_period_reopen(uuid, text, text, date, text, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION ledger.confirm_period_reopen(uuid, uuid, text, text, text, text, text) TO alphakolect_app;
