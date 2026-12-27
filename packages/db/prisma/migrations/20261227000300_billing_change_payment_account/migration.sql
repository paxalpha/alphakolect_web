-- P10: one person proposes where businesses pay, another confirms it, and either may hide it at once. Each step is
-- recorded and told to the team. The first account ever set needs the second person too. Forward-only.

CREATE FUNCTION billing.propose_payment_account(p_session_id uuid, p_account_name text, p_bank_name text,
  p_account_number text, p_instructions text, p_ip text DEFAULT NULL, p_user_agent text DEFAULT NULL,
  p_request_id text DEFAULT NULL)
RETURNS TABLE (outcome text, change_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
  v_hidden boolean;
  v_name text := btrim(coalesce(p_account_name, ''));
  v_bank text := btrim(coalesce(p_bank_name, ''));
  v_number text := btrim(coalesce(p_account_number, ''));
  v_words text := btrim(coalesce(p_instructions, ''));
  v_shown billing.payment_account_changes%ROWTYPE;
  v_id uuid := util.uuid_v7();
  v_ref text;
BEGIN
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  -- every change to the account queues here
  SELECT a.hidden INTO v_hidden FROM billing.payment_account a WHERE a.id = 1 FOR NO KEY UPDATE;
  IF tenancy.assert_authority(p_session_id, 'platform.billing.account') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  IF char_length(v_name) NOT BETWEEN 1 AND 100 OR char_length(v_bank) NOT BETWEEN 1 AND 100
     OR v_number !~ '^[0-9]{10}$' OR char_length(v_words) > 500 THEN
    RETURN QUERY SELECT 'invalid', NULL::uuid;
    RETURN;
  END IF;
  SELECT * INTO v_shown FROM billing.payment_account_changes c
   WHERE c.status = 'confirmed' ORDER BY c.confirmed_at DESC, c.id DESC LIMIT 1;
  IF NOT v_hidden AND (v_shown.account_name, v_shown.bank_name, v_shown.account_number, v_shown.instructions)
     IS NOT DISTINCT FROM (v_name, v_bank, v_number, v_words) THEN
    RETURN QUERY SELECT 'unchanged', NULL::uuid;
    RETURN;
  END IF;
  -- a waiting proposal gives way to this one, and can no longer be confirmed
  UPDATE billing.payment_account_changes SET status = 'replaced' WHERE status = 'proposed';
  v_ref := 'billing:account:proposed:' || util.uuid_v7();
  PERFORM 1 FROM jobs.enqueue_event('billing.account.proposed', 1, NULL, v_ref, 1, v_ref, util.wat_date(), '{}'::jsonb);
  INSERT INTO billing.payment_account_changes
    (id, account_name, bank_name, account_number, instructions, proposed_by_identity_id)
  VALUES (v_id, v_name, v_bank, v_number, v_words, v_actor_identity);
  INSERT INTO audit.audit_events
      (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
       ip, user_agent, request_id, summary)
    VALUES (NULL, v_actor_identity, 'platform', v_actor, 'billing.payment_account_proposed', 'billing_payment_account',
            v_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id, jsonb_build_object('accountName', v_name, 'bankName', v_bank, 'accountNumber', v_number,
              'instructions', v_words));
  RETURN QUERY SELECT 'ok', v_id;
END
$fn$;
REVOKE ALL ON FUNCTION billing.propose_payment_account(uuid, text, text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.propose_payment_account(uuid, text, text, text, text, text, text, text)
  TO alphakolect_app;

CREATE FUNCTION billing.confirm_payment_account(p_session_id uuid, p_change_id uuid, p_ip text DEFAULT NULL,
  p_user_agent text DEFAULT NULL, p_request_id text DEFAULT NULL)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
  v_hidden boolean;
  v_new billing.payment_account_changes%ROWTYPE;
  v_old billing.payment_account_changes%ROWTYPE;
  v_proposer uuid;
  v_ref text;
BEGIN
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  -- the proposer's membership is held too, so that what they may do cannot change under the confirmation. Who proposed
  -- a change never changes, so it is safe to read before the lock.
  SELECT m.id INTO v_proposer FROM billing.payment_account_changes c
    JOIN identity.platform_memberships m ON m.identity_id = c.proposed_by_identity_id
   WHERE c.id = p_change_id;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor] || v_proposer, NULL);
  -- every change to the account queues here
  SELECT a.hidden INTO v_hidden FROM billing.payment_account a WHERE a.id = 1 FOR NO KEY UPDATE;
  IF tenancy.assert_authority(p_session_id, 'platform.billing.account') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  SELECT * INTO v_new FROM billing.payment_account_changes c WHERE c.id = p_change_id;
  IF v_new.id IS NULL OR v_new.status <> 'proposed' THEN
    RETURN QUERY SELECT 'not_proposed';
    RETURN;
  END IF;
  IF v_new.proposed_by_identity_id = v_actor_identity THEN
    RETURN QUERY SELECT 'same_person';
    RETURN;
  END IF;
  -- two people who may say where businesses pay, both at the moment it takes effect
  IF NOT EXISTS (SELECT 1 FROM identity.platform_memberships m
                  WHERE m.id = v_proposer AND m.status = 'active'
                    AND 'platform.billing.account' = ANY (
                          identity.permissions_of('platform', 'full', m.role, m.id, NULL, NULL))) THEN
    RETURN QUERY SELECT 'proposer_lapsed';
    RETURN;
  END IF;
  SELECT * INTO v_old FROM billing.payment_account_changes c
   WHERE c.status = 'confirmed' ORDER BY c.confirmed_at DESC, c.id DESC LIMIT 1;
  UPDATE billing.payment_account_changes
     SET status = 'confirmed', confirmed_by_identity_id = v_actor_identity, confirmed_at = clock_timestamp()
   WHERE id = p_change_id;
  UPDATE billing.payment_account SET hidden = false, updated_at = now() WHERE id = 1;
  v_ref := 'billing:account:confirmed:' || util.uuid_v7();
  PERFORM 1 FROM jobs.enqueue_event('billing.account.confirmed', 1, NULL, v_ref, 1, v_ref, util.wat_date(), '{}'::jsonb);
  INSERT INTO audit.audit_events
      (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
       ip, user_agent, request_id, summary)
    VALUES (NULL, v_actor_identity, 'platform', v_actor, 'billing.payment_account_confirmed', 'billing_payment_account',
            p_change_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id, jsonb_build_object('accountName', v_new.account_name, 'bankName', v_new.bank_name,
              'accountNumber', v_new.account_number, 'instructions', v_new.instructions,
              'oldAccountName', v_old.account_name, 'oldBankName', v_old.bank_name,
              'oldAccountNumber', v_old.account_number, 'oldInstructions', v_old.instructions));
  RETURN QUERY SELECT 'ok';
