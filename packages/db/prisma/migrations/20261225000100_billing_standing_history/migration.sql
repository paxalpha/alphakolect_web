-- P10 slice 3: an overdue invoice restricts its business (BR-10.4). An invoice falls due seven days after its billing
-- date. The owner's answer to Q7 (no grace period, seven days' notice of the amount) assumed a charge from a wallet;
-- paid by hand, falling due on the billing date would restrict every business the day its invoice is issued.
--
-- billing.standing_changes keeps every restriction and restoration, with what or who made it. Only ever added to.
-- Forward-only; earlier migrations untouched; safe on a database that already holds data.

CREATE TABLE billing.standing_changes (
  id              uuid NOT NULL DEFAULT util.uuid_v7(),
  merchant_id     uuid NOT NULL,
  subscription_id uuid NOT NULL,
  restricted      boolean NOT NULL,
  invoice_id      uuid NOT NULL,
  made_by         text NOT NULL,
  identity_id     uuid,
  changed_at      timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT standing_changes_pkey PRIMARY KEY (id),
  CONSTRAINT standing_changes_merchant_id_id_key UNIQUE (merchant_id, id),
  -- The scheduler restricts and names no person; a person's decision restores and names them.
  CONSTRAINT standing_changes_maker_valid CHECK (
    (made_by = 'schedule' AND restricted AND identity_id IS NULL)
    OR (made_by = 'team' AND NOT restricted AND identity_id IS NOT NULL)),
  CONSTRAINT standing_changes_subscription_fkey FOREIGN KEY (merchant_id, subscription_id)
    REFERENCES billing.subscriptions (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT standing_changes_invoice_fkey FOREIGN KEY (merchant_id, invoice_id)
    REFERENCES billing.invoices (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX standing_changes_merchant_idx ON billing.standing_changes (merchant_id, changed_at);
CREATE TRIGGER standing_changes_protect BEFORE UPDATE OR DELETE ON billing.standing_changes
  FOR EACH ROW EXECUTE FUNCTION billing.protect_history();

ALTER TABLE billing.standing_changes ENABLE ROW LEVEL SECURITY;
CREATE POLICY standing_changes_app_own_tenant ON billing.standing_changes TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
CREATE POLICY standing_changes_readonly_all ON billing.standing_changes FOR SELECT TO alphakolect_readonly USING (true);
REVOKE ALL ON billing.standing_changes FROM alphakolect_app;
GRANT SELECT ON billing.standing_changes TO alphakolect_readonly;

INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('billing.restricted', 'success', 'atomic', 'A', '{"billingOn": {"type": "string", "max": 10}}'),
  ('billing.restored', 'success', 'atomic', 'A', '{"billingOn": {"type": "string", "max": 10}}');
