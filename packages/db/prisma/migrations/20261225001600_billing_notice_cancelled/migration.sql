-- P10 slice 4: an owner told that an invoice was issued is also told when it is cancelled. Only for a confirmed
-- cancellation, and only for an invoice whose issue was told: one never heard of is not mentioned. The sweep is the
-- same with that source added. Forward-only; safe on a database that already holds data.

ALTER TABLE billing.queued_notices DROP CONSTRAINT queued_notices_kind_valid;
ALTER TABLE billing.queued_notices ADD CONSTRAINT queued_notices_kind_valid
  CHECK (kind IN ('invoice_issued', 'due_soon', 'invoice_cancelled', 'restricted', 'restored'));

INSERT INTO jobs.event_types (name, schema_version, scope, owner_module, payload_spec) VALUES
  ('billing.invoice.cancelled', 1, 'tenant', 'billing', '{}');

CREATE OR REPLACE FUNCTION billing.queue_next_notice()
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_today date := util.wat_date();
  v_kind text;
  v_merchant uuid;
  v_subject uuid;
  v_event text;
  v_ref text;
BEGIN
  SELECT f.kind, f.merchant_id, f.subject_id INTO v_kind, v_merchant, v_subject
    FROM (
      SELECT 'invoice_issued' AS kind, i.merchant_id, i.id AS subject_id, i.created_at AS happened_at
        FROM billing.invoices i
       WHERE i.status = 'issued' AND i.billing_on >= v_today - 7
      UNION ALL
      SELECT 'due_soon', i.merchant_id, i.id, i.created_at
        FROM billing.invoices i
       WHERE i.status = 'issued' AND i.billing_on BETWEEN v_today - 7 AND v_today - 5
      UNION ALL
      SELECT 'invoice_cancelled', x.merchant_id, x.invoice_id, x.decided_at
        FROM billing.invoice_cancellations x
       WHERE x.status = 'confirmed'
         AND EXISTS (SELECT 1 FROM billing.queued_notices told
                      WHERE told.kind = 'invoice_issued' AND told.subject_id = x.invoice_id)
      UNION ALL
      SELECT CASE WHEN c.restricted THEN 'restricted' ELSE 'restored' END, c.merchant_id, c.id, c.changed_at
        FROM billing.standing_changes c
    ) f
   WHERE NOT EXISTS (SELECT 1 FROM billing.queued_notices n WHERE n.kind = f.kind AND n.subject_id = f.subject_id)
   ORDER BY f.happened_at, f.subject_id, f.kind DESC
   LIMIT 1;
  IF v_kind IS NULL THEN
    RETURN 0;
  END IF;
  v_event := CASE v_kind
               WHEN 'invoice_issued' THEN 'billing.invoice.issued'
               WHEN 'due_soon' THEN 'billing.invoice.due_soon'
               WHEN 'invoice_cancelled' THEN 'billing.invoice.cancelled'
               WHEN 'restricted' THEN 'billing.subscription.restricted'
               ELSE 'billing.subscription.restored'
             END;
  v_ref := 'billing:' || v_kind || ':' || v_subject;
  PERFORM jobs.enqueue_event(v_event, 1, v_merchant, v_ref, 1, v_ref, v_today, '{}'::jsonb);
  INSERT INTO billing.queued_notices (merchant_id, kind, subject_id) VALUES (v_merchant, v_kind, v_subject);
  RETURN 1;
END
$fn$;
