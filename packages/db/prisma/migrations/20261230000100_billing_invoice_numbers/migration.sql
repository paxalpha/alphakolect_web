-- P10: an invoice has a number, one series for the platform, with no gaps: a counter row that issuing holds, not a
-- sequence, which skips a number when a transaction is undone. Invoices already issued are numbered in the order they
-- were made. A number, once given, does not change. Forward-only.

ALTER TABLE billing.invoices ADD COLUMN number bigint;
UPDATE billing.invoices i SET number = n.position
  FROM (SELECT id, row_number() OVER (ORDER BY created_at, id) AS position FROM billing.invoices) n
 WHERE n.id = i.id;
ALTER TABLE billing.invoices ADD CONSTRAINT invoices_number_key UNIQUE (number);
ALTER TABLE billing.invoices ADD CONSTRAINT invoices_number_positive CHECK (number > 0);

CREATE TABLE billing.invoice_counter (
  id          smallint NOT NULL DEFAULT 1,
  last_number bigint NOT NULL DEFAULT 0,
  CONSTRAINT invoice_counter_pkey PRIMARY KEY (id),
  CONSTRAINT invoice_counter_single CHECK (id = 1)
);
INSERT INTO billing.invoice_counter (id, last_number) SELECT 1, coalesce(max(number), 0) FROM billing.invoices;
REVOKE ALL ON billing.invoice_counter FROM alphakolect_app;
GRANT SELECT ON billing.invoice_counter TO alphakolect_readonly;

-- As before, and a number once given stays.
CREATE OR REPLACE FUNCTION billing.protect_invoice() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'billing: invoices are never deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.id, NEW.merchant_id, NEW.subscription_id, NEW.billing_on, NEW.period_end, NEW.agents_counted,
      NEW.amount_minor, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.merchant_id, OLD.subscription_id, OLD.billing_on, OLD.period_end, OLD.agents_counted,
      OLD.amount_minor, OLD.created_at)
     OR (OLD.number IS NOT NULL AND NEW.number IS DISTINCT FROM OLD.number) THEN
    RAISE EXCEPTION 'billing: an issued invoice does not change' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$fn$;
