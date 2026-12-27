-- Loans: default, its correction, and write-off (LOAN_ACCOUNTING_CONTRACT.md, SECOND_PERSON_RULE.md). Marking a loan
-- defaulted posts nothing and keeps it open to repayments. A mark made by mistake is corrected by someone else, with a
-- reason. A write-off is asked for by one person and confirmed by another: it cancels the interest not yet earned and
-- writes the unpaid principal off as a bad debt. A write-off made by mistake is reversed the same way. Forward-only.
--
-- [D] choices (no accountant has confirmed them): a part payment leaves a defaulted loan defaulted; a repayment
-- reversed on a settled loan returns it to defaulted while the mark stands; nothing is written off for a deactivated
-- customer (owner Q8, Q9), who is reactivated first.

INSERT INTO identity.permission_catalog (identifier, scope, grantable, description) VALUES
  ('merchant.loans.default', 'merchant', true,
   'Mark a loan as defaulted, and correct a default someone else marked by mistake.'),
  ('merchant.loans.write_off', 'merchant', true,
   'Ask for a loan to be written off, and confirm a write-off someone else asked for.');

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
               'merchant.loans.disburse', 'merchant.loans.reverse', 'merchant.loans.repay',
               'merchant.loans.default', 'merchant.loans.write_off'])
    ELSE false
  END;
$fn$;

CREATE OR REPLACE FUNCTION tenancy.confirmation_permissions(p_kind text)
 RETURNS TABLE(ask text, confirm text)
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT CASE p_kind WHEN 'ledger.period_reopen' THEN 'merchant.periods.close'
                     WHEN 'loans.write_off' THEN 'merchant.loans.write_off' ELSE 'merchant.loans.reverse' END,
         CASE p_kind WHEN 'ledger.period_reopen' THEN 'merchant.periods.reopen.confirm'
                     WHEN 'loans.write_off' THEN 'merchant.loans.write_off' ELSE 'merchant.loans.reverse' END
   WHERE p_kind IN ('ledger.period_reopen', 'loans.disbursement_reversal', 'loans.repayment_reversal',
                    'loans.write_off', 'loans.write_off_reversal');
$function$;

