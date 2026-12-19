-- Keep direct app privileges revoked. The standard tenant policy is a separate layer of protection.
CREATE POLICY test_checkout_intents_app_own_tenant ON payments.test_checkout_intents TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());

ALTER TABLE payments.test_checkout_intents
  ADD CONSTRAINT test_checkout_intents_merchant_id_id_key UNIQUE (merchant_id, id);
