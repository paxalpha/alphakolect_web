-- Loans: the money (LOAN_ACCOUNTING_CONTRACT.md), first part. An approved application is only approved; a loan is opened
-- from it and waits for its money (awaiting_disbursement), is cancelled, or has the cash recorded as handed over
-- (active): principal and interest into the customer's 1300 account, the charge out of their savings, all in one
-- transaction or none. A disbursement is reversed only while nothing has been repaid, asked for by one person and
-- confirmed by another (SECOND_PERSON_RULE.md). Repayments come next and add their states. Forward-only.
--
-- [D] choices (no accountant has confirmed them): due dates count from the day the money is handed over (daily, weekly
-- or monthly steps); an application has one loan that is not cancelled or reversed; a loan is referred to by the last
-- eight characters of its id; a disbursement needs the cash in the books (1200) and, for the charge, in the customer's
-- savings (2100).

INSERT INTO identity.permission_catalog (identifier, scope, grantable, description) VALUES
  ('merchant.loans.disburse', 'merchant', true,
   'Open an approved loan, record its money as handed over, or cancel it before that.'),
  ('merchant.loans.reverse', 'merchant', true,
   'Ask for, or confirm, the reversal of a loan''s money records.');

-- The resolver of second_person, and the two new permissions: what they do changes what the books say.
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
               'merchant.savings.opening', 'merchant.periods.close', 'merchant.periods.reopen.confirm',
               'merchant.loans.disburse', 'merchant.loans.reverse'])
    ELSE false
  END;
$fn$;

-- The kinds a second person confirms: the reversal of a disbursement joins the reopening of a month.
CREATE OR REPLACE FUNCTION tenancy.confirmation_permissions(p_kind text)
 RETURNS TABLE(ask text, confirm text)
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT CASE p_kind WHEN 'ledger.period_reopen' THEN 'merchant.periods.close' ELSE 'merchant.loans.reverse' END,
         CASE p_kind WHEN 'ledger.period_reopen' THEN 'merchant.periods.reopen.confirm' ELSE 'merchant.loans.reverse' END
   WHERE p_kind IN ('ledger.period_reopen', 'loans.disbursement_reversal');
$function$;

-- The one who asked, or the owner, withdraws a waiting request. Outcomes: 'ok', 'replayed' (it was withdrawn),
-- 'forbidden' (may not ask for this kind), 'not_yours' (another member's request: with a kind several members may ask
-- for, this is not a lack of permission), 'not_found', 'decided'.
CREATE OR REPLACE FUNCTION tenancy.withdraw_confirmation(p_session_id uuid, p_request_id uuid, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_ref text DEFAULT NULL::text)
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
  IF tenancy.assert_authority(p_session_id, v_ask) <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  IF NOT tenancy.member_may(v_actor, v_ask,
                            tenancy.confirmation_branch(v_merchant, v_request.subject_type, v_request.subject_id)) THEN
    RETURN QUERY SELECT 'not_found';
    RETURN;
  END IF;
  IF v_request.requested_by_membership_id <> v_actor AND NOT tenancy.is_owner(v_actor) THEN
    RETURN QUERY SELECT 'not_yours';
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

