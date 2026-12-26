-- P10: the team says where businesses pay, under platform.billing.account. Each change is recorded with what it was.
-- Forward-only.

CREATE FUNCTION billing.set_payment_account(p_session_id uuid, p_account_name text, p_bank_name text,
  p_account_number text, p_instructions text, p_ip text DEFAULT NULL, p_user_agent text DEFAULT NULL,
  p_request_id text DEFAULT NULL)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
  v_name text := btrim(coalesce(p_account_name, ''));
  v_bank text := btrim(coalesce(p_bank_name, ''));
  v_number text := btrim(coalesce(p_account_number, ''));
  v_words text := btrim(coalesce(p_instructions, ''));
  v_old billing.payment_account%ROWTYPE;
BEGIN
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  IF tenancy.assert_authority(p_session_id, 'platform.billing.account') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden';
    RETURN;
  END IF;
  IF char_length(v_name) NOT BETWEEN 1 AND 100 OR char_length(v_bank) NOT BETWEEN 1 AND 100
     OR v_number !~ '^[0-9]{10}$' OR char_length(v_words) > 500 THEN
    RETURN QUERY SELECT 'invalid';
    RETURN;
  END IF;
  -- held, so that what is recorded as the old value is what this change replaced
  SELECT * INTO v_old FROM billing.payment_account a WHERE a.id = 1 FOR NO KEY UPDATE;
  IF (v_old.account_name, v_old.bank_name, v_old.account_number, v_old.instructions)
     IS NOT DISTINCT FROM (v_name, v_bank, v_number, v_words) THEN
    RETURN QUERY SELECT 'ok';
    RETURN;
  END IF;
  UPDATE billing.payment_account
     SET account_name = v_name, bank_name = v_bank, account_number = v_number, instructions = v_words,
         updated_at = now()
   WHERE id = 1;
  INSERT INTO audit.audit_events
      (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
       ip, user_agent, request_id, summary)
    VALUES (NULL, v_actor_identity, 'platform', v_actor, 'billing.payment_account_set', 'billing_payment_account',
            NULL, 'success', p_ip, left(p_user_agent, 512), p_request_id,
            jsonb_build_object('oldAccountName', v_old.account_name, 'oldBankName', v_old.bank_name,
              'oldAccountNumber', v_old.account_number, 'oldInstructions', v_old.instructions,
              'accountName', v_name, 'bankName', v_bank, 'accountNumber', v_number, 'instructions', v_words));
  RETURN QUERY SELECT 'ok';
END
$fn$;
REVOKE ALL ON FUNCTION billing.set_payment_account(uuid, text, text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.set_payment_account(uuid, text, text, text, text, text, text, text)
  TO alphakolect_app;
