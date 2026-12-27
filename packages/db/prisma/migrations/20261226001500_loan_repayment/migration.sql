-- Loans: repayments (LOAN_ACCOUNTING_CONTRACT.md). A repayment is cash taken at the office, or the customer's savings or
-- target savings moved onto the loan; it lowers what is owed on 1300 and recognises the interest it has earned. More
-- than is owed is refused; paying everything settles the loan, early or not, with all of its interest. A repayment
-- recorded by mistake is reversed newest first, asked for by one person and confirmed by another. Forward-only.
--
-- [D] choices (no accountant has confirmed them): a repayment pays the oldest instalment first; it is dated the day it
-- is recorded (Lagos); a cash repayment is not reversed while the books hold less cash than it, because the reversal
-- takes that cash out of them again. Nothing is recorded for a deactivated customer (owner Q8, Q9), a repayment and
-- its reversal included: they are reactivated first.

INSERT INTO identity.permission_catalog (identifier, scope, grantable, description) VALUES
  ('merchant.loans.repay', 'merchant', true, 'Record a loan repayment, in cash or from the customer''s savings.');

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
               'merchant.loans.disburse', 'merchant.loans.reverse', 'merchant.loans.repay'])
    ELSE false
  END;
$fn$;

CREATE OR REPLACE FUNCTION tenancy.confirmation_permissions(p_kind text)
 RETURNS TABLE(ask text, confirm text)
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT CASE p_kind WHEN 'ledger.period_reopen' THEN 'merchant.periods.close' ELSE 'merchant.loans.reverse' END,
         CASE p_kind WHEN 'ledger.period_reopen' THEN 'merchant.periods.reopen.confirm' ELSE 'merchant.loans.reverse' END
   WHERE p_kind IN ('ledger.period_reopen', 'loans.disbursement_reversal', 'loans.repayment_reversal');
$function$;

-- A loan paid to its total is repaid; its money was handed over like an active one's.
ALTER TABLE loans.loans DROP CONSTRAINT loans_status_valid;
ALTER TABLE loans.loans ADD CONSTRAINT loans_status_valid
  CHECK (status IN ('awaiting_disbursement', 'active', 'repaid', 'cancelled', 'reversed'));
ALTER TABLE loans.loans DROP CONSTRAINT loans_disbursed_consistent;
ALTER TABLE loans.loans ADD CONSTRAINT loans_disbursed_consistent CHECK (
  (status IN ('active', 'repaid', 'reversed')) = (disbursed_at IS NOT NULL)
  AND (disbursed_at IS NULL) = (principal_entry_id IS NULL));
ALTER TABLE loans.loans ADD CONSTRAINT loans_repaid_in_full CHECK (status <> 'repaid' OR paid_minor = total_minor);

-- How much of each instalment the loan's repayments have covered, oldest first.
ALTER TABLE loans.installments ADD COLUMN paid_minor bigint NOT NULL DEFAULT 0;
ALTER TABLE loans.installments ADD CONSTRAINT installments_paid_valid CHECK (paid_minor BETWEEN 0 AND amount_minor);

