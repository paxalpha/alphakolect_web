-- P10: the notice sweep, as it was, with the payments, the coming charge and price changes. Still one event a call.
-- Forward-only.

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
      UNION ALL
      SELECT 'payment_submitted', p.merchant_id, p.id, p.submitted_at
        FROM billing.payments p
       WHERE p.status = 'pending'
      UNION ALL
      SELECT CASE p.status WHEN 'confirmed' THEN 'payment_confirmed' ELSE 'payment_rejected' END, p.merchant_id, p.id,
             p.decided_at
        FROM billing.payments p
       WHERE p.status IN ('confirmed', 'rejected')
      UNION ALL
      -- once for each date: the subject names both
      SELECT 'charge_coming', s.merchant_id, md5(s.id::text || ':' || s.next_invoice_on::text)::uuid, s.updated_at
        FROM billing.subscriptions s
       WHERE s.status <> 'cancelled' AND s.next_invoice_on BETWEEN v_today + 1 AND v_today + 7
         -- a deactivated business is not billed, so it is told of no charge; reactivated in time, it is told then
         AND EXISTS (SELECT 1 FROM tenancy.merchants m WHERE m.id = s.merchant_id AND m.status <> 'deactivated')
      UNION ALL
      SELECT 'price_changed', c.merchant_id, c.id, c.set_at
        FROM billing.custom_prices c
      UNION ALL
      -- a band's price, to each business that had subscribed when it was set
      SELECT 'price_changed', s.merchant_id, md5(p.id::text || ':' || s.id::text)::uuid, p.created_at
        FROM billing.plans p
        JOIN billing.subscriptions s ON p.created_at > s.created_at AND s.status <> 'cancelled'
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
                 WHEN 'payment_submitted' THEN 'billing.payment.submitted'
                 WHEN 'payment_confirmed' THEN 'billing.payment.confirmed'
                 WHEN 'payment_rejected' THEN 'billing.payment.rejected'
                 WHEN 'charge_coming' THEN 'billing.charge.coming'
                 WHEN 'price_changed' THEN 'billing.price.changed'
                 ELSE 'billing.subscription.restored'
               END;
    v_ref := 'billing:' || v_kind || ':' || v_subject;
    SELECT e.event_id INTO v_event_id
      -- the team's notice is a platform event: it names no business
      FROM jobs.enqueue_event(v_event, 1, CASE WHEN v_kind <> 'payment_submitted' THEN v_merchant END, v_ref, 1, v_ref,
                              v_today, '{}'::jsonb) e;
    INSERT INTO billing.queued_notices (merchant_id, kind, subject_id, event_id)
    VALUES (v_merchant, v_kind, v_subject, v_event_id);
    RETURN 1;
  END IF;
  -- nothing left to queue: keep any notice the relay has given up on
  RETURN billing.record_failure_locked();
END
$fn$;
