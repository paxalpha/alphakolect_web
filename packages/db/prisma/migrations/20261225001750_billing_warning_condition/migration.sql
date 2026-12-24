-- P10 slice 4 (review 77.1): seven days' notice is a condition of restriction, not a courtesy. A business is restricted
-- only when an unpaid invoice is seven full days past its billing date and its owner was given notice of it at least
-- seven full days ago. The sweep tells of every issued invoice, however old, times its reminder from the real last
-- day, and keeps a notice that failed for good. billing.last_day_to_pay alone decides the day, for the restriction, the reminder and the screens. Each function is
-- as it was, with that changed. Forward-only.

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
  v_event_id uuid;
BEGIN
  SELECT f.kind, f.merchant_id, f.subject_id INTO v_kind, v_merchant, v_subject
    FROM (
      SELECT 'invoice_issued' AS kind, i.merchant_id, i.id AS subject_id, i.created_at AS happened_at
        FROM billing.invoices i
       WHERE i.status = 'issued'
         -- however old: an invoice is never past its last day before its owner has been told of it
         AND EXISTS (SELECT 1 FROM tenancy.merchant_memberships mm
                      WHERE mm.merchant_id = i.merchant_id AND mm.kind = 'owner' AND mm.status = 'active')
      UNION ALL
      SELECT 'due_soon', i.merchant_id, i.id, i.created_at
        FROM billing.invoices i
       WHERE i.status = 'issued' AND billing.last_day_to_pay(i.id) BETWEEN v_today AND v_today + 2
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
  IF v_kind IS NOT NULL THEN
    v_event := CASE v_kind
                 WHEN 'invoice_issued' THEN 'billing.invoice.issued'
                 WHEN 'due_soon' THEN 'billing.invoice.due_soon'
                 WHEN 'invoice_cancelled' THEN 'billing.invoice.cancelled'
                 WHEN 'restricted' THEN 'billing.subscription.restricted'
                 ELSE 'billing.subscription.restored'
               END;
    v_ref := 'billing:' || v_kind || ':' || v_subject;
    SELECT e.event_id INTO v_event_id
      FROM jobs.enqueue_event(v_event, 1, v_merchant, v_ref, 1, v_ref, v_today, '{}'::jsonb) e;
    INSERT INTO billing.queued_notices (merchant_id, kind, subject_id, event_id)
    VALUES (v_merchant, v_kind, v_subject, v_event_id);
    RETURN 1;
  END IF;
  -- nothing left to queue: keep any notice the relay has given up on
  RETURN billing.record_failure_locked();
END
$fn$;

CREATE OR REPLACE FUNCTION billing.restrict_overdue(p_batch integer)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_today date := util.wat_date();
  v_held uuid[];
  v_sub record;
  v_count integer := 0;
BEGIN
  IF p_batch IS NULL OR p_batch < 1 OR p_batch > 5000 THEN
    RAISE EXCEPTION 'JOBS_TASK_REJECTED: the batch is 1 to 5000' USING ERRCODE = 'check_violation';
  END IF;
  -- Held first, passing over any a payment command holds: nothing is waited for, and those come next time.
  v_held := ARRAY(
    SELECT s.id FROM billing.subscriptions s
     WHERE s.status IN ('trial', 'active')
       AND EXISTS (SELECT 1 FROM billing.invoices i
                    WHERE i.merchant_id = s.merchant_id AND i.status = 'issued'
                      AND billing.last_day_to_pay(i.id) < v_today)
     ORDER BY s.id
     LIMIT p_batch
       FOR NO KEY UPDATE SKIP LOCKED);
  -- Read again now they are held: a confirmation that committed meanwhile is seen here.
  FOR v_sub IN
    SELECT s.id, s.merchant_id, o.id AS invoice_id, o.billing_on
      FROM billing.subscriptions s
     CROSS JOIN LATERAL (SELECT i.id, i.billing_on FROM billing.invoices i
                          WHERE i.merchant_id = s.merchant_id AND i.status = 'issued'
                            AND billing.last_day_to_pay(i.id) < v_today
                          ORDER BY i.billing_on, i.id LIMIT 1) o
     WHERE s.id = ANY (v_held)
     ORDER BY s.id
  LOOP
    UPDATE billing.subscriptions SET status = 'suspended', updated_at = now() WHERE id = v_sub.id;
    INSERT INTO billing.standing_changes (merchant_id, subscription_id, restricted, invoice_id, made_by)
    VALUES (v_sub.merchant_id, v_sub.id, true, v_sub.invoice_id, 'schedule');
    INSERT INTO audit.audit_events (merchant_id, action, target_type, target_id, outcome, summary)
    VALUES (v_sub.merchant_id, 'billing.restricted', 'billing_invoice', v_sub.invoice_id::text, 'success',
            jsonb_build_object('billingOn', v_sub.billing_on::text));
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END
$fn$;