CREATE TABLE loans.repayments (
  id                        uuid NOT NULL,
  merchant_id               uuid NOT NULL,
  loan_id                   uuid NOT NULL,
  customer_id               uuid NOT NULL,
  -- 1, 2, 3… in the order they were recorded, reversed ones included.
  number                    integer NOT NULL,
  source                    text NOT NULL,
  amount_minor              bigint NOT NULL,
  -- The interest this repayment earned; the rest of it is principal.
  interest_minor            bigint NOT NULL,
  recorded_by_membership_id uuid NOT NULL,
  recorded_at               timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  recorded_on               date NOT NULL,
  entry_id                  uuid NOT NULL,
  interest_entry_id         uuid,
  reversed_by_membership_id uuid,
  reversed_at               timestamptz(6),
  CONSTRAINT repayments_pkey PRIMARY KEY (id),
  CONSTRAINT repayments_merchant_id_id_key UNIQUE (merchant_id, id),
  CONSTRAINT repayments_number_key UNIQUE (merchant_id, loan_id, number),
  CONSTRAINT repayments_merchant_fkey FOREIGN KEY (merchant_id) REFERENCES tenancy.merchants (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT repayments_loan_fkey FOREIGN KEY (merchant_id, loan_id)
    REFERENCES loans.loans (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT repayments_customer_fkey FOREIGN KEY (merchant_id, customer_id)
    REFERENCES customers.customers (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT repayments_recorded_by_fkey FOREIGN KEY (merchant_id, recorded_by_membership_id)
    REFERENCES tenancy.merchant_memberships (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT repayments_reversed_by_fkey FOREIGN KEY (merchant_id, reversed_by_membership_id)
    REFERENCES tenancy.merchant_memberships (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT repayments_source_valid CHECK (source IN ('cash', 'savings', 'target_savings')),
  CONSTRAINT repayments_amounts_valid CHECK (amount_minor > 0 AND interest_minor BETWEEN 0 AND amount_minor),
  CONSTRAINT repayments_reversed_consistent CHECK ((reversed_at IS NULL) = (reversed_by_membership_id IS NULL))
);

ALTER TABLE loans.repayments ENABLE ROW LEVEL SECURITY;
CREATE POLICY repayments_app_own_tenant ON loans.repayments TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
CREATE POLICY repayments_readonly_all ON loans.repayments FOR SELECT TO alphakolect_readonly USING (true);
REVOKE ALL ON loans.repayments FROM alphakolect_app;
GRANT SELECT ON loans.repayments TO alphakolect_readonly;

INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('loans.repayment_recorded', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "repaymentId": {"type": "string", "max": 36}, "amountMinor": {"type": "string", "max": 20}, "interestMinor": {"type": "string", "max": 20}, "source": {"type": "string", "max": 16}}'),
  ('loans.repayment_reversed', 'success', 'atomic', 'A',
   '{"customerId": {"type": "string", "max": 36}, "repaymentId": {"type": "string", "max": 36}, "amountMinor": {"type": "string", "max": 20}, "secondPerson": {"type": "boolean"}}'),
  ('loans.repayment_recorded', 'denied', 'best_effort', NULL,
   '{"reason": {"type": "string", "max": 64}, "kind": {"type": "string", "max": 16}}');

-- Record a repayment of an active loan. Outcomes: 'ok', 'forbidden', 'not_claimed', 'invalid', 'not_found',
-- 'invalid_status', 'customer_inactive', 'overpayment', 'insufficient_savings'.
CREATE FUNCTION loans.repay(p_session_id uuid, p_idempotency_key text, p_fingerprint text, p_loan_id uuid, p_amount_minor bigint, p_source text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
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
  IF v_loan.status <> 'active' THEN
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

-- Ask for a loan's newest standing repayment to be reversed. Outcomes: 'ok', 'forbidden', 'not_claimed', 'invalid',
-- 'not_found', 'invalid_status', 'not_newest', 'already_waiting'.
CREATE FUNCTION loans.request_repayment_reversal(p_session_id uuid, p_idempotency_key text, p_fingerprint text, p_loan_id uuid, p_repayment_id uuid, p_reason text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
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
  IF v_loan.status NOT IN ('active', 'repaid') THEN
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

-- Confirm it: every condition again under the locks, then the mirrors of the repayment's entries. Outcomes: 'ok',
-- 'forbidden', 'not_claimed', tenancy.take_confirmation's, 'not_found', 'insufficient_cash' (the request stays
-- waiting), 'customer_inactive' (it stays waiting too), and 'changed' when the repayment is no longer the newest or
-- the loan no longer as it was asked about.
CREATE FUNCTION loans.confirm_repayment_reversal(p_session_id uuid, p_confirmation_id uuid, p_idempotency_key text, p_fingerprint text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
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
  IF v_loan.id IS NULL OR v_repayment.id IS NULL OR v_loan.status NOT IN ('active', 'repaid')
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
         status = 'active'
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

-- A loan's repayments, oldest first, under the same reach as the list of loans.
CREATE FUNCTION loans.list_repayments(p_session_id uuid, p_loan_id uuid)
 RETURNS TABLE(id uuid, number integer, source text, amount_minor bigint, interest_minor bigint, recorded_at timestamp with time zone, recorded_on date, reversed_at timestamp with time zone)
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT x.id, x.number, x.source, x.amount_minor, x.interest_minor, x.recorded_at, x.recorded_on, x.reversed_at
    FROM identity.session_authority(p_session_id) s
    JOIN loans.loans l ON l.merchant_id = s.merchant_id AND l.id = p_loan_id
    JOIN customers.customers c ON c.merchant_id = s.merchant_id AND c.id = l.customer_id
    JOIN loans.repayments x ON x.merchant_id = s.merchant_id AND x.loan_id = l.id
   WHERE s.audience = 'merchant' AND 'merchant.loans.read' = ANY (s.permissions)
     AND (s.branch_id IS NULL OR (c.branch_id = s.branch_id AND s.branch_status = 'active'))
   ORDER BY x.number;
$function$;

-- The schedule now says how much of each instalment is paid.
DROP FUNCTION loans.loan_schedule(uuid, uuid);
CREATE FUNCTION loans.loan_schedule(p_session_id uuid, p_loan_id uuid)
 RETURNS TABLE(number integer, due_on date, principal_minor bigint, interest_minor bigint, amount_minor bigint, paid_minor bigint)
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT i.number, i.due_on, i.principal_minor, i.interest_minor, i.amount_minor, i.paid_minor
    FROM identity.session_authority(p_session_id) s
    JOIN loans.loans l ON l.merchant_id = s.merchant_id AND l.id = p_loan_id
    JOIN customers.customers c ON c.merchant_id = s.merchant_id AND c.id = l.customer_id
    JOIN loans.installments i ON i.merchant_id = s.merchant_id AND i.loan_id = l.id
   WHERE s.audience = 'merchant' AND 'merchant.loans.read' = ANY (s.permissions)
     AND (s.branch_id IS NULL OR (c.branch_id = s.branch_id AND s.branch_status = 'active'))
   ORDER BY i.number;
$function$;

-- The waiting reversals now include repayments: which one, and the amount it undoes (a disbursement's principal).
DROP FUNCTION loans.list_reversal_requests(uuid);
CREATE FUNCTION loans.list_reversal_requests(p_session_id uuid)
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
         alone.yes, x.id, coalesce(x.amount_minor, l.principal_minor)
    FROM identity.session_authority(p_session_id) s
    JOIN tenancy.confirmation_requests r ON r.merchant_id = s.merchant_id AND r.status = 'waiting'
                                        AND r.expires_at > now()
                                        AND r.kind IN ('loans.disbursement_reversal', 'loans.repayment_reversal')
    JOIN loans.loans l ON l.merchant_id = s.merchant_id AND l.id::text = r.subject_id
    JOIN customers.customers c ON c.merchant_id = s.merchant_id AND c.id = l.customer_id
    LEFT JOIN loans.repayments x ON x.merchant_id = s.merchant_id AND x.id::text = r.facts ->> 'repaymentId'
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
                                        AND r.kind IN ('loans.disbursement_reversal', 'loans.repayment_reversal')
    JOIN loans.loans l ON l.merchant_id = s.merchant_id AND l.id::text = r.subject_id
    JOIN customers.customers c ON c.merchant_id = s.merchant_id AND c.id = l.customer_id
   WHERE s.audience = 'merchant';
$function$;

REVOKE ALL ON FUNCTION loans.repay(uuid, text, text, uuid, bigint, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION loans.request_repayment_reversal(uuid, text, text, uuid, uuid, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION loans.confirm_repayment_reversal(uuid, uuid, text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION loans.list_repayments(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION loans.loan_schedule(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION loans.list_reversal_requests(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION loans.repay(uuid, text, text, uuid, bigint, text, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION loans.request_repayment_reversal(uuid, text, text, uuid, uuid, text, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION loans.confirm_repayment_reversal(uuid, uuid, text, text, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION loans.list_repayments(uuid, uuid) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION loans.loan_schedule(uuid, uuid) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION loans.list_reversal_requests(uuid) TO alphakolect_app;