CREATE TABLE loans.loans (
  id                        uuid NOT NULL DEFAULT util.uuid_v7(),
  merchant_id               uuid NOT NULL,
  application_id            uuid NOT NULL,
  customer_id               uuid NOT NULL,
  reference                 text NOT NULL,
  -- The application's terms, copied: what was approved is what is lent.
  principal_minor           bigint NOT NULL,
  interest_minor            bigint NOT NULL,
  total_minor               bigint NOT NULL,
  charge_minor              bigint NOT NULL,
  frequency                 text NOT NULL,
  installments              integer NOT NULL,
  status                    text NOT NULL DEFAULT 'awaiting_disbursement',
  paid_minor                bigint NOT NULL DEFAULT 0,
  interest_earned_minor     bigint NOT NULL DEFAULT 0,
  opened_by_membership_id   uuid NOT NULL,
  opened_at                 timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  disbursed_by_membership_id uuid,
  disbursed_at              timestamptz(6),
  -- The business's day the money was handed over (Lagos).
  disbursed_on              date,
  principal_entry_id        uuid,
  interest_entry_id         uuid,
  charge_entry_id           uuid,
  -- Cancelled before the money, or reversed after it.
  closed_by_membership_id   uuid,
  closed_at                 timestamptz(6),
  -- The words typed stay with the loan, not in the activity record: removing a customer's details removes them.
  cancel_reason             text,
  CONSTRAINT loans_pkey PRIMARY KEY (id),
  CONSTRAINT loans_merchant_id_id_key UNIQUE (merchant_id, id),
  CONSTRAINT loans_reference_key UNIQUE (merchant_id, reference),
  CONSTRAINT loans_merchant_fkey FOREIGN KEY (merchant_id) REFERENCES tenancy.merchants (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT loans_application_fkey FOREIGN KEY (merchant_id, application_id)
    REFERENCES loans.applications (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT loans_customer_fkey FOREIGN KEY (merchant_id, customer_id)
    REFERENCES customers.customers (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT loans_opened_by_fkey FOREIGN KEY (merchant_id, opened_by_membership_id)
    REFERENCES tenancy.merchant_memberships (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT loans_disbursed_by_fkey FOREIGN KEY (merchant_id, disbursed_by_membership_id)
    REFERENCES tenancy.merchant_memberships (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT loans_closed_by_fkey FOREIGN KEY (merchant_id, closed_by_membership_id)
    REFERENCES tenancy.merchant_memberships (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT loans_amounts_valid CHECK (
    principal_minor > 0 AND interest_minor >= 0 AND total_minor = principal_minor + interest_minor AND charge_minor >= 0),
  CONSTRAINT loans_paid_valid CHECK (paid_minor BETWEEN 0 AND total_minor),
  CONSTRAINT loans_earned_valid CHECK (interest_earned_minor BETWEEN 0 AND interest_minor),
  CONSTRAINT loans_status_valid CHECK (status IN ('awaiting_disbursement', 'active', 'cancelled', 'reversed')),
  CONSTRAINT loans_disbursed_consistent CHECK (
    (status IN ('active', 'reversed')) = (disbursed_at IS NOT NULL)
    AND (disbursed_at IS NULL) = (principal_entry_id IS NULL)),
  CONSTRAINT loans_cancel_reason_valid CHECK (cancel_reason IS NULL OR status = 'cancelled'),
  CONSTRAINT loans_closed_consistent CHECK ((status IN ('cancelled', 'reversed')) = (closed_at IS NOT NULL))
);
CREATE UNIQUE INDEX loans_one_live_per_application ON loans.loans (merchant_id, application_id)
  WHERE status NOT IN ('cancelled', 'reversed');
CREATE INDEX loans_merchant_opened_idx ON loans.loans (merchant_id, opened_at, id);
CREATE INDEX loans_customer_idx ON loans.loans (customer_id, opened_at, id);

ALTER TABLE loans.loans ENABLE ROW LEVEL SECURITY;
CREATE POLICY loans_app_own_tenant ON loans.loans TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
CREATE POLICY loans_readonly_all ON loans.loans FOR SELECT TO alphakolect_readonly USING (true);
REVOKE ALL ON loans.loans FROM alphakolect_app;
GRANT SELECT ON loans.loans TO alphakolect_readonly;

-- The schedule of a loan whose money was handed over, with its due dates.
CREATE TABLE loans.installments (
  -- Its own key, so that a command locks instalments one at a time.
  id              uuid NOT NULL DEFAULT util.uuid_v7(),
  merchant_id     uuid NOT NULL,
  loan_id         uuid NOT NULL,
  number          integer NOT NULL,
  due_on          date NOT NULL,
  principal_minor bigint NOT NULL,
  interest_minor  bigint NOT NULL,
  amount_minor    bigint NOT NULL,
  CONSTRAINT installments_pkey PRIMARY KEY (merchant_id, loan_id, number),
  CONSTRAINT installments_id_key UNIQUE (id),
  CONSTRAINT installments_merchant_id_id_key UNIQUE (merchant_id, id),
  CONSTRAINT installments_merchant_fkey FOREIGN KEY (merchant_id) REFERENCES tenancy.merchants (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT installments_loan_fkey FOREIGN KEY (merchant_id, loan_id)
    REFERENCES loans.loans (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT installments_parts_valid CHECK (
    principal_minor >= 0 AND interest_minor >= 0 AND amount_minor = principal_minor + interest_minor)
);

ALTER TABLE loans.installments ENABLE ROW LEVEL SECURITY;
CREATE POLICY installments_app_own_tenant ON loans.installments TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
CREATE POLICY installments_readonly_all ON loans.installments FOR SELECT TO alphakolect_readonly USING (true);
REVOKE ALL ON loans.installments FROM alphakolect_app;
GRANT SELECT ON loans.installments TO alphakolect_readonly;

-- Money a loan takes from savings leaves a line in the customer's savings history, as any withdrawal does: the kind
-- says which wallet, loan_id that it went to a loan, and reversed_at that a reversal gave it back.
ALTER TABLE savings.movements
  ADD COLUMN loan_id     uuid,
  ADD COLUMN reversed_at timestamptz(6),
  ADD CONSTRAINT movements_loan_fkey FOREIGN KEY (merchant_id, loan_id) REFERENCES loans.loans (merchant_id, id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT movements_only_a_loan_gives_back CHECK (reversed_at IS NULL OR loan_id IS NOT NULL);
CREATE INDEX movements_loan_idx ON savings.movements (loan_id);

-- savings.list_movements, as of 20261027000200, saying which loan and whether it was given back.
DROP FUNCTION savings.list_movements(uuid, uuid, integer, timestamp with time zone, uuid);
CREATE FUNCTION savings.list_movements(p_session_id uuid, p_customer_id uuid, p_limit integer DEFAULT NULL::integer, p_after_created_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(id uuid, customer_id uuid, kind text, amount_minor bigint, entry_id uuid, made_by_membership_id uuid, created_at timestamp with time zone, loan_id uuid, reversed_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  IF p_limit IS NOT NULL AND (p_limit < 1 OR p_limit > 100) THEN
    RAISE EXCEPTION 'page size out of range' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF (p_after_created_at IS NULL) <> (p_after_id IS NULL) THEN
    RAISE EXCEPTION 'a cursor position has both its timestamp and its id' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN QUERY
  SELECT x.id, x.customer_id, x.kind, x.amount_minor, x.entry_id, x.made_by_membership_id, x.created_at, x.loan_id, x.reversed_at
    FROM identity.session_authority(p_session_id) s
    JOIN customers.customers c ON c.merchant_id = s.merchant_id AND c.id = p_customer_id
    JOIN savings.movements x ON x.merchant_id = s.merchant_id AND x.customer_id = c.id
   WHERE s.audience = 'merchant' AND 'merchant.savings.read' = ANY (s.permissions)
     AND (s.branch_id IS NULL OR (c.branch_id = s.branch_id AND s.branch_status = 'active'))
     AND (p_after_id IS NULL OR (x.created_at, x.id) > (p_after_created_at, p_after_id))
   ORDER BY x.created_at, x.id
   LIMIT p_limit + 1;
END
$function$;
REVOKE ALL ON FUNCTION savings.list_movements(uuid, uuid, integer, timestamp with time zone, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION savings.list_movements(uuid, uuid, integer, timestamp with time zone, uuid)
  TO alphakolect_app;

INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('loans.loan_opened', 'success', 'atomic', 'A',
   '{"applicationId": {"type": "string", "max": 36}, "customerId": {"type": "string", "max": 36}, "principalMinor": {"type": "string", "max": 20}}'),
  ('loans.loan_cancelled', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "principalMinor": {"type": "string", "max": 20}}'),
  ('loans.loan_disbursed', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "principalMinor": {"type": "string", "max": 20}, "interestMinor": {"type": "string", "max": 20}, "chargeMinor": {"type": "string", "max": 20}}'),
  ('loans.disbursement_reversed', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "principalMinor": {"type": "string", "max": 20}, "secondPerson": {"type": "boolean"}}'),
  ('loans.loan_opened', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}'),
  ('loans.loan_cancelled', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}'),
  ('loans.loan_disbursed', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}');

-- A request about a loan is about the branch its customer is in now.
CREATE OR REPLACE FUNCTION tenancy.confirmation_branch(p_merchant_id uuid, p_subject_type text, p_subject_id text)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT (SELECT c.branch_id
            FROM loans.loans l
            JOIN customers.customers c ON c.merchant_id = l.merchant_id AND c.id = l.customer_id
           WHERE p_subject_type = 'loan' AND l.merchant_id = p_merchant_id AND l.id::text = p_subject_id);
$function$;

-- A member restricted to a branch reaches only its customers, and only while it is active. Read under the caller's
-- locks.
CREATE FUNCTION loans.reaches_customer(p_merchant_id uuid, p_actor_branch_id uuid, p_customer_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM customers.customers c
     WHERE c.merchant_id = p_merchant_id AND c.id = p_customer_id
       AND tenancy.reaches_branch(p_actor_branch_id, c.branch_id));
$function$;

-- Open the loan of an approved application: nothing is posted. Outcomes: 'ok', 'forbidden', 'not_claimed', 'not_found',
-- 'invalid_status' (not approved), 'customer_inactive', 'already_open'.
CREATE FUNCTION loans.open_loan(p_session_id uuid, p_idempotency_key text, p_fingerprint text, p_application_id uuid, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, loan_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_merchant uuid;
  v_actor uuid;
  v_actor_identity uuid;
  v_actor_role uuid;
  v_actor_branch uuid;
  v_claim uuid;
  v_application loans.applications%ROWTYPE;
  v_id uuid;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id, v.branch_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role, v_actor_branch
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  SELECT r.id INTO v_claim FROM util.idempotency_records r
   WHERE r.merchant_id = v_merchant AND r.identity_id = v_actor_identity
     AND r.operation = 'loans.loan_open' AND r.idem_key = p_idempotency_key;
  SELECT * INTO v_application FROM loans.applications a WHERE a.id = p_application_id AND a.merchant_id = v_merchant;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM tenancy.lock_branches(ARRAY[v_actor_branch], NULL);
  IF tenancy.assert_authority(p_session_id, 'merchant.loans.disburse') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  PERFORM 1 FROM util.idempotency_records r WHERE r.id = v_claim FOR NO KEY UPDATE;
  IF NOT EXISTS (SELECT 1 FROM util.idempotency_records r
                  WHERE r.id = v_claim AND r.fingerprint = p_fingerprint AND r.state = 'in_progress') THEN
    RETURN QUERY SELECT 'not_claimed', NULL::uuid;
    RETURN;
  END IF;
  PERFORM 1 FROM customers.customers c WHERE c.id = v_application.customer_id FOR SHARE;
  -- Two openings of one application queue here.
  PERFORM 1 FROM loans.applications a WHERE a.id = v_application.id FOR NO KEY UPDATE;
  SELECT * INTO v_application FROM loans.applications a WHERE a.id = v_application.id;
  IF v_application.id IS NULL
     OR NOT loans.reaches_customer(v_merchant, v_actor_branch, v_application.customer_id) THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid;
    RETURN;
  END IF;
  IF v_application.status <> 'approved' THEN
    RETURN QUERY SELECT 'invalid_status', NULL::uuid;
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM customers.customers c
                  WHERE c.id = v_application.customer_id AND c.status = 'active') THEN
    RETURN QUERY SELECT 'customer_inactive', NULL::uuid;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM loans.loans l
              WHERE l.merchant_id = v_merchant AND l.application_id = v_application.id
                AND l.status NOT IN ('cancelled', 'reversed')) THEN
    RETURN QUERY SELECT 'already_open', NULL::uuid;
    RETURN;
  END IF;
  v_id := util.uuid_v7();
  INSERT INTO loans.loans (id, merchant_id, application_id, customer_id, reference, principal_minor, interest_minor,
                           total_minor, charge_minor, frequency, installments, opened_by_membership_id)
  VALUES (v_id, v_merchant, v_application.id, v_application.customer_id,
          upper(right(replace(v_id::text, '-', ''), 8)), v_application.principal_minor, v_application.interest_minor,
          v_application.total_minor, v_application.charge_minor, v_application.frequency,
          v_application.installments, v_actor);
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'loans.loan_opened', 'loan', v_id::text, 'success',
          p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('applicationId', v_application.id::text, 'customerId', v_application.customer_id::text,
                             'principalMinor', v_application.principal_minor::text));
  UPDATE util.idempotency_records r
     SET state = 'completed', completed_at = now(), response = jsonb_build_object('loanId', v_id::text)
   WHERE r.id = v_claim;
  RETURN QUERY SELECT 'ok', v_id;
END
$function$;

-- Cancel a loan whose money was never handed over. Outcomes: 'ok', 'forbidden', 'not_claimed', 'invalid', 'not_found',
-- 'invalid_status'.
CREATE FUNCTION loans.cancel_loan(p_session_id uuid, p_idempotency_key text, p_fingerprint text, p_loan_id uuid, p_reason text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, loan_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_merchant uuid;
  v_actor uuid;
  v_actor_identity uuid;
  v_actor_role uuid;
  v_actor_branch uuid;
  v_claim uuid;
  v_loan loans.loans%ROWTYPE;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id, v.branch_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role, v_actor_branch
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  SELECT r.id INTO v_claim FROM util.idempotency_records r
   WHERE r.merchant_id = v_merchant AND r.identity_id = v_actor_identity
     AND r.operation = 'loans.loan_cancel' AND r.idem_key = p_idempotency_key;
  SELECT * INTO v_loan FROM loans.loans l WHERE l.id = p_loan_id AND l.merchant_id = v_merchant;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM tenancy.lock_branches(ARRAY[v_actor_branch], NULL);
  IF tenancy.assert_authority(p_session_id, 'merchant.loans.disburse') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  PERFORM 1 FROM util.idempotency_records r WHERE r.id = v_claim FOR NO KEY UPDATE;
  IF NOT EXISTS (SELECT 1 FROM util.idempotency_records r
                  WHERE r.id = v_claim AND r.fingerprint = p_fingerprint AND r.state = 'in_progress') THEN
    RETURN QUERY SELECT 'not_claimed', NULL::uuid;
    RETURN;
  END IF;
  PERFORM 1 FROM customers.customers c WHERE c.id = v_loan.customer_id FOR SHARE;
  PERFORM 1 FROM loans.loans l WHERE l.id = v_loan.id FOR NO KEY UPDATE;
  SELECT * INTO v_loan FROM loans.loans l WHERE l.id = v_loan.id;
  IF v_loan.id IS NULL OR NOT loans.reaches_customer(v_merchant, v_actor_branch, v_loan.customer_id) THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid;
    RETURN;
  END IF;
  IF char_length(coalesce(btrim(p_reason), '')) NOT BETWEEN 1 AND 300 THEN
    RETURN QUERY SELECT 'invalid', NULL::uuid;
    RETURN;
  END IF;
  IF v_loan.status <> 'awaiting_disbursement' THEN
    RETURN QUERY SELECT 'invalid_status', NULL::uuid;
    RETURN;
  END IF;
  UPDATE loans.loans l SET status = 'cancelled', closed_at = now(), closed_by_membership_id = v_actor,
         -- Nothing clears words typed after the customer was removed, so the removal's own text is kept instead.
         cancel_reason = CASE WHEN EXISTS (SELECT 1 FROM customers.customers c
                                            WHERE c.id = v_loan.customer_id AND c.status = 'anonymised')
                              THEN 'Removed with the customer''s details' ELSE btrim(p_reason) END
   WHERE l.id = v_loan.id;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'loans.loan_cancelled', 'loan', v_loan.id::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('customerId', v_loan.customer_id::text, 'principalMinor', v_loan.principal_minor::text));
  UPDATE util.idempotency_records r
     SET state = 'completed', completed_at = now(), response = jsonb_build_object('loanId', v_loan.id::text)
   WHERE r.id = v_claim;
  RETURN QUERY SELECT 'ok', v_loan.id;
END
$function$;

-- Record the money as handed over: principal and interest owed, the charge taken from savings, the due dates set, all or
-- nothing. Outcomes: 'ok', 'forbidden', 'not_claimed', 'not_found', 'invalid_status', 'customer_inactive',
-- 'insufficient_cash', 'insufficient_savings'.
CREATE FUNCTION loans.disburse(p_session_id uuid, p_idempotency_key text, p_fingerprint text, p_loan_id uuid, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, loan_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_merchant uuid;
  v_actor uuid;
  v_actor_identity uuid;
  v_actor_role uuid;
  v_actor_branch uuid;
  v_claim uuid;
  v_loan loans.loans%ROWTYPE;
  v_ledger uuid;
  v_cash uuid;
  v_loan_account uuid;
  v_savings uuid;
  v_unearned uuid;
  v_fees uuid;
  v_today date := util.wat_date();
  v_subjects jsonb;
  v_principal record;
  v_interest record;
  v_charge record;
  -- A loan may have no interest and no charge, and a record never assigned cannot be read.
  v_interest_entry uuid;
  v_charge_entry uuid;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id, v.branch_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role, v_actor_branch
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  SELECT r.id INTO v_claim FROM util.idempotency_records r
   WHERE r.merchant_id = v_merchant AND r.identity_id = v_actor_identity
     AND r.operation = 'loans.disbursement' AND r.idem_key = p_idempotency_key;
  SELECT * INTO v_loan FROM loans.loans l WHERE l.id = p_loan_id AND l.merchant_id = v_merchant;
  SELECT g.id INTO v_ledger FROM ledger.ledgers g WHERE g.merchant_id = v_merchant;
  SELECT a.id INTO v_cash FROM ledger.accounts a
   WHERE a.ledger_id = v_ledger AND a.subject_type IS NULL AND a.code = '1200';
  SELECT a.id INTO v_unearned FROM ledger.accounts a
   WHERE a.ledger_id = v_ledger AND a.subject_type IS NULL AND a.code = '2300';
  SELECT a.id INTO v_fees FROM ledger.accounts a
   WHERE a.ledger_id = v_ledger AND a.subject_type IS NULL AND a.code = '4300';
  SELECT a.id INTO v_loan_account FROM ledger.accounts a
   WHERE a.ledger_id = v_ledger AND a.subject_type = 'customer' AND a.subject_id = v_loan.customer_id
     AND a.code = '1300';
  SELECT a.id INTO v_savings FROM ledger.accounts a
   WHERE a.ledger_id = v_ledger AND a.subject_type = 'customer' AND a.subject_id = v_loan.customer_id
     AND a.code = '2100';
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM tenancy.lock_branches(ARRAY[v_actor_branch], NULL);
  IF tenancy.assert_authority(p_session_id, 'merchant.loans.disburse') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  PERFORM 1 FROM util.idempotency_records r WHERE r.id = v_claim FOR NO KEY UPDATE;
  IF NOT EXISTS (SELECT 1 FROM util.idempotency_records r
                  WHERE r.id = v_claim AND r.fingerprint = p_fingerprint AND r.state = 'in_progress') THEN
    RETURN QUERY SELECT 'not_claimed', NULL::uuid;
    RETURN;
  END IF;
  -- Every balance the postings touch, in one sorted acquisition: what is checked below stays true until commit.
  PERFORM ledger.lock_projections(NULL, ARRAY[v_cash, v_loan_account, v_savings, v_unearned, v_fees]);
  PERFORM 1 FROM customers.customers c WHERE c.id = v_loan.customer_id FOR SHARE;
  PERFORM 1 FROM loans.loans l WHERE l.id = v_loan.id FOR NO KEY UPDATE;
  SELECT * INTO v_loan FROM loans.loans l WHERE l.id = v_loan.id;
  IF v_loan.id IS NULL OR NOT loans.reaches_customer(v_merchant, v_actor_branch, v_loan.customer_id) THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid;
    RETURN;
  END IF;
  IF v_loan.status <> 'awaiting_disbursement' THEN
    RETURN QUERY SELECT 'invalid_status', NULL::uuid;
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM customers.customers c WHERE c.id = v_loan.customer_id AND c.status = 'active') THEN
    RETURN QUERY SELECT 'customer_inactive', NULL::uuid;
    RETURN;
  END IF;
  IF (SELECT p.balance_minor FROM ledger.balance_projection p WHERE p.account_id = v_cash) < v_loan.principal_minor THEN
    RETURN QUERY SELECT 'insufficient_cash', NULL::uuid;
    RETURN;
  END IF;
  IF (SELECT p.balance_minor FROM ledger.balance_projection p WHERE p.account_id = v_savings) < v_loan.charge_minor THEN
    RETURN QUERY SELECT 'insufficient_savings', NULL::uuid;
    RETURN;
  END IF;
  v_subjects := jsonb_build_object('customer', v_loan.customer_id::text);
  SELECT * INTO v_principal FROM ledger.post_template_locked(
    v_ledger, 'loan.disbursed_cash', v_loan.principal_minor, v_subjects,
    'loan:' || v_loan.id::text || ':disbursement:principal', v_today,
    'Loan ' || v_loan.reference || ' paid out', 'loan', v_loan.id::text, v_actor_identity, v_actor);
  IF v_principal.outcome IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'loans: disbursement of % was not posted (%)', v_loan.id, v_principal.outcome;
  END IF;
  IF v_loan.interest_minor > 0 THEN
    SELECT * INTO v_interest FROM ledger.post_template_locked(
      v_ledger, 'loan.interest_charged', v_loan.interest_minor, v_subjects,
      'loan:' || v_loan.id::text || ':disbursement:interest', v_today,
      'Loan ' || v_loan.reference || ' interest', 'loan', v_loan.id::text, v_actor_identity, v_actor);
    IF v_interest.outcome IS DISTINCT FROM 'ok' THEN
      RAISE EXCEPTION 'loans: interest of % was not posted (%)', v_loan.id, v_interest.outcome;
    END IF;
    v_interest_entry := v_interest.entry_id;
  END IF;
  IF v_loan.charge_minor > 0 THEN
    SELECT * INTO v_charge FROM ledger.post_template_locked(
      v_ledger, 'charge.loan_disbursement', v_loan.charge_minor, v_subjects,
      'loan:' || v_loan.id::text || ':disbursement:charge', v_today,
      'Loan ' || v_loan.reference || ' charge', 'loan', v_loan.id::text, v_actor_identity, v_actor);
    IF v_charge.outcome IS DISTINCT FROM 'ok' THEN
      RAISE EXCEPTION 'loans: charge of % was not posted (%)', v_loan.id, v_charge.outcome;
    END IF;
    v_charge_entry := v_charge.entry_id;
    INSERT INTO savings.movements
      (merchant_id, customer_id, kind, amount_minor, entry_id, made_by_membership_id, idem_key, loan_id)
    VALUES (v_merchant, v_loan.customer_id, 'savings_withdrawal', v_loan.charge_minor, v_charge.entry_id, v_actor,
            'loan:' || v_loan.id::text || ':charge', v_loan.id);
  END IF;
  INSERT INTO loans.installments (merchant_id, loan_id, number, due_on, principal_minor, interest_minor, amount_minor)
  SELECT v_merchant, v_loan.id, i.number,
         CASE v_loan.frequency
           WHEN 'daily' THEN v_today + i.number
           WHEN 'weekly' THEN v_today + 7 * i.number
           ELSE (v_today + make_interval(months => i.number))::date
         END,
         i.principal_minor, i.interest_minor, i.amount_minor
    FROM loans.application_installments i
   WHERE i.merchant_id = v_merchant AND i.application_id = v_loan.application_id;
  UPDATE loans.loans l
     SET status = 'active', disbursed_by_membership_id = v_actor, disbursed_at = now(), disbursed_on = v_today,
         principal_entry_id = v_principal.entry_id,
         interest_entry_id = v_interest_entry,
         charge_entry_id = v_charge_entry
   WHERE l.id = v_loan.id;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'loans.loan_disbursed', 'loan', v_loan.id::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('customerId', v_loan.customer_id::text, 'principalMinor', v_loan.principal_minor::text,
                             'interestMinor', v_loan.interest_minor::text,
                             'chargeMinor', v_loan.charge_minor::text));
  UPDATE util.idempotency_records r
     SET state = 'completed', completed_at = now(), response = jsonb_build_object('loanId', v_loan.id::text)
   WHERE r.id = v_claim;
  RETURN QUERY SELECT 'ok', v_loan.id;
END
$function$;

-- Ask for a disbursement to be reversed. Outcomes: 'ok', 'forbidden', 'not_claimed', 'invalid', 'not_found',
-- 'invalid_status', 'has_repayments', 'already_waiting'.
CREATE FUNCTION loans.request_disbursement_reversal(p_session_id uuid, p_idempotency_key text, p_fingerprint text, p_loan_id uuid, p_reason text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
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
  v_actor_branch uuid;
  v_claim uuid;
  v_loan loans.loans%ROWTYPE;
  v_outcome text;
  v_id uuid;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id, v.branch_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role, v_actor_branch
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  SELECT r.id INTO v_claim FROM util.idempotency_records r
   WHERE r.merchant_id = v_merchant AND r.identity_id = v_actor_identity
     AND r.operation = 'loans.disbursement_reversal_request' AND r.idem_key = p_idempotency_key;
  SELECT * INTO v_loan FROM loans.loans l WHERE l.id = p_loan_id AND l.merchant_id = v_merchant;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM tenancy.lock_branches(ARRAY[v_actor_branch], NULL);
  IF tenancy.assert_authority(p_session_id, 'merchant.loans.reverse') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  PERFORM 1 FROM util.idempotency_records r WHERE r.id = v_claim FOR NO KEY UPDATE;
  IF NOT EXISTS (SELECT 1 FROM util.idempotency_records r
                  WHERE r.id = v_claim AND r.fingerprint = p_fingerprint AND r.state = 'in_progress') THEN
    RETURN QUERY SELECT 'not_claimed', NULL::uuid;
    RETURN;
  END IF;
  PERFORM tenancy.hold_waiting_confirmation(v_merchant, 'loan', v_loan.id::text);
  -- Reach is decided after the lock: a move to another branch waits, or has happened.
  PERFORM 1 FROM customers.customers c WHERE c.id = v_loan.customer_id FOR SHARE;
  SELECT * INTO v_loan FROM loans.loans l WHERE l.id = v_loan.id;
  IF v_loan.id IS NULL OR NOT loans.reaches_customer(v_merchant, v_actor_branch, v_loan.customer_id) THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid;
    RETURN;
  END IF;
  IF char_length(coalesce(btrim(p_reason), '')) NOT BETWEEN 1 AND 500 THEN
    RETURN QUERY SELECT 'invalid', NULL::uuid;
    RETURN;
  END IF;
  IF v_loan.status <> 'active' THEN
    RETURN QUERY SELECT 'invalid_status', NULL::uuid;
    RETURN;
  END IF;
  IF v_loan.paid_minor <> 0 THEN
    RETURN QUERY SELECT 'has_repayments', NULL::uuid;
    RETURN;
  END IF;
  SELECT o.outcome, o.id INTO v_outcome, v_id
    FROM tenancy.open_confirmation(v_merchant, v_actor, v_actor_identity, 'loans.disbursement_reversal', 'loan',
                                   v_loan.id::text, p_reason,
                                   jsonb_build_object('principalMinor', v_loan.principal_minor::text,
                                                      'paidMinor', v_loan.paid_minor::text),
                                   p_ip, p_user_agent, p_request_id, v_loan.customer_id) o;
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

-- Confirm it: every condition again under the locks, then the mirrors of the disbursement's entries. Outcomes: 'ok',
-- 'forbidden', 'not_claimed', tenancy.take_confirmation's, 'not_found', and 'changed' when the loan is no longer as it
-- was asked about (it has a repayment, or is not active). 'customer_inactive' leaves the request waiting: nothing is
-- recorded for a deactivated customer (owner Q8, Q9), a reversal included.
CREATE FUNCTION loans.confirm_disbursement_reversal(p_session_id uuid, p_confirmation_id uuid, p_idempotency_key text, p_fingerprint text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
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
  v_actor_branch uuid;
  v_claim uuid;
  v_loan loans.loans%ROWTYPE;
  v_branch uuid;
  v_asker uuid;
  v_asker_role uuid;
  v_asker_branch uuid;
  v_taken record;
  v_judged record;
  v_line record;
  v_ledger uuid;
  v_accounts uuid[];
  v_entry uuid;
  v_post record;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id, v.branch_id
    INTO v_merchant, v_actor, v_actor_identity, v_actor_role, v_actor_branch
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  SELECT r.id INTO v_claim FROM util.idempotency_records r
   WHERE r.merchant_id = v_merchant AND r.identity_id = v_actor_identity
     AND r.operation = 'loans.disbursement_reversal_confirm' AND r.idem_key = p_idempotency_key;
  SELECT l.* INTO v_loan
    FROM tenancy.confirmation_requests q
    JOIN loans.loans l ON l.merchant_id = q.merchant_id AND l.id::text = q.subject_id
   WHERE q.id = p_confirmation_id AND q.merchant_id = v_merchant AND q.kind = 'loans.disbursement_reversal';
  SELECT q.requested_by_membership_id INTO v_asker FROM tenancy.confirmation_requests q
   WHERE q.id = p_confirmation_id AND q.merchant_id = v_merchant;
  SELECT g.id INTO v_ledger FROM ledger.ledgers g WHERE g.merchant_id = v_merchant;
  SELECT array_agg(DISTINCT j.account_id) INTO v_accounts
    FROM ledger.journal_lines j
   WHERE j.entry_id IN (v_loan.principal_entry_id, v_loan.interest_entry_id, v_loan.charge_entry_id);
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  -- The asker is held too: what they may do, and where, is judged below and must not change before this commits.
  PERFORM tenancy.lock_memberships(ARRAY[v_asker], ARRAY[v_actor]);
  SELECT mm.role_id, mm.branch_id INTO v_asker_role, v_asker_branch FROM tenancy.merchant_memberships mm
   WHERE mm.id = v_asker AND mm.merchant_id = v_merchant;
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role] || v_asker_role, NULL);
  PERFORM tenancy.lock_branches(ARRAY[v_actor_branch] || v_asker_branch, NULL);
  IF tenancy.assert_authority(p_session_id, 'merchant.loans.reverse') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  PERFORM 1 FROM util.idempotency_records r WHERE r.id = v_claim FOR NO KEY UPDATE;
  IF NOT EXISTS (SELECT 1 FROM util.idempotency_records r
                  WHERE r.id = v_claim AND r.fingerprint = p_fingerprint AND r.state = 'in_progress') THEN
    RETURN QUERY SELECT 'not_claimed';
    RETURN;
  END IF;
  -- Another branch's loan is not this member's to know about.
  IF v_loan.id IS NOT NULL AND NOT loans.reaches_customer(v_merchant, v_actor_branch, v_loan.customer_id) THEN
    RETURN QUERY SELECT 'not_found';
    RETURN;
  END IF;
  SELECT * INTO v_taken
    FROM tenancy.take_confirmation(v_merchant, p_confirmation_id, 'loans.disbursement_reversal');
  IF v_taken.outcome <> 'ok' THEN
    RETURN QUERY SELECT v_taken.outcome::text;
    RETURN;
  END IF;
  PERFORM ledger.lock_projections(NULL, v_accounts);
  PERFORM 1 FROM customers.customers c WHERE c.id = v_loan.customer_id FOR SHARE;
  FOR v_line IN SELECT m.id FROM savings.movements m
                 WHERE m.merchant_id = v_merchant AND m.loan_id = v_loan.id ORDER BY m.id LOOP
    PERFORM 1 FROM savings.movements m WHERE m.id = v_line.id FOR NO KEY UPDATE;
  END LOOP;
  PERFORM 1 FROM loans.loans l WHERE l.id = v_loan.id FOR NO KEY UPDATE;
  SELECT * INTO v_loan FROM loans.loans l WHERE l.id = v_loan.id;
  -- Again, now that the customer is held: the branch may have changed while this waited.
  SELECT c.branch_id INTO v_branch FROM customers.customers c WHERE c.id = v_loan.customer_id;
  IF v_loan.id IS NULL OR NOT loans.reaches_customer(v_merchant, v_actor_branch, v_loan.customer_id) THEN
    RETURN QUERY SELECT 'not_found';
    RETURN;
  END IF;
  SELECT * INTO v_judged FROM tenancy.judge_confirmation(v_merchant, v_actor, p_confirmation_id, v_branch);
  IF v_judged.outcome <> 'ok' THEN
    RETURN QUERY SELECT v_judged.outcome::text;
    RETURN;
  END IF;
  IF v_loan.status <> 'active' OR v_loan.paid_minor::text IS DISTINCT FROM (v_taken.facts ->> 'paidMinor') THEN
    PERFORM tenancy.set_aside_confirmation(p_confirmation_id);
    RETURN QUERY SELECT 'changed';
    RETURN;
  END IF;
  -- Read under the projections' locks, which a change of status takes.
  IF NOT EXISTS (SELECT 1 FROM customers.customers c WHERE c.id = v_loan.customer_id AND c.status = 'active') THEN
    RETURN QUERY SELECT 'customer_inactive';
    RETURN;
  END IF;
  FOREACH v_entry IN ARRAY ARRAY[v_loan.principal_entry_id, v_loan.interest_entry_id, v_loan.charge_entry_id] LOOP
    CONTINUE WHEN v_entry IS NULL;
    SELECT * INTO v_post
      FROM ledger.post_reversal_locked(v_ledger, v_entry, 'reversal:' || v_entry::text, util.wat_date(),
                                       'Loan ' || v_loan.reference || ' payout reversed', v_actor_identity, v_actor);
    IF v_post.outcome IS DISTINCT FROM 'ok' THEN
      RAISE EXCEPTION 'loans: entry % of loan % was not reversed (%)', v_entry, v_loan.id, v_post.outcome;
    END IF;
  END LOOP;
  UPDATE savings.movements m SET reversed_at = now()
   WHERE m.merchant_id = v_merchant AND m.entry_id = v_loan.charge_entry_id;
  UPDATE loans.loans l SET status = 'reversed', closed_at = now(), closed_by_membership_id = v_actor
   WHERE l.id = v_loan.id;
  PERFORM tenancy.complete_confirmation(p_confirmation_id, v_actor, v_actor_identity, p_ip, p_user_agent,
                                        p_request_id);
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'loans.disbursement_reversed', 'loan', v_loan.id::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('customerId', v_loan.customer_id::text, 'principalMinor', v_loan.principal_minor::text,
                             'secondPerson', v_judged.second_person));
  UPDATE util.idempotency_records r
     SET state = 'completed', completed_at = now(), response = jsonb_build_object('confirmationId', p_confirmation_id::text)
   WHERE r.id = v_claim;
  RETURN QUERY SELECT 'ok';
END
$function$;

-- A page of the business's loans, oldest first, or one of them; a restricted staff member sees their branch's only.
CREATE FUNCTION loans.list_loans(p_session_id uuid, p_loan_id uuid DEFAULT NULL::uuid, p_application_id uuid DEFAULT NULL::uuid, p_customer_id uuid DEFAULT NULL::uuid, p_status text DEFAULT NULL::text, p_limit integer DEFAULT NULL::integer, p_after_opened_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(id uuid, application_id uuid, customer_id uuid, reference text, principal_minor bigint, interest_minor bigint, total_minor bigint, charge_minor bigint, frequency text, installments integer, status text, paid_minor bigint, opened_at timestamp with time zone, disbursed_at timestamp with time zone, disbursed_on date, closed_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  IF p_limit IS NOT NULL AND (p_limit < 1 OR p_limit > 100) THEN
    RAISE EXCEPTION 'page size out of range' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF (p_after_opened_at IS NULL) <> (p_after_id IS NULL) THEN
    RAISE EXCEPTION 'a cursor position has both its timestamp and its id' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN QUERY
  SELECT l.id, l.application_id, l.customer_id, l.reference, l.principal_minor, l.interest_minor, l.total_minor,
         l.charge_minor, l.frequency, l.installments, l.status, l.paid_minor, l.opened_at, l.disbursed_at,
         l.disbursed_on, l.closed_at
    FROM identity.session_authority(p_session_id) s
    JOIN loans.loans l ON l.merchant_id = s.merchant_id
    JOIN customers.customers c ON c.merchant_id = s.merchant_id AND c.id = l.customer_id
   WHERE s.audience = 'merchant' AND 'merchant.loans.read' = ANY (s.permissions)
     AND (s.branch_id IS NULL OR (c.branch_id = s.branch_id AND s.branch_status = 'active'))
     AND (p_loan_id IS NULL OR l.id = p_loan_id)
     AND (p_application_id IS NULL OR l.application_id = p_application_id)
     AND (p_customer_id IS NULL OR l.customer_id = p_customer_id)
     AND (p_status IS NULL OR l.status = p_status)
     AND (p_after_id IS NULL OR (l.opened_at, l.id) > (p_after_opened_at, p_after_id))
   ORDER BY l.opened_at, l.id
   LIMIT coalesce(p_limit, 100) + 1;
END
$function$;

-- A disbursed loan's schedule with its due dates, under the same reach as the list.
CREATE FUNCTION loans.loan_schedule(p_session_id uuid, p_loan_id uuid)
 RETURNS TABLE(number integer, due_on date, principal_minor bigint, interest_minor bigint, amount_minor bigint)
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT i.number, i.due_on, i.principal_minor, i.interest_minor, i.amount_minor
    FROM identity.session_authority(p_session_id) s
    JOIN loans.loans l ON l.merchant_id = s.merchant_id AND l.id = p_loan_id
    JOIN customers.customers c ON c.merchant_id = s.merchant_id AND c.id = l.customer_id
    JOIN loans.installments i ON i.merchant_id = s.merchant_id AND i.loan_id = l.id
   WHERE s.audience = 'merchant' AND 'merchant.loans.read' = ANY (s.permissions)
     AND (s.branch_id IS NULL OR (c.branch_id = s.branch_id AND s.branch_status = 'active'))
   ORDER BY i.number;
$function$;

-- The loan reversals waiting, for those who may reverse, for their branch. would_be_alone: nobody else may for the
-- loan's branch, so the owner who asked may confirm (decided again when it is confirmed).
CREATE FUNCTION loans.list_reversal_requests(p_session_id uuid)
 RETURNS TABLE(id uuid, kind text, loan_id uuid, reference text, customer_id uuid, reason text,
               requested_by_membership_id uuid, requested_at timestamp with time zone,
               expires_at timestamp with time zone, mine boolean, may_confirm boolean, would_be_alone boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT r.id, r.kind, l.id, l.reference, l.customer_id, r.reason, r.requested_by_membership_id, r.requested_at,
         r.expires_at, r.requested_by_membership_id = s.membership_id,
         CASE WHEN r.requested_by_membership_id <> s.membership_id THEN true ELSE alone.yes END,
         alone.yes
    FROM identity.session_authority(p_session_id) s
    JOIN tenancy.confirmation_requests r ON r.merchant_id = s.merchant_id AND r.status = 'waiting'
                                        AND r.expires_at > now() AND r.kind = 'loans.disbursement_reversal'
    JOIN loans.loans l ON l.merchant_id = s.merchant_id AND l.id::text = r.subject_id
    JOIN customers.customers c ON c.merchant_id = s.merchant_id AND c.id = l.customer_id
   CROSS JOIN LATERAL (SELECT r.requested_by_membership_id = s.membership_id AND tenancy.is_owner(s.membership_id)
                              AND NOT tenancy.two_people_exist(s.merchant_id, 'merchant.loans.reverse',
                                                               'merchant.loans.reverse', c.branch_id) AS yes) alone
   WHERE s.audience = 'merchant' AND 'merchant.loans.reverse' = ANY (s.permissions)
     AND (s.branch_id IS NULL OR (c.branch_id = s.branch_id AND s.branch_status = 'active'))
   ORDER BY r.requested_at DESC, r.id;
$function$;

-- The branch of a loan's customer, and of the loan a reversal request is about, for the API's branch check.
CREATE FUNCTION loans.loan_branch(p_session_id uuid, p_loan_id uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT c.branch_id
    FROM identity.session_authority(p_session_id) s
    JOIN loans.loans l ON l.merchant_id = s.merchant_id AND l.id = p_loan_id
    JOIN customers.customers c ON c.merchant_id = s.merchant_id AND c.id = l.customer_id
   WHERE s.audience = 'merchant';
$function$;

CREATE FUNCTION loans.reversal_branch(p_session_id uuid, p_confirmation_id uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT c.branch_id
    FROM identity.session_authority(p_session_id) s
    JOIN tenancy.confirmation_requests r ON r.merchant_id = s.merchant_id AND r.id = p_confirmation_id
                                        AND r.kind = 'loans.disbursement_reversal'
    JOIN loans.loans l ON l.merchant_id = s.merchant_id AND l.id::text = r.subject_id
    JOIN customers.customers c ON c.merchant_id = s.merchant_id AND c.id = l.customer_id
   WHERE s.audience = 'merchant';
$function$;

REVOKE ALL ON FUNCTION loans.loan_branch(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION loans.reversal_branch(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION loans.loan_branch(uuid, uuid) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION loans.reversal_branch(uuid, uuid) TO alphakolect_app;
REVOKE ALL ON FUNCTION loans.reaches_customer(uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION loans.open_loan(uuid, text, text, uuid, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION loans.cancel_loan(uuid, text, text, uuid, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION loans.disburse(uuid, text, text, uuid, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION loans.request_disbursement_reversal(uuid, text, text, uuid, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION loans.confirm_disbursement_reversal(uuid, uuid, text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION loans.list_loans(uuid, uuid, uuid, uuid, text, integer, timestamp with time zone, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION loans.loan_schedule(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION loans.list_reversal_requests(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION loans.open_loan(uuid, text, text, uuid, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION loans.cancel_loan(uuid, text, text, uuid, text, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION loans.disburse(uuid, text, text, uuid, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION loans.request_disbursement_reversal(uuid, text, text, uuid, text, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION loans.confirm_disbursement_reversal(uuid, uuid, text, text, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION loans.list_loans(uuid, uuid, uuid, uuid, text, integer, timestamp with time zone, uuid) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION loans.loan_schedule(uuid, uuid) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION loans.list_reversal_requests(uuid) TO alphakolect_app;

-- customers.anonymise_customer, as of 20261226001200, with why a loan was cancelled removed too.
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
  -- And why a loan of theirs was cancelled.
  FOR v_request IN SELECT l.id FROM loans.loans l
                    WHERE l.merchant_id = v_merchant AND l.customer_id = v_customer.id AND l.cancel_reason IS NOT NULL
                    ORDER BY l.id LOOP
    PERFORM 1 FROM loans.loans l WHERE l.id = v_request.id FOR NO KEY UPDATE;
  END LOOP;
  UPDATE loans.loans l SET cancel_reason = 'Removed with the customer''s details'
   WHERE l.merchant_id = v_merchant AND l.customer_id = v_customer.id AND l.cancel_reason IS NOT NULL;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'customer.anonymised', 'customer', v_customer.id::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id, '{}');
  RETURN QUERY SELECT * FROM customers.customer_result('ok', v_customer.id);
END
$function$;
