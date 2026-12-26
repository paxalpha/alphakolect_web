-- P10 slice 4: an invoice becomes void by a confirmed cancellation alone, as it becomes paid by a confirmed payment
-- alone. The trigger is slice 2's with that rule added. Forward-only.

CREATE OR REPLACE FUNCTION billing.protect_invoice_status() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status
     AND (OLD.status <> 'issued'
          OR (NEW.status = 'paid' AND NOT EXISTS (
                SELECT 1 FROM billing.payments p WHERE p.invoice_id = NEW.id AND p.status = 'confirmed'))
          OR (NEW.status = 'void' AND NOT EXISTS (
                SELECT 1 FROM billing.invoice_cancellations c
                 WHERE c.invoice_id = NEW.id AND c.status = 'confirmed'))) THEN
    RAISE EXCEPTION 'billing: an invoice is paid by a confirmed payment or voided by a confirmed cancellation, once'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$fn$;