ALTER TABLE loans.loans ADD COLUMN defaulted_at timestamptz(6);
ALTER TABLE loans.loans ADD COLUMN defaulted_by_membership_id uuid;
ALTER TABLE loans.loans ADD COLUMN default_reason text;
-- Why a default mark was taken back. Typed words stay on the loan, where removing the customer clears them, and never
-- go into the audit log, which nothing clears.
ALTER TABLE loans.loans ADD COLUMN default_correction_reason text;
ALTER TABLE loans.loans ADD CONSTRAINT loans_defaulted_by_fkey FOREIGN KEY (merchant_id, defaulted_by_membership_id)
  REFERENCES tenancy.merchant_memberships (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE loans.loans DROP CONSTRAINT loans_status_valid;
ALTER TABLE loans.loans ADD CONSTRAINT loans_status_valid CHECK (status IN
  ('awaiting_disbursement', 'active', 'defaulted', 'repaid', 'written_off', 'cancelled', 'reversed'));
ALTER TABLE loans.loans DROP CONSTRAINT loans_disbursed_consistent;
ALTER TABLE loans.loans ADD CONSTRAINT loans_disbursed_consistent CHECK (
  (status IN ('active', 'defaulted', 'repaid', 'written_off', 'reversed')) = (disbursed_at IS NOT NULL)
  AND (disbursed_at IS NULL) = (principal_entry_id IS NULL));
-- The mark stays on a loan settled or written off after it, so that undoing that returns it to defaulted.
ALTER TABLE loans.loans ADD CONSTRAINT loans_default_consistent CHECK (
  (defaulted_at IS NULL) = (defaulted_by_membership_id IS NULL)
  AND (defaulted_at IS NULL) = (default_reason IS NULL)
  AND (status <> 'defaulted' OR defaulted_at IS NOT NULL)
  AND (status <> 'active' OR defaulted_at IS NULL));

CREATE TABLE loans.write_offs (
  id                         uuid NOT NULL,
  merchant_id                uuid NOT NULL,
  loan_id                    uuid NOT NULL,
  customer_id                uuid NOT NULL,
  -- 1, 2, 3… for the loan, reversed ones included.
  number                     integer NOT NULL,
  principal_minor            bigint NOT NULL,
  -- The interest not yet earned when it was written off.
  interest_minor             bigint NOT NULL,
  -- What the loan goes back to if this is reversed.
  previous_status            text NOT NULL,
  principal_entry_id         uuid,
  interest_entry_id          uuid,
  requested_by_membership_id uuid NOT NULL,
  confirmed_by_membership_id uuid NOT NULL,
  written_off_at             timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  written_off_on             date NOT NULL,
  reversed_by_membership_id  uuid,
  reversed_at                timestamptz(6),
  CONSTRAINT write_offs_pkey PRIMARY KEY (id),
  CONSTRAINT write_offs_merchant_id_id_key UNIQUE (merchant_id, id),
  CONSTRAINT write_offs_number_key UNIQUE (merchant_id, loan_id, number),
  CONSTRAINT write_offs_merchant_fkey FOREIGN KEY (merchant_id) REFERENCES tenancy.merchants (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT write_offs_loan_fkey FOREIGN KEY (merchant_id, loan_id)
    REFERENCES loans.loans (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT write_offs_customer_fkey FOREIGN KEY (merchant_id, customer_id)
    REFERENCES customers.customers (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT write_offs_requested_by_fkey FOREIGN KEY (merchant_id, requested_by_membership_id)
    REFERENCES tenancy.merchant_memberships (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT write_offs_confirmed_by_fkey FOREIGN KEY (merchant_id, confirmed_by_membership_id)
    REFERENCES tenancy.merchant_memberships (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT write_offs_reversed_by_fkey FOREIGN KEY (merchant_id, reversed_by_membership_id)
    REFERENCES tenancy.merchant_memberships (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT write_offs_previous_valid CHECK (previous_status IN ('active', 'defaulted')),
  CONSTRAINT write_offs_amounts_valid CHECK (
    principal_minor >= 0 AND interest_minor >= 0 AND principal_minor + interest_minor > 0
    AND (principal_minor > 0) = (principal_entry_id IS NOT NULL)
    AND (interest_minor > 0) = (interest_entry_id IS NOT NULL)),
  CONSTRAINT write_offs_reversed_consistent CHECK ((reversed_at IS NULL) = (reversed_by_membership_id IS NULL))
);
CREATE UNIQUE INDEX write_offs_one_standing ON loans.write_offs (merchant_id, loan_id) WHERE reversed_at IS NULL;

ALTER TABLE loans.write_offs ENABLE ROW LEVEL SECURITY;
CREATE POLICY write_offs_app_own_tenant ON loans.write_offs TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
CREATE POLICY write_offs_readonly_all ON loans.write_offs FOR SELECT TO alphakolect_readonly USING (true);
REVOKE ALL ON loans.write_offs FROM alphakolect_app;
GRANT SELECT ON loans.write_offs TO alphakolect_readonly;

INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('loans.loan_defaulted', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "reasonCode": {"type": "string", "max": 32}, "outstandingMinor": {"type": "string", "max": 20}}'),
  ('loans.default_corrected', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "reasonCode": {"type": "string", "max": 32}, "markedByMembershipId": {"type": "string", "max": 36}, "secondPerson": {"type": "boolean"}}'),
  ('loans.loan_written_off', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "principalMinor": {"type": "string", "max": 20}, "interestMinor": {"type": "string", "max": 20}, "secondPerson": {"type": "boolean"}}'),
  ('loans.write_off_reversed', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "principalMinor": {"type": "string", "max": 20}, "interestMinor": {"type": "string", "max": 20}, "secondPerson": {"type": "boolean"}}'),
  ('loans.loan_defaulted', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}'),
  ('loans.default_corrected', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}');

-- Mark an active loan defaulted, by hand. Posts nothing. Outcomes: 'ok', 'forbidden', 'not_claimed', 'invalid',
-- 'not_found', 'invalid_status'.
CREATE FUNCTION loans.mark_defaulted(p_session_id uuid, p_idempotency_key text, p_fingerprint text, p_loan_id uuid, p_reason_code text, p_reason text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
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
     AND r.operation = 'loans.default' AND r.idem_key = p_idempotency_key;
  SELECT * INTO v_loan FROM loans.loans l WHERE l.id = p_loan_id AND l.merchant_id = v_merchant;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM tenancy.lock_branches(ARRAY[v_actor_branch], NULL);
  IF tenancy.assert_authority(p_session_id, 'merchant.loans.default') <> 'ok' THEN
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
  IF coalesce(p_reason_code, '') NOT IN ('missed_repayments', 'borrower_unreachable', 'borrower_cannot_repay', 'other')
     OR char_length(coalesce(btrim(p_reason), '')) NOT BETWEEN 1 AND 500 THEN
    RETURN QUERY SELECT 'invalid', NULL::uuid;
    RETURN;
  END IF;
  IF v_loan.status <> 'active' THEN
    RETURN QUERY SELECT 'invalid_status', NULL::uuid;
    RETURN;
  END IF;
  UPDATE loans.loans l
     SET status = 'defaulted', defaulted_at = now(), defaulted_by_membership_id = v_actor,
         default_reason = btrim(p_reason)
   WHERE l.id = v_loan.id;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'loans.loan_defaulted', 'loan', v_loan.id::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('customerId', v_loan.customer_id::text, 'reasonCode', p_reason_code,
                             'outstandingMinor', (v_loan.total_minor - v_loan.paid_minor)::text));
  UPDATE util.idempotency_records r
     SET state = 'completed', completed_at = now(), response = jsonb_build_object('loanId', v_loan.id::text)
   WHERE r.id = v_claim;
  RETURN QUERY SELECT 'ok', v_loan.id;
END
$function$;

-- Correct a default marked by mistake: the loan is active again and nothing posts. Someone other than the one who
-- marked it; where nobody else may, the owner alone, recorded as such. Outcomes: 'ok', 'forbidden', 'not_claimed',
-- 'invalid', 'not_found', 'invalid_status', 'second_person_needed'.
CREATE FUNCTION loans.correct_default(p_session_id uuid, p_idempotency_key text, p_fingerprint text, p_loan_id uuid, p_reason_code text, p_reason text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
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
  v_branch uuid;
  v_second boolean;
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
     AND r.operation = 'loans.default_correction' AND r.idem_key = p_idempotency_key;
  SELECT * INTO v_loan FROM loans.loans l WHERE l.id = p_loan_id AND l.merchant_id = v_merchant;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM tenancy.lock_branches(ARRAY[v_actor_branch], NULL);
  IF tenancy.assert_authority(p_session_id, 'merchant.loans.default') <> 'ok' THEN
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
  IF coalesce(p_reason_code, '') NOT IN ('marked_in_error', 'repayment_received', 'new_terms_agreed', 'other')
     OR char_length(coalesce(btrim(p_reason), '')) NOT BETWEEN 1 AND 500 THEN
    RETURN QUERY SELECT 'invalid', NULL::uuid;
    RETURN;
  END IF;
  IF v_loan.status <> 'defaulted' THEN
    RETURN QUERY SELECT 'invalid_status', NULL::uuid;
    RETURN;
  END IF;
  SELECT c.branch_id INTO v_branch FROM customers.customers c WHERE c.id = v_loan.customer_id;
  v_second := v_loan.defaulted_by_membership_id <> v_actor;
  IF NOT v_second AND (NOT tenancy.is_owner(v_actor)
       OR tenancy.two_people_exist(v_merchant, 'merchant.loans.default', 'merchant.loans.default', v_branch)) THEN
    RETURN QUERY SELECT 'second_person_needed', NULL::uuid;
    RETURN;
  END IF;
  UPDATE loans.loans l
     SET status = 'active', defaulted_at = NULL, defaulted_by_membership_id = NULL, default_reason = NULL,
         default_correction_reason = btrim(p_reason)
   WHERE l.id = v_loan.id;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'loans.default_corrected', 'loan', v_loan.id::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('customerId', v_loan.customer_id::text, 'reasonCode', p_reason_code,
                             'markedByMembershipId', v_loan.defaulted_by_membership_id::text,
                             'secondPerson', v_second));
  UPDATE util.idempotency_records r
     SET state = 'completed', completed_at = now(), response = jsonb_build_object('loanId', v_loan.id::text)
   WHERE r.id = v_claim;
  RETURN QUERY SELECT 'ok', v_loan.id;
END
$function$;

-- Ask for a loan to be written off. Posts nothing. Outcomes: 'ok', 'forbidden', 'not_claimed', 'invalid',
-- 'not_found', 'invalid_status', 'already_waiting'.
CREATE FUNCTION loans.request_write_off(p_session_id uuid, p_idempotency_key text, p_fingerprint text, p_loan_id uuid, p_reason text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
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
     AND r.operation = 'loans.write_off_request' AND r.idem_key = p_idempotency_key;
  SELECT * INTO v_loan FROM loans.loans l WHERE l.id = p_loan_id AND l.merchant_id = v_merchant;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM tenancy.lock_branches(ARRAY[v_actor_branch], NULL);
  IF tenancy.assert_authority(p_session_id, 'merchant.loans.write_off') <> 'ok' THEN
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
  IF v_loan.status NOT IN ('active', 'defaulted') THEN
    RETURN QUERY SELECT 'invalid_status', NULL::uuid;
    RETURN;
  END IF;
  SELECT o.outcome, o.id INTO v_outcome, v_id
    FROM tenancy.open_confirmation(v_merchant, v_actor, v_actor_identity, 'loans.write_off', 'loan', v_loan.id::text,
                                   p_reason, jsonb_build_object('paidMinor', v_loan.paid_minor::text),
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

-- Confirm a write-off: the interest not yet earned is cancelled and the unpaid principal becomes a bad debt. Outcomes:
-- 'ok', 'forbidden', 'not_claimed', tenancy.take_confirmation's, 'not_found', 'customer_inactive' (the request stays
-- waiting), and 'changed' when the loan is no longer as it was asked about.
CREATE FUNCTION loans.confirm_write_off(p_session_id uuid, p_confirmation_id uuid, p_idempotency_key text, p_fingerprint text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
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
  v_ledger uuid;
  v_loan_account uuid;
  v_unearned uuid;
  v_bad_debts uuid;
  v_today date := util.wat_date();
  v_id uuid;
  v_number integer;
  v_interest bigint;
  v_principal bigint;
  v_subjects jsonb;
  v_post record;
  v_interest_entry uuid;
  v_principal_entry uuid;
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
     AND r.operation = 'loans.write_off_confirm' AND r.idem_key = p_idempotency_key;
  SELECT l.* INTO v_loan
    FROM tenancy.confirmation_requests q
    JOIN loans.loans l ON l.merchant_id = q.merchant_id AND l.id::text = q.subject_id
   WHERE q.id = p_confirmation_id AND q.merchant_id = v_merchant AND q.kind = 'loans.write_off';
  SELECT c.branch_id INTO v_branch FROM customers.customers c WHERE c.id = v_loan.customer_id;
  SELECT g.id INTO v_ledger FROM ledger.ledgers g WHERE g.merchant_id = v_merchant;
  SELECT a.id INTO v_loan_account FROM ledger.accounts a
   WHERE a.ledger_id = v_ledger AND a.subject_type = 'customer' AND a.subject_id = v_loan.customer_id
     AND a.code = '1300';
  SELECT a.id INTO v_unearned FROM ledger.accounts a
   WHERE a.ledger_id = v_ledger AND a.subject_type IS NULL AND a.code = '2300';
  SELECT a.id INTO v_bad_debts FROM ledger.accounts a
   WHERE a.ledger_id = v_ledger AND a.subject_type IS NULL AND a.code = '5400';
  SELECT q.requested_by_membership_id INTO v_asker FROM tenancy.confirmation_requests q
   WHERE q.id = p_confirmation_id AND q.merchant_id = v_merchant;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  -- The asker is held too: what they may do, and where, is judged below and must not change before this commits.
  PERFORM tenancy.lock_memberships(ARRAY[v_asker], ARRAY[v_actor]);
  SELECT mm.role_id, mm.branch_id INTO v_asker_role, v_asker_branch FROM tenancy.merchant_memberships mm
   WHERE mm.id = v_asker AND mm.merchant_id = v_merchant;
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role] || v_asker_role, NULL);
  PERFORM tenancy.lock_branches(ARRAY[v_actor_branch] || v_asker_branch, NULL);
  IF tenancy.assert_authority(p_session_id, 'merchant.loans.write_off') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  PERFORM 1 FROM util.idempotency_records r WHERE r.id = v_claim FOR NO KEY UPDATE;
  IF NOT EXISTS (SELECT 1 FROM util.idempotency_records r
                  WHERE r.id = v_claim AND r.fingerprint = p_fingerprint AND r.state = 'in_progress') THEN
    RETURN QUERY SELECT 'not_claimed';
    RETURN;
  END IF;
  IF v_loan.id IS NOT NULL AND NOT loans.reaches_customer(v_merchant, v_actor_branch, v_loan.customer_id) THEN
    RETURN QUERY SELECT 'not_found';
    RETURN;
  END IF;
  SELECT * INTO v_taken
    FROM tenancy.take_confirmation(v_merchant, p_confirmation_id, 'loans.write_off');
  IF v_taken.outcome <> 'ok' THEN
    RETURN QUERY SELECT v_taken.outcome::text;
    RETURN;
  END IF;
  PERFORM ledger.lock_projections(NULL, ARRAY[v_loan_account, v_unearned, v_bad_debts]);
  PERFORM 1 FROM customers.customers c WHERE c.id = v_loan.customer_id FOR SHARE;
  PERFORM 1 FROM loans.loans l WHERE l.id = v_loan.id FOR NO KEY UPDATE;
  SELECT * INTO v_loan FROM loans.loans l WHERE l.id = v_loan.id;
  -- Again, now that the customer is held: the branch may have changed while this waited.
  SELECT c.branch_id INTO v_branch FROM customers.customers c WHERE c.id = v_loan.customer_id;
  IF v_loan.id IS NOT NULL AND NOT loans.reaches_customer(v_merchant, v_actor_branch, v_loan.customer_id) THEN
    RETURN QUERY SELECT 'not_found';
    RETURN;
  END IF;
  SELECT * INTO v_judged FROM tenancy.judge_confirmation(v_merchant, v_actor, p_confirmation_id, v_branch);
  IF v_judged.outcome <> 'ok' THEN
    RETURN QUERY SELECT v_judged.outcome::text;
    RETURN;
  END IF;
  IF v_loan.id IS NULL OR v_loan.status NOT IN ('active', 'defaulted')
     OR v_loan.paid_minor::text IS DISTINCT FROM (v_taken.facts ->> 'paidMinor') THEN
    PERFORM tenancy.set_aside_confirmation(p_confirmation_id);
    RETURN QUERY SELECT 'changed';
    RETURN;
  END IF;
  -- Read under the projections' locks, which a change of status takes.
  IF NOT EXISTS (SELECT 1 FROM customers.customers c WHERE c.id = v_loan.customer_id AND c.status = 'active') THEN
    RETURN QUERY SELECT 'customer_inactive';
    RETURN;
  END IF;
  v_interest := v_loan.interest_minor - v_loan.interest_earned_minor;
  v_principal := v_loan.total_minor - v_loan.paid_minor - v_interest;
  v_id := util.uuid_v7();
  SELECT coalesce(max(x.number), 0) + 1 INTO v_number FROM loans.write_offs x
   WHERE x.merchant_id = v_merchant AND x.loan_id = v_loan.id;
  v_subjects := jsonb_build_object('customer', v_loan.customer_id::text);
  IF v_interest > 0 THEN
    SELECT * INTO v_post FROM ledger.post_template_locked(
      v_ledger, 'loan.written_off_interest', v_interest, v_subjects,
      'loan:' || v_loan.id::text || ':write-off:' || v_number::text || ':interest', v_today,
      'Loan ' || v_loan.reference || ' unearned interest written off', 'loan', v_loan.id::text, v_actor_identity,
      v_actor);
    IF v_post.outcome IS DISTINCT FROM 'ok' THEN
      RAISE EXCEPTION 'loans: interest of % was not written off (%)', v_loan.id, v_post.outcome;
    END IF;
    v_interest_entry := v_post.entry_id;
  END IF;
  IF v_principal > 0 THEN
    SELECT * INTO v_post FROM ledger.post_template_locked(
      v_ledger, 'loan.written_off_principal', v_principal, v_subjects,
      'loan:' || v_loan.id::text || ':write-off:' || v_number::text || ':principal', v_today,
      'Loan ' || v_loan.reference || ' written off', 'loan', v_loan.id::text, v_actor_identity, v_actor);
    IF v_post.outcome IS DISTINCT FROM 'ok' THEN
      RAISE EXCEPTION 'loans: principal of % was not written off (%)', v_loan.id, v_post.outcome;
    END IF;
    v_principal_entry := v_post.entry_id;
  END IF;
  INSERT INTO loans.write_offs
    (id, merchant_id, loan_id, customer_id, number, principal_minor, interest_minor, previous_status,
     principal_entry_id, interest_entry_id, requested_by_membership_id, confirmed_by_membership_id, written_off_on)
  VALUES (v_id, v_merchant, v_loan.id, v_loan.customer_id, v_number, v_principal, v_interest, v_loan.status,
          v_principal_entry, v_interest_entry, v_asker, v_actor, v_today);
  UPDATE loans.loans l SET status = 'written_off' WHERE l.id = v_loan.id;
  PERFORM tenancy.complete_confirmation(p_confirmation_id, v_actor, v_actor_identity, p_ip, p_user_agent,
                                        p_request_id);
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'loans.loan_written_off', 'loan', v_loan.id::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('customerId', v_loan.customer_id::text, 'principalMinor', v_principal::text,
                             'interestMinor', v_interest::text, 'secondPerson', v_judged.second_person));
  UPDATE util.idempotency_records r
     SET state = 'completed', completed_at = now(), response = jsonb_build_object('confirmationId', p_confirmation_id::text)
   WHERE r.id = v_claim;
  RETURN QUERY SELECT 'ok';
END
$function$;

-- Ask for a write-off made by mistake to be reversed. Outcomes: 'ok', 'forbidden', 'not_claimed', 'invalid',
-- 'not_found', 'invalid_status', 'already_waiting'.
CREATE FUNCTION loans.request_write_off_reversal(p_session_id uuid, p_idempotency_key text, p_fingerprint text, p_loan_id uuid, p_reason text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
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
  v_write_off uuid;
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
     AND r.operation = 'loans.write_off_reversal_request' AND r.idem_key = p_idempotency_key;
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
  SELECT x.id INTO v_write_off FROM loans.write_offs x
   WHERE x.merchant_id = v_merchant AND x.loan_id = v_loan.id AND x.reversed_at IS NULL;
  IF v_loan.status <> 'written_off' OR v_write_off IS NULL THEN
    RETURN QUERY SELECT 'invalid_status', NULL::uuid;
    RETURN;
  END IF;
  -- A request about a removed customer could never be confirmed, and its reason would be words nothing clears.
  IF EXISTS (SELECT 1 FROM customers.customers c WHERE c.id = v_loan.customer_id AND c.status = 'anonymised') THEN
    RETURN QUERY SELECT 'customer_inactive', NULL::uuid;
    RETURN;
  END IF;
  SELECT o.outcome, o.id INTO v_outcome, v_id
    FROM tenancy.open_confirmation(v_merchant, v_actor, v_actor_identity, 'loans.write_off_reversal', 'loan',
                                   v_loan.id::text, p_reason,
                                   jsonb_build_object('writeOffId', v_write_off::text),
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

-- Confirm it: the mirrors of the write-off's entries, and the loan as it was before. Outcomes: 'ok', 'forbidden',
-- 'not_claimed', tenancy.take_confirmation's, 'not_found', 'customer_inactive' (the request stays waiting), and
-- 'changed' when the write-off no longer stands.
CREATE FUNCTION loans.confirm_write_off_reversal(p_session_id uuid, p_confirmation_id uuid, p_idempotency_key text, p_fingerprint text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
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
  v_write_off loans.write_offs%ROWTYPE;
  v_branch uuid;
  v_asker uuid;
  v_asker_role uuid;
  v_asker_branch uuid;
  v_taken record;
  v_judged record;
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
     AND r.operation = 'loans.write_off_reversal_confirm' AND r.idem_key = p_idempotency_key;
  SELECT l.* INTO v_loan
    FROM tenancy.confirmation_requests q
    JOIN loans.loans l ON l.merchant_id = q.merchant_id AND l.id::text = q.subject_id
   WHERE q.id = p_confirmation_id AND q.merchant_id = v_merchant AND q.kind = 'loans.write_off_reversal';
  SELECT x.* INTO v_write_off
    FROM tenancy.confirmation_requests q
    JOIN loans.write_offs x ON x.merchant_id = q.merchant_id AND x.id::text = q.facts ->> 'writeOffId'
   WHERE q.id = p_confirmation_id AND q.merchant_id = v_merchant AND q.kind = 'loans.write_off_reversal';
  SELECT c.branch_id INTO v_branch FROM customers.customers c WHERE c.id = v_loan.customer_id;
  SELECT g.id INTO v_ledger FROM ledger.ledgers g WHERE g.merchant_id = v_merchant;
  SELECT array_agg(DISTINCT j.account_id) INTO v_accounts
    FROM ledger.journal_lines j
   WHERE j.entry_id IN (v_write_off.principal_entry_id, v_write_off.interest_entry_id);
  SELECT q.requested_by_membership_id INTO v_asker FROM tenancy.confirmation_requests q
   WHERE q.id = p_confirmation_id AND q.merchant_id = v_merchant;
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
  IF v_loan.id IS NOT NULL AND NOT loans.reaches_customer(v_merchant, v_actor_branch, v_loan.customer_id) THEN
    RETURN QUERY SELECT 'not_found';
    RETURN;
  END IF;
  SELECT * INTO v_taken
    FROM tenancy.take_confirmation(v_merchant, p_confirmation_id, 'loans.write_off_reversal');
  IF v_taken.outcome <> 'ok' THEN
    RETURN QUERY SELECT v_taken.outcome::text;
    RETURN;
  END IF;
  PERFORM ledger.lock_projections(NULL, v_accounts);
  PERFORM 1 FROM customers.customers c WHERE c.id = v_loan.customer_id FOR SHARE;
  PERFORM 1 FROM loans.loans l WHERE l.id = v_loan.id FOR NO KEY UPDATE;
  PERFORM 1 FROM loans.write_offs x WHERE x.id = v_write_off.id FOR NO KEY UPDATE;
  SELECT * INTO v_loan FROM loans.loans l WHERE l.id = v_loan.id;
  SELECT * INTO v_write_off FROM loans.write_offs x WHERE x.id = v_write_off.id;
  -- Again, now that the customer is held: the branch may have changed while this waited.
  SELECT c.branch_id INTO v_branch FROM customers.customers c WHERE c.id = v_loan.customer_id;
  IF v_loan.id IS NOT NULL AND NOT loans.reaches_customer(v_merchant, v_actor_branch, v_loan.customer_id) THEN
    RETURN QUERY SELECT 'not_found';
    RETURN;
  END IF;
  SELECT * INTO v_judged FROM tenancy.judge_confirmation(v_merchant, v_actor, p_confirmation_id, v_branch);
  IF v_judged.outcome <> 'ok' THEN
    RETURN QUERY SELECT v_judged.outcome::text;
    RETURN;
  END IF;
  IF v_loan.id IS NULL OR v_write_off.id IS NULL OR v_loan.status <> 'written_off'
     OR v_write_off.reversed_at IS NOT NULL THEN
    PERFORM tenancy.set_aside_confirmation(p_confirmation_id);
    RETURN QUERY SELECT 'changed';
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM customers.customers c WHERE c.id = v_loan.customer_id AND c.status = 'active') THEN
    RETURN QUERY SELECT 'customer_inactive';
    RETURN;
  END IF;
  FOREACH v_entry IN ARRAY ARRAY[v_write_off.principal_entry_id, v_write_off.interest_entry_id] LOOP
    CONTINUE WHEN v_entry IS NULL;
    SELECT * INTO v_post
      FROM ledger.post_reversal_locked(v_ledger, v_entry, 'reversal:' || v_entry::text, util.wat_date(),
                                       'Loan ' || v_loan.reference || ' write-off reversed', v_actor_identity, v_actor);
    IF v_post.outcome IS DISTINCT FROM 'ok' THEN
      RAISE EXCEPTION 'loans: entry % of loan % was not reversed (%)', v_entry, v_loan.id, v_post.outcome;
    END IF;
  END LOOP;
  UPDATE loans.write_offs x SET reversed_at = now(), reversed_by_membership_id = v_actor WHERE x.id = v_write_off.id;
  UPDATE loans.loans l SET status = v_write_off.previous_status WHERE l.id = v_loan.id;
  PERFORM tenancy.complete_confirmation(p_confirmation_id, v_actor, v_actor_identity, p_ip, p_user_agent,
                                        p_request_id);
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'loans.write_off_reversed', 'loan', v_loan.id::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('customerId', v_loan.customer_id::text,
                             'principalMinor', v_write_off.principal_minor::text,
                             'interestMinor', v_write_off.interest_minor::text,
                             'secondPerson', v_judged.second_person));
  UPDATE util.idempotency_records r
     SET state = 'completed', completed_at = now(), response = jsonb_build_object('confirmationId', p_confirmation_id::text)
   WHERE r.id = v_claim;
  RETURN QUERY SELECT 'ok';
END
$function$;

-- The write-offs waiting for a second person, for members who may confirm them.
CREATE FUNCTION loans.list_write_off_requests(p_session_id uuid)
 RETURNS TABLE(id uuid, loan_id uuid, reference text, customer_id uuid, reason text,
               requested_by_membership_id uuid, requested_at timestamp with time zone,
               expires_at timestamp with time zone, mine boolean, may_confirm boolean, would_be_alone boolean,
               amount_minor bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT r.id, l.id, l.reference, l.customer_id, r.reason, r.requested_by_membership_id, r.requested_at,
         r.expires_at, r.requested_by_membership_id = s.membership_id,
         CASE WHEN r.requested_by_membership_id <> s.membership_id THEN true ELSE alone.yes END,
         alone.yes, l.total_minor - l.paid_minor
    FROM identity.session_authority(p_session_id) s
    JOIN tenancy.confirmation_requests r ON r.merchant_id = s.merchant_id AND r.status = 'waiting'
                                        AND r.expires_at > now() AND r.kind = 'loans.write_off'
    JOIN loans.loans l ON l.merchant_id = s.merchant_id AND l.id::text = r.subject_id
    JOIN customers.customers c ON c.merchant_id = s.merchant_id AND c.id = l.customer_id
   CROSS JOIN LATERAL (SELECT r.requested_by_membership_id = s.membership_id AND tenancy.is_owner(s.membership_id)
                              AND NOT tenancy.two_people_exist(s.merchant_id, 'merchant.loans.write_off',
                                                               'merchant.loans.write_off', c.branch_id) AS yes) alone
   WHERE s.audience = 'merchant' AND 'merchant.loans.write_off' = ANY (s.permissions)
     AND (s.branch_id IS NULL OR (c.branch_id = s.branch_id AND s.branch_status = 'active'))
   ORDER BY r.requested_at DESC, r.id;
$function$;

-- The branch a write-off request is about, for the policy decision.
CREATE FUNCTION loans.write_off_branch(p_session_id uuid, p_confirmation_id uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT c.branch_id
    FROM identity.session_authority(p_session_id) s
    JOIN tenancy.confirmation_requests r ON r.merchant_id = s.merchant_id AND r.id = p_confirmation_id
                                        AND r.kind = 'loans.write_off'
    JOIN loans.loans l ON l.merchant_id = s.merchant_id AND l.id::text = r.subject_id
    JOIN customers.customers c ON c.merchant_id = s.merchant_id AND c.id = l.customer_id
   WHERE s.audience = 'merchant';
$function$;

-- The mark a defaulted loan carries (a settled or written-off one keeps it), under the same reach as the list of loans.
CREATE FUNCTION loans.loan_default(p_session_id uuid, p_loan_id uuid)
 RETURNS TABLE(marked_at timestamp with time zone, marked_by_membership_id uuid, reason text, mine boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT l.defaulted_at, l.defaulted_by_membership_id, l.default_reason, l.defaulted_by_membership_id = s.membership_id
    FROM identity.session_authority(p_session_id) s
    JOIN loans.loans l ON l.merchant_id = s.merchant_id AND l.id = p_loan_id AND l.defaulted_at IS NOT NULL
    JOIN customers.customers c ON c.merchant_id = s.merchant_id AND c.id = l.customer_id
   WHERE s.audience = 'merchant' AND 'merchant.loans.read' = ANY (s.permissions)
     AND (s.branch_id IS NULL OR (c.branch_id = s.branch_id AND s.branch_status = 'active'));
$function$;

-- A loan's write-offs, oldest first.
CREATE FUNCTION loans.list_write_offs(p_session_id uuid, p_loan_id uuid)
 RETURNS TABLE(id uuid, number integer, principal_minor bigint, interest_minor bigint,
               written_off_at timestamp with time zone, written_off_on date, reversed_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT x.id, x.number, x.principal_minor, x.interest_minor, x.written_off_at, x.written_off_on, x.reversed_at
    FROM identity.session_authority(p_session_id) s
    JOIN loans.loans l ON l.merchant_id = s.merchant_id AND l.id = p_loan_id
    JOIN customers.customers c ON c.merchant_id = s.merchant_id AND c.id = l.customer_id
    JOIN loans.write_offs x ON x.merchant_id = s.merchant_id AND x.loan_id = l.id
   WHERE s.audience = 'merchant' AND 'merchant.loans.read' = ANY (s.permissions)
     AND (s.branch_id IS NULL OR (c.branch_id = s.branch_id AND s.branch_status = 'active'))
   ORDER BY x.number;
$function$;

-- Repayments reach a defaulted loan too; reversing one returns a settled loan to defaulted while the mark stands.
CREATE OR REPLACE FUNCTION loans.repay(p_session_id uuid, p_idempotency_key text, p_fingerprint text, p_loan_id uuid, p_amount_minor bigint, p_source text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, repayment_id uuid)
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
  v_from uuid;
  v_loan_account uuid;
  v_unearned uuid;
  v_income uuid;
  v_today date := util.wat_date();
  v_id uuid;
  v_number integer;
  v_paid bigint;
  v_interest bigint;
  v_subjects jsonb;
  v_main record;
  v_earned record;
  -- A repayment may earn no interest yet, and a record never assigned cannot be read.
  v_earned_entry uuid;
  v_line record;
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
     AND r.operation = 'loans.repayment' AND r.idem_key = p_idempotency_key;
  SELECT * INTO v_loan FROM loans.loans l WHERE l.id = p_loan_id AND l.merchant_id = v_merchant;
  SELECT g.id INTO v_ledger FROM ledger.ledgers g WHERE g.merchant_id = v_merchant;
  SELECT a.id INTO v_from FROM ledger.accounts a
   WHERE a.ledger_id = v_ledger
     AND ((p_source = 'cash' AND a.code = '1200' AND a.subject_type IS NULL)
          OR (p_source = 'savings' AND a.code = '2100' AND a.subject_type = 'customer'
              AND a.subject_id = v_loan.customer_id)
          OR (p_source = 'target_savings' AND a.code = '2110' AND a.subject_type = 'customer'
              AND a.subject_id = v_loan.customer_id));
  SELECT a.id INTO v_loan_account FROM ledger.accounts a
   WHERE a.ledger_id = v_ledger AND a.subject_type = 'customer' AND a.subject_id = v_loan.customer_id
     AND a.code = '1300';
  SELECT a.id INTO v_unearned FROM ledger.accounts a
   WHERE a.ledger_id = v_ledger AND a.subject_type IS NULL AND a.code = '2300';
  SELECT a.id INTO v_income FROM ledger.accounts a
   WHERE a.ledger_id = v_ledger AND a.subject_type IS NULL AND a.code = '4200';
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR SHARE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  PERFORM tenancy.lock_branches(ARRAY[v_actor_branch], NULL);
  IF tenancy.assert_authority(p_session_id, 'merchant.loans.repay') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  PERFORM 1 FROM util.idempotency_records r WHERE r.id = v_claim FOR NO KEY UPDATE;
  IF NOT EXISTS (SELECT 1 FROM util.idempotency_records r
                  WHERE r.id = v_claim AND r.fingerprint = p_fingerprint AND r.state = 'in_progress') THEN
    RETURN QUERY SELECT 'not_claimed', NULL::uuid;
    RETURN;
  END IF;
  PERFORM ledger.lock_projections(NULL, ARRAY[v_from, v_loan_account, v_unearned, v_income]);
  PERFORM 1 FROM customers.customers c WHERE c.id = v_loan.customer_id FOR SHARE;
  PERFORM 1 FROM loans.loans l WHERE l.id = v_loan.id FOR NO KEY UPDATE;
  -- Held before the postings: nothing may be waited for after an insert somebody else could be waiting on.
  FOR v_line IN SELECT i.id FROM loans.installments i
                 WHERE i.merchant_id = v_merchant AND i.loan_id = v_loan.id ORDER BY i.number LOOP
    PERFORM 1 FROM loans.installments i WHERE i.id = v_line.id FOR NO KEY UPDATE;
  END LOOP;
  SELECT * INTO v_loan FROM loans.loans l WHERE l.id = v_loan.id;
  IF v_loan.id IS NULL OR NOT loans.reaches_customer(v_merchant, v_actor_branch, v_loan.customer_id) THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid;
    RETURN;
  END IF;
  IF p_amount_minor IS NULL OR p_amount_minor < 1
     OR p_source IS NULL OR p_source NOT IN ('cash', 'savings', 'target_savings') THEN
    RETURN QUERY SELECT 'invalid', NULL::uuid;
    RETURN;
  END IF;
  IF v_loan.status NOT IN ('active', 'defaulted') THEN
    RETURN QUERY SELECT 'invalid_status', NULL::uuid;
    RETURN;
  END IF;
  -- Read under the projections' locks, which a change of status takes.
  IF NOT EXISTS (SELECT 1 FROM customers.customers c WHERE c.id = v_loan.customer_id AND c.status = 'active') THEN
    RETURN QUERY SELECT 'customer_inactive', NULL::uuid;
    RETURN;
  END IF;
  IF p_amount_minor > v_loan.total_minor - v_loan.paid_minor THEN
    RETURN QUERY SELECT 'overpayment', NULL::uuid;
    RETURN;
  END IF;
  IF p_source <> 'cash'
     AND (SELECT p.balance_minor FROM ledger.balance_projection p WHERE p.account_id = v_from) < p_amount_minor THEN
    RETURN QUERY SELECT 'insufficient_savings', NULL::uuid;
    RETURN;
  END IF;
  v_id := util.uuid_v7();
  v_paid := v_loan.paid_minor + p_amount_minor;
  -- The interest recognised so far is floor(paid × interest / total); this repayment earns the step.
  v_interest := floor(v_paid::numeric * v_loan.interest_minor / v_loan.total_minor)::bigint
                - v_loan.interest_earned_minor;
  SELECT coalesce(max(x.number), 0) + 1 INTO v_number FROM loans.repayments x
   WHERE x.merchant_id = v_merchant AND x.loan_id = v_loan.id;
  v_subjects := jsonb_build_object('customer', v_loan.customer_id::text);
  SELECT * INTO v_main FROM ledger.post_template_locked(
    v_ledger,
    CASE p_source WHEN 'cash' THEN 'loan.repaid_cash' WHEN 'savings' THEN 'withdrawal.savings_to_loan'
                  ELSE 'withdrawal.target_to_loan' END,
    p_amount_minor, v_subjects, 'loan:repayment:' || v_id::text, v_today,
    'Loan ' || v_loan.reference || ' repayment ' || v_number::text, 'loan', v_loan.id::text, v_actor_identity,
    v_actor);
  IF v_main.outcome IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'loans: repayment of % was not posted (%)', v_loan.id, v_main.outcome;
  END IF;
  IF v_interest > 0 THEN
    SELECT * INTO v_earned FROM ledger.post_template_locked(
      v_ledger, 'loan.interest_earned', v_interest, v_subjects, 'loan:repayment:' || v_id::text || ':interest',
      v_today, 'Loan ' || v_loan.reference || ' interest earned', 'loan', v_loan.id::text, v_actor_identity,
      v_actor);
    IF v_earned.outcome IS DISTINCT FROM 'ok' THEN
      RAISE EXCEPTION 'loans: interest of % was not recognised (%)', v_loan.id, v_earned.outcome;
    END IF;
    v_earned_entry := v_earned.entry_id;
  END IF;
  -- Savings used for a loan leave a line in the customer's savings history.
  IF p_source <> 'cash' THEN
    INSERT INTO savings.movements
      (merchant_id, customer_id, kind, amount_minor, entry_id, made_by_membership_id, idem_key, loan_id)
    VALUES (v_merchant, v_loan.customer_id,
            CASE p_source WHEN 'savings' THEN 'savings_withdrawal' ELSE 'target_withdrawal' END,
            p_amount_minor, v_main.entry_id, v_actor, 'loan:repayment:' || v_id::text, v_loan.id);
  END IF;
  INSERT INTO loans.repayments
    (id, merchant_id, loan_id, customer_id, number, source, amount_minor, interest_minor, recorded_by_membership_id,
     recorded_on, entry_id, interest_entry_id)
  VALUES (v_id, v_merchant, v_loan.id, v_loan.customer_id, v_number, p_source, p_amount_minor, v_interest, v_actor,
          v_today, v_main.entry_id, v_earned_entry);
  UPDATE loans.loans l
     SET paid_minor = v_paid, interest_earned_minor = l.interest_earned_minor + v_interest,
         status = CASE WHEN v_paid = l.total_minor THEN 'repaid' ELSE l.status END
   WHERE l.id = v_loan.id;
  UPDATE loans.installments i
     SET paid_minor = greatest(0, least(i.amount_minor, v_paid - (
           SELECT coalesce(sum(e.amount_minor), 0)::bigint FROM loans.installments e
            WHERE e.merchant_id = v_merchant AND e.loan_id = v_loan.id AND e.number < i.number)))
   WHERE i.merchant_id = v_merchant AND i.loan_id = v_loan.id;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'loans.repayment_recorded', 'loan', v_loan.id::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('customerId', v_loan.customer_id::text, 'repaymentId', v_id::text,
                             'amountMinor', p_amount_minor::text, 'interestMinor', v_interest::text,
                             'source', p_source));
  UPDATE util.idempotency_records r
     SET state = 'completed', completed_at = now(), response = jsonb_build_object('repaymentId', v_id::text)
   WHERE r.id = v_claim;
  RETURN QUERY SELECT 'ok', v_id;
END
$function$;

CREATE OR REPLACE FUNCTION loans.request_repayment_reversal(p_session_id uuid, p_idempotency_key text, p_fingerprint text, p_loan_id uuid, p_repayment_id uuid, p_reason text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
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
  v_repayment loans.repayments%ROWTYPE;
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
     AND r.operation = 'loans.repayment_reversal_request' AND r.idem_key = p_idempotency_key;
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
  SELECT * INTO v_repayment FROM loans.repayments x
   WHERE x.id = p_repayment_id AND x.merchant_id = v_merchant AND x.loan_id = v_loan.id;
  IF v_repayment.id IS NULL THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid;
    RETURN;
  END IF;
  IF char_length(coalesce(btrim(p_reason), '')) NOT BETWEEN 1 AND 500 THEN
    RETURN QUERY SELECT 'invalid', NULL::uuid;
    RETURN;
  END IF;
  IF v_loan.status NOT IN ('active', 'defaulted', 'repaid') THEN
    RETURN QUERY SELECT 'invalid_status', NULL::uuid;
    RETURN;
  END IF;
  IF v_repayment.reversed_at IS NOT NULL OR EXISTS (
       SELECT 1 FROM loans.repayments x
        WHERE x.merchant_id = v_merchant AND x.loan_id = v_loan.id AND x.reversed_at IS NULL
          AND x.number > v_repayment.number) THEN
    RETURN QUERY SELECT 'not_newest', NULL::uuid;
    RETURN;
  END IF;
  -- A request about a removed customer could never be confirmed, and its reason would be words nothing clears.
  IF EXISTS (SELECT 1 FROM customers.customers c WHERE c.id = v_loan.customer_id AND c.status = 'anonymised') THEN
    RETURN QUERY SELECT 'customer_inactive', NULL::uuid;
    RETURN;
  END IF;
  SELECT o.outcome, o.id INTO v_outcome, v_id
    FROM tenancy.open_confirmation(v_merchant, v_actor, v_actor_identity, 'loans.repayment_reversal', 'loan',
                                   v_loan.id::text, p_reason,
                                   jsonb_build_object('repaymentId', v_repayment.id::text,
                                                      'amountMinor', v_repayment.amount_minor::text,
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

CREATE OR REPLACE FUNCTION loans.confirm_repayment_reversal(p_session_id uuid, p_confirmation_id uuid, p_idempotency_key text, p_fingerprint text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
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
  v_repayment loans.repayments%ROWTYPE;
  v_branch uuid;
  v_asker uuid;
  v_asker_role uuid;
  v_asker_branch uuid;
  v_taken record;
  v_judged record;
  v_ledger uuid;
  v_accounts uuid[];
  v_entry uuid;
  v_post record;
  v_paid bigint;
  v_line record;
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
     AND r.operation = 'loans.repayment_reversal_confirm' AND r.idem_key = p_idempotency_key;
  SELECT l.* INTO v_loan
    FROM tenancy.confirmation_requests q
    JOIN loans.loans l ON l.merchant_id = q.merchant_id AND l.id::text = q.subject_id
   WHERE q.id = p_confirmation_id AND q.merchant_id = v_merchant AND q.kind = 'loans.repayment_reversal';
  SELECT x.* INTO v_repayment
    FROM tenancy.confirmation_requests q
    JOIN loans.repayments x ON x.merchant_id = q.merchant_id AND x.id::text = q.facts ->> 'repaymentId'
   WHERE q.id = p_confirmation_id AND q.merchant_id = v_merchant;
  SELECT q.requested_by_membership_id INTO v_asker FROM tenancy.confirmation_requests q
   WHERE q.id = p_confirmation_id AND q.merchant_id = v_merchant;
  SELECT g.id INTO v_ledger FROM ledger.ledgers g WHERE g.merchant_id = v_merchant;
  SELECT array_agg(DISTINCT j.account_id) INTO v_accounts
    FROM ledger.journal_lines j
   WHERE j.entry_id IN (v_repayment.entry_id, v_repayment.interest_entry_id);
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
  IF v_loan.id IS NOT NULL AND NOT loans.reaches_customer(v_merchant, v_actor_branch, v_loan.customer_id) THEN
    RETURN QUERY SELECT 'not_found';
    RETURN;
  END IF;
  SELECT * INTO v_taken
    FROM tenancy.take_confirmation(v_merchant, p_confirmation_id, 'loans.repayment_reversal');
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
  PERFORM 1 FROM loans.repayments x WHERE x.id = v_repayment.id FOR NO KEY UPDATE;
  FOR v_line IN SELECT i.id FROM loans.installments i
                 WHERE i.merchant_id = v_merchant AND i.loan_id = v_loan.id ORDER BY i.number LOOP
    PERFORM 1 FROM loans.installments i WHERE i.id = v_line.id FOR NO KEY UPDATE;
  END LOOP;
  SELECT * INTO v_loan FROM loans.loans l WHERE l.id = v_loan.id;
  SELECT * INTO v_repayment FROM loans.repayments x WHERE x.id = v_repayment.id;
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
  IF v_loan.id IS NULL OR v_repayment.id IS NULL OR v_loan.status NOT IN ('active', 'defaulted', 'repaid')
     OR v_loan.paid_minor::text IS DISTINCT FROM (v_taken.facts ->> 'paidMinor')
     OR v_repayment.reversed_at IS NOT NULL
     OR EXISTS (SELECT 1 FROM loans.repayments x
                 WHERE x.merchant_id = v_merchant AND x.loan_id = v_loan.id AND x.reversed_at IS NULL
                   AND x.number > v_repayment.number) THEN
    PERFORM tenancy.set_aside_confirmation(p_confirmation_id);
    RETURN QUERY SELECT 'changed';
    RETURN;
  END IF;
  -- Read under the projections' locks, which a change of status takes.
  IF NOT EXISTS (SELECT 1 FROM customers.customers c WHERE c.id = v_loan.customer_id AND c.status = 'active') THEN
    RETURN QUERY SELECT 'customer_inactive';
    RETURN;
  END IF;
  IF v_repayment.source = 'cash' AND (SELECT p.balance_minor FROM ledger.balance_projection p
                                        JOIN ledger.accounts a ON a.id = p.account_id
                                       WHERE a.ledger_id = v_ledger AND a.subject_type IS NULL
                                         AND a.code = '1200') < v_repayment.amount_minor THEN
    RETURN QUERY SELECT 'insufficient_cash';
    RETURN;
  END IF;
  FOREACH v_entry IN ARRAY ARRAY[v_repayment.entry_id, v_repayment.interest_entry_id] LOOP
    CONTINUE WHEN v_entry IS NULL;
    SELECT * INTO v_post
      FROM ledger.post_reversal_locked(v_ledger, v_entry, 'reversal:' || v_entry::text, util.wat_date(),
                                       'Loan ' || v_loan.reference || ' repayment ' || v_repayment.number::text
                                         || ' reversed', v_actor_identity, v_actor);
    IF v_post.outcome IS DISTINCT FROM 'ok' THEN
      RAISE EXCEPTION 'loans: entry % of loan % was not reversed (%)', v_entry, v_loan.id, v_post.outcome;
    END IF;
  END LOOP;
  UPDATE savings.movements m SET reversed_at = now()
   WHERE m.merchant_id = v_merchant AND m.entry_id = v_repayment.entry_id;
  UPDATE loans.repayments x SET reversed_at = now(), reversed_by_membership_id = v_actor WHERE x.id = v_repayment.id;
  v_paid := v_loan.paid_minor - v_repayment.amount_minor;
  -- Newest first, so the interest recognised returns to its earlier value with nothing left over.
  UPDATE loans.loans l
     SET paid_minor = v_paid, interest_earned_minor = l.interest_earned_minor - v_repayment.interest_minor,
         status = CASE WHEN l.defaulted_at IS NOT NULL THEN 'defaulted' ELSE 'active' END
   WHERE l.id = v_loan.id;
  UPDATE loans.installments i
     SET paid_minor = greatest(0, least(i.amount_minor, v_paid - (
           SELECT coalesce(sum(e.amount_minor), 0)::bigint FROM loans.installments e
            WHERE e.merchant_id = v_merchant AND e.loan_id = v_loan.id AND e.number < i.number)))
   WHERE i.merchant_id = v_merchant AND i.loan_id = v_loan.id;
  PERFORM tenancy.complete_confirmation(p_confirmation_id, v_actor, v_actor_identity, p_ip, p_user_agent,
                                        p_request_id);
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'loans.repayment_reversed', 'loan', v_loan.id::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('customerId', v_loan.customer_id::text, 'repaymentId', v_repayment.id::text,
                             'amountMinor', v_repayment.amount_minor::text, 'secondPerson', v_judged.second_person));
  UPDATE util.idempotency_records r
     SET state = 'completed', completed_at = now(), response = jsonb_build_object('confirmationId', p_confirmation_id::text)
   WHERE r.id = v_claim;
  RETURN QUERY SELECT 'ok';
END
$function$;

CREATE OR REPLACE FUNCTION loans.list_reversal_requests(p_session_id uuid)
 RETURNS TABLE(id uuid, kind text, loan_id uuid, reference text, customer_id uuid, reason text,
               requested_by_membership_id uuid, requested_at timestamp with time zone,
               expires_at timestamp with time zone, mine boolean, may_confirm boolean, would_be_alone boolean,
               repayment_id uuid, amount_minor bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT r.id, r.kind, l.id, l.reference, l.customer_id, r.reason, r.requested_by_membership_id, r.requested_at,
         r.expires_at, r.requested_by_membership_id = s.membership_id,
         CASE WHEN r.requested_by_membership_id <> s.membership_id THEN true ELSE alone.yes END,
         alone.yes, x.id, coalesce(x.amount_minor, w.principal_minor + w.interest_minor, l.principal_minor)
    FROM identity.session_authority(p_session_id) s
    JOIN tenancy.confirmation_requests r ON r.merchant_id = s.merchant_id AND r.status = 'waiting'
                                        AND r.expires_at > now()
                                        AND r.kind IN ('loans.disbursement_reversal', 'loans.repayment_reversal',
                                                       'loans.write_off_reversal')
    JOIN loans.loans l ON l.merchant_id = s.merchant_id AND l.id::text = r.subject_id
    JOIN customers.customers c ON c.merchant_id = s.merchant_id AND c.id = l.customer_id
    LEFT JOIN loans.repayments x ON x.merchant_id = s.merchant_id AND x.id::text = r.facts ->> 'repaymentId'
    LEFT JOIN loans.write_offs w ON w.merchant_id = s.merchant_id AND w.id::text = r.facts ->> 'writeOffId'
   CROSS JOIN LATERAL (SELECT r.requested_by_membership_id = s.membership_id AND tenancy.is_owner(s.membership_id)
                              AND NOT tenancy.two_people_exist(s.merchant_id, 'merchant.loans.reverse',
                                                               'merchant.loans.reverse', c.branch_id) AS yes) alone
   WHERE s.audience = 'merchant' AND 'merchant.loans.reverse' = ANY (s.permissions)
     AND (s.branch_id IS NULL OR (c.branch_id = s.branch_id AND s.branch_status = 'active'))
   ORDER BY r.requested_at DESC, r.id;
$function$;

CREATE OR REPLACE FUNCTION loans.reversal_branch(p_session_id uuid, p_confirmation_id uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT c.branch_id
    FROM identity.session_authority(p_session_id) s
    JOIN tenancy.confirmation_requests r ON r.merchant_id = s.merchant_id AND r.id = p_confirmation_id
                                        AND r.kind IN ('loans.disbursement_reversal', 'loans.repayment_reversal',
                                                       'loans.write_off_reversal')
    JOIN loans.loans l ON l.merchant_id = s.merchant_id AND l.id::text = r.subject_id
    JOIN customers.customers c ON c.merchant_id = s.merchant_id AND c.id = l.customer_id
   WHERE s.audience = 'merchant';
$function$;

REVOKE ALL ON FUNCTION loans.mark_defaulted(uuid, text, text, uuid, text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION loans.correct_default(uuid, text, text, uuid, text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION loans.request_write_off(uuid, text, text, uuid, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION loans.confirm_write_off(uuid, uuid, text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION loans.request_write_off_reversal(uuid, text, text, uuid, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION loans.confirm_write_off_reversal(uuid, uuid, text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION loans.list_write_off_requests(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION loans.write_off_branch(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION loans.loan_default(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION loans.list_write_offs(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION loans.mark_defaulted(uuid, text, text, uuid, text, text, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION loans.correct_default(uuid, text, text, uuid, text, text, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION loans.request_write_off(uuid, text, text, uuid, text, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION loans.confirm_write_off(uuid, uuid, text, text, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION loans.request_write_off_reversal(uuid, text, text, uuid, text, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION loans.confirm_write_off_reversal(uuid, uuid, text, text, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION loans.list_write_off_requests(uuid) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION loans.write_off_branch(uuid, uuid) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION loans.loan_default(uuid, uuid) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION loans.list_write_offs(uuid, uuid) TO alphakolect_app;

-- customers.anonymise_customer, as of 20261226001200, with a defaulted loan's reason removed too.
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
  -- And what was written when a loan of theirs was cancelled, marked defaulted or had that mark taken back.
  FOR v_request IN SELECT l.id FROM loans.loans l
                    WHERE l.merchant_id = v_merchant AND l.customer_id = v_customer.id AND l.cancel_reason IS NOT NULL
                    ORDER BY l.id LOOP
    PERFORM 1 FROM loans.loans l WHERE l.id = v_request.id FOR NO KEY UPDATE;
  END LOOP;
  UPDATE loans.loans l SET cancel_reason = 'Removed with the customer''s details'
   WHERE l.merchant_id = v_merchant AND l.customer_id = v_customer.id AND l.cancel_reason IS NOT NULL;
  FOR v_request IN SELECT l.id FROM loans.loans l
                    WHERE l.merchant_id = v_merchant AND l.customer_id = v_customer.id
                      AND (l.default_reason IS NOT NULL OR l.default_correction_reason IS NOT NULL)
                    ORDER BY l.id LOOP
    PERFORM 1 FROM loans.loans l WHERE l.id = v_request.id FOR NO KEY UPDATE;
  END LOOP;
  UPDATE loans.loans l SET default_reason = 'Removed with the customer''s details'
   WHERE l.merchant_id = v_merchant AND l.customer_id = v_customer.id AND l.default_reason IS NOT NULL;
  UPDATE loans.loans l SET default_correction_reason = 'Removed with the customer''s details'
   WHERE l.merchant_id = v_merchant AND l.customer_id = v_customer.id AND l.default_correction_reason IS NOT NULL;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'customer.anonymised', 'customer', v_customer.id::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id, '{}');
  RETURN QUERY SELECT * FROM customers.customer_result('ok', v_customer.id);
END
$function$;
