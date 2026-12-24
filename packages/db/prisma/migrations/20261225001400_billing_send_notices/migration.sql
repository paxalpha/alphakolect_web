-- P10 slice 4: queue the next thing a business's owner has not been told, one a call. It reads what already happened
-- (invoices issued, restrictions and restorations kept in billing.standing_changes), so the functions that make those
-- things happen are untouched and nothing is lost while the scheduler or the relay is down. The outbox allows one new
-- subject a transaction without breaking the lock order, hence one a call; the jobs worker calls until none is left.
--
-- An invoice is payable through the seventh day after its billing date. The owner asked for seven days' notice of the
-- amount (Q7): paid by hand, that is the notice at issue, and a reminder in the last two days. Forward-only.

CREATE FUNCTION billing.queue_next_notice()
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
               WHEN 'restricted' THEN 'billing.subscription.restricted'
               ELSE 'billing.subscription.restored'
             END;
  v_ref := 'billing:' || v_kind || ':' || v_subject;
  PERFORM jobs.enqueue_event(v_event, 1, v_merchant, v_ref, 1, v_ref, v_today, '{}'::jsonb);
  INSERT INTO billing.queued_notices (merchant_id, kind, subject_id) VALUES (v_merchant, v_kind, v_subject);
  RETURN 1;
END
$fn$;
REVOKE ALL ON FUNCTION billing.queue_next_notice() FROM PUBLIC;
