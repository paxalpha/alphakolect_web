-- P10 slice 4: what a business's owner is told about the subscription, and that it was told. One row for each fact
-- and kind, added when its event is queued; never changed or deleted, so nothing is told twice. Forward-only.

CREATE TABLE billing.notices (
  id          uuid NOT NULL DEFAULT util.uuid_v7(),
  merchant_id uuid NOT NULL,
  kind        text NOT NULL,
  -- the invoice, for an invoice issued or due soon; the standing change, for a restriction or restoration
  subject_id  uuid NOT NULL,
  queued_at   timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT notices_pkey PRIMARY KEY (id),
  CONSTRAINT notices_merchant_id_id_key UNIQUE (merchant_id, id),
  CONSTRAINT notices_once_key UNIQUE (kind, subject_id),
  CONSTRAINT notices_kind_valid CHECK (kind IN ('invoice_issued', 'due_soon', 'restricted', 'restored')),
  CONSTRAINT notices_merchant_fkey FOREIGN KEY (merchant_id) REFERENCES tenancy.merchants (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX notices_merchant_idx ON billing.notices (merchant_id, queued_at);
CREATE TRIGGER notices_protect BEFORE UPDATE OR DELETE ON billing.notices
  FOR EACH ROW EXECUTE FUNCTION billing.protect_history();

ALTER TABLE billing.notices ENABLE ROW LEVEL SECURITY;
CREATE POLICY notices_app_own_tenant ON billing.notices TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
CREATE POLICY notices_readonly_all ON billing.notices FOR SELECT TO alphakolect_readonly USING (true);
REVOKE ALL ON billing.notices FROM alphakolect_app;
GRANT SELECT ON billing.notices TO alphakolect_readonly;

INSERT INTO jobs.event_types (name, schema_version, scope, owner_module, payload_spec) VALUES
  ('billing.invoice.issued', 1, 'tenant', 'billing', '{}'),
  ('billing.invoice.due_soon', 1, 'tenant', 'billing', '{}'),
  ('billing.subscription.restricted', 1, 'tenant', 'billing', '{}'),
  ('billing.subscription.restored', 1, 'tenant', 'billing', '{}');
