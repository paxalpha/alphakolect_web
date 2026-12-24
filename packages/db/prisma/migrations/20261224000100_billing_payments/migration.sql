-- P10 slice 2: a payment made outside the app (a bank transfer or cash), claimed against an invoice by one person and
-- confirmed or rejected by another. A claim changes nothing: only a confirmation marks the invoice paid. No money
-- moves here, no provider is called and NO journal entry is posted: accounting for subscriptions is not authorised.
-- Forward-only; a new table, so safe on a database that already holds data.

CREATE TABLE billing.payments (
  id                       uuid NOT NULL DEFAULT util.uuid_v7(),
  merchant_id              uuid NOT NULL,
  invoice_id               uuid NOT NULL,
  amount_minor             bigint NOT NULL,
  method                   text NOT NULL,
  reference                text NOT NULL,
  status                   text NOT NULL DEFAULT 'pending',
  idem_key                 text NOT NULL,
  submitted_by_identity_id uuid NOT NULL,
  submitted_by_audience    text NOT NULL,
  submitted_at             timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  decided_by_identity_id   uuid,
  decided_at               timestamptz(6),
  rejection_reason         text,
  CONSTRAINT payments_pkey PRIMARY KEY (id),
  CONSTRAINT payments_merchant_id_id_key UNIQUE (merchant_id, id),
  CONSTRAINT payments_key_key UNIQUE (submitted_by_identity_id, idem_key),
  CONSTRAINT payments_amount_positive CHECK (amount_minor > 0),
  CONSTRAINT payments_method_valid CHECK (method IN ('bank_transfer', 'cash')),
  CONSTRAINT payments_reference_valid CHECK (reference = btrim(reference) AND char_length(reference) BETWEEN 1 AND 64),
  CONSTRAINT payments_audience_valid CHECK (submitted_by_audience IN ('merchant', 'platform')),
  CONSTRAINT payments_status_valid CHECK (
    (status = 'pending' AND decided_by_identity_id IS NULL AND decided_at IS NULL AND rejection_reason IS NULL)
    OR (status = 'confirmed' AND decided_by_identity_id IS NOT NULL AND decided_at IS NOT NULL
        AND rejection_reason IS NULL)
    OR (status = 'rejected' AND decided_by_identity_id IS NOT NULL AND decided_at IS NOT NULL
        AND rejection_reason IS NOT NULL)),
  -- Whoever claimed a payment never decides it.
  CONSTRAINT payments_two_people CHECK (decided_by_identity_id IS DISTINCT FROM submitted_by_identity_id),
  CONSTRAINT payments_invoice_fkey FOREIGN KEY (merchant_id, invoice_id)
    REFERENCES billing.invoices (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE UNIQUE INDEX payments_one_pending_key ON billing.payments (invoice_id) WHERE status = 'pending';
CREATE UNIQUE INDEX payments_one_confirmed_key ON billing.payments (invoice_id) WHERE status = 'confirmed';
-- billing.add_payment stores a reference in capitals. Only confirmed payments hold one, so that a false claim cannot take another business's reference from it.
CREATE UNIQUE INDEX payments_reference_key ON billing.payments (reference) WHERE status = 'confirmed';
CREATE INDEX payments_created_idx ON billing.payments (submitted_at, id);
CREATE INDEX payments_merchant_created_idx ON billing.payments (merchant_id, submitted_at, id);

CREATE FUNCTION billing.protect_payment() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'billing: payments are never deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status <> 'pending'
     OR (NEW.id, NEW.merchant_id, NEW.invoice_id, NEW.amount_minor, NEW.method, NEW.reference, NEW.idem_key,
         NEW.submitted_by_identity_id, NEW.submitted_by_audience, NEW.submitted_at)
        IS DISTINCT FROM
        (OLD.id, OLD.merchant_id, OLD.invoice_id, OLD.amount_minor, OLD.method, OLD.reference, OLD.idem_key,
         OLD.submitted_by_identity_id, OLD.submitted_by_audience, OLD.submitted_at) THEN
    RAISE EXCEPTION 'billing: a payment is history' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION billing.protect_payment() FROM PUBLIC;
CREATE TRIGGER payments_protect BEFORE UPDATE OR DELETE ON billing.payments
  FOR EACH ROW EXECUTE FUNCTION billing.protect_payment();

CREATE FUNCTION billing.protect_invoice_status() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status
     AND (OLD.status <> 'issued'
          OR (NEW.status = 'paid' AND NOT EXISTS (
                SELECT 1 FROM billing.payments p WHERE p.invoice_id = NEW.id AND p.status = 'confirmed'))) THEN
    RAISE EXCEPTION 'billing: an invoice is paid by a confirmed payment, once' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION billing.protect_invoice_status() FROM PUBLIC;
CREATE TRIGGER invoices_status_protect BEFORE UPDATE ON billing.invoices
  FOR EACH ROW EXECUTE FUNCTION billing.protect_invoice_status();

ALTER TABLE billing.payments ENABLE ROW LEVEL SECURITY;
CREATE POLICY payments_app_own_tenant ON billing.payments TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
CREATE POLICY payments_readonly_all ON billing.payments FOR SELECT TO alphakolect_readonly USING (true);
REVOKE ALL ON billing.payments FROM alphakolect_app;
GRANT SELECT ON billing.payments TO alphakolect_readonly;
