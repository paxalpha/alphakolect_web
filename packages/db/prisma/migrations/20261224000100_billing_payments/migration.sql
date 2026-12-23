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