END
$fn$;
REVOKE ALL ON FUNCTION billing.confirm_payment_account(uuid, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.confirm_payment_account(uuid, uuid, text, text, text) TO alphakolect_app;

CREATE FUNCTION billing.hide_payment_account(p_session_id uuid, p_ip text DEFAULT NULL, p_user_agent text DEFAULT NULL,
  p_request_id text DEFAULT NULL)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
  v_hidden boolean;
  v_shown billing.payment_account_changes%ROWTYPE;
  v_withdrawn uuid;
  v_ref text;
BEGIN
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  -- every change to the account queues here
  SELECT a.hidden INTO v_hidden FROM billing.payment_account a WHERE a.id = 1 FOR NO KEY UPDATE;
  IF tenancy.assert_authority(p_session_id, 'platform.billing.account') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  -- already hidden and nothing waiting: nothing to do. A proposal made since it was hidden is withdrawn like any other
  IF v_hidden AND NOT EXISTS (SELECT 1 FROM billing.payment_account_changes c WHERE c.status = 'proposed') THEN
    RETURN QUERY SELECT 'ok';
    RETURN;
  END IF;
  SELECT * INTO v_shown FROM billing.payment_account_changes c
   WHERE c.status = 'confirmed' ORDER BY c.confirmed_at DESC, c.id DESC LIMIT 1;
  -- a proposal made before the account was found wrong is not to be confirmed
  UPDATE billing.payment_account_changes SET status = 'withdrawn' WHERE status = 'proposed' RETURNING id INTO v_withdrawn;
  UPDATE billing.payment_account SET hidden = true, updated_at = now() WHERE id = 1;
  v_ref := 'billing:account:hidden:' || util.uuid_v7();
  PERFORM 1 FROM jobs.enqueue_event('billing.account.hidden', 1, NULL, v_ref, 1, v_ref, util.wat_date(), '{}'::jsonb);
  INSERT INTO audit.audit_events
      (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
       ip, user_agent, request_id, summary)
    VALUES (NULL, v_actor_identity, 'platform', v_actor, 'billing.payment_account_hidden', 'billing_payment_account',
            NULL, 'success', p_ip, left(p_user_agent, 512), p_request_id, jsonb_build_object('accountName', v_shown.account_name, 'bankName', v_shown.bank_name,
              'accountNumber', v_shown.account_number, 'withdrawnChangeId', v_withdrawn));
  RETURN QUERY SELECT 'ok';
END
$fn$;
REVOKE ALL ON FUNCTION billing.hide_payment_account(uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.hide_payment_account(uuid, text, text, text) TO alphakolect_app;
