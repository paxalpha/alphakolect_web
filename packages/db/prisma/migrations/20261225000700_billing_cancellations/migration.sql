-- P10 slice 4: an invoice issued by mistake is cancelled by two people of AlphaKolect's team (one asks, another
-- confirms). This keeps every request and its decision; a decided request is never changed, and none is deleted.
-- Forward-only; earlier migrations untouched; safe on a database that already holds data.

CREATE TABLE billing.invoice_cancellations (
  id                       uuid NOT NULL DEFAULT util.uuid_v7(),
  merchant_id              uuid NOT NULL,
  invoice_id               uuid NOT NULL,
  reason                   text NOT NULL,
  status                   text NOT NULL DEFAULT 'requested',
  requested_by_identity_id uuid NOT NULL,
  requested_at             timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  decided_by_identity_id   uuid,
  decided_at               timestamptz(6),
  CONSTRAINT invoice_cancellations_pkey PRIMARY KEY (id),
  CONSTRAINT invoice_cancellations_merchant_id_id_key UNIQUE (merchant_id, id),
  CONSTRAINT invoice_cancellations_reason_valid CHECK (char_length(reason) BETWEEN 1 AND 200),
  CONSTRAINT invoice_cancellations_status_valid CHECK (status IN ('requested', 'confirmed', 'declined')),
  CONSTRAINT invoice_cancellations_decision_whole CHECK (
    (status = 'requested') = (decided_at IS NULL) AND (decided_at IS NULL) = (decided_by_identity_id IS NULL)),
  -- Whoever asked never confirms. They may withdraw their own request.
  CONSTRAINT invoice_cancellations_two_people CHECK (
    status <> 'confirmed' OR decided_by_identity_id IS DISTINCT FROM requested_by_identity_id),
  CONSTRAINT invoice_cancellations_invoice_fkey FOREIGN KEY (merchant_id, invoice_id)
    REFERENCES billing.invoices (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE UNIQUE INDEX invoice_cancellations_one_open_key ON billing.invoice_cancellations (invoice_id)
  WHERE status = 'requested';
CREATE UNIQUE INDEX invoice_cancellations_one_confirmed_key ON billing.invoice_cancellations (invoice_id)
  WHERE status = 'confirmed';
CREATE INDEX invoice_cancellations_requested_idx ON billing.invoice_cancellations (requested_at, id);
CREATE INDEX invoice_cancellations_merchant_idx ON billing.invoice_cancellations (merchant_id, requested_at, id);

CREATE FUNCTION billing.protect_cancellation() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'billing: cancellation requests are never deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status <> 'requested'
     OR (NEW.id, NEW.merchant_id, NEW.invoice_id, NEW.reason, NEW.requested_by_identity_id, NEW.requested_at)
        IS DISTINCT FROM
        (OLD.id, OLD.merchant_id, OLD.invoice_id, OLD.reason, OLD.requested_by_identity_id, OLD.requested_at) THEN
    RAISE EXCEPTION 'billing: a cancellation request is history' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION billing.protect_cancellation() FROM PUBLIC;
CREATE TRIGGER invoice_cancellations_protect BEFORE UPDATE OR DELETE ON billing.invoice_cancellations
  FOR EACH ROW EXECUTE FUNCTION billing.protect_cancellation();

ALTER TABLE billing.invoice_cancellations ENABLE ROW LEVEL SECURITY;
CREATE POLICY invoice_cancellations_app_own_tenant ON billing.invoice_cancellations TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
CREATE POLICY invoice_cancellations_readonly_all ON billing.invoice_cancellations FOR SELECT TO alphakolect_readonly
  USING (true);
REVOKE ALL ON billing.invoice_cancellations FROM alphakolect_app;
GRANT SELECT ON billing.invoice_cancellations TO alphakolect_readonly;
