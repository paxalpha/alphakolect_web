-- P10 slice 4 (review 77.1): what became of an invoice's notice, kept apart from what was queued. One row for an invoice
-- once the relay has processed its notice: shown to an owner in the app (not that they read it), and when, shown to nobody, or failed for good. Kept here because the outbox deletes its rows
-- after 30 days. Never changed or deleted. Forward-only.

-- The event a queued notice became, to find what the relay did with it.
ALTER TABLE billing.queued_notices ADD COLUMN event_id uuid;
CREATE INDEX queued_notices_event_idx ON billing.queued_notices (event_id);

CREATE TABLE billing.notice_deliveries (
  id           uuid NOT NULL DEFAULT util.uuid_v7(),
  merchant_id  uuid NOT NULL,
  invoice_id   uuid NOT NULL,
  outcome      text NOT NULL,
  shown_at timestamptz(6),
  recorded_at  timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT notice_deliveries_pkey PRIMARY KEY (id),
  CONSTRAINT notice_deliveries_merchant_id_id_key UNIQUE (merchant_id, id),
  CONSTRAINT notice_deliveries_invoice_key UNIQUE (invoice_id),
  CONSTRAINT notice_deliveries_outcome_valid CHECK (outcome IN ('shown', 'nobody', 'failed')),
  CONSTRAINT notice_deliveries_when CHECK ((outcome = 'shown') = (shown_at IS NOT NULL)),
  CONSTRAINT notice_deliveries_invoice_fkey FOREIGN KEY (merchant_id, invoice_id)
    REFERENCES billing.invoices (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE TRIGGER notice_deliveries_protect BEFORE UPDATE OR DELETE ON billing.notice_deliveries
  FOR EACH ROW EXECUTE FUNCTION billing.protect_history();

ALTER TABLE billing.notice_deliveries ENABLE ROW LEVEL SECURITY;
CREATE POLICY notice_deliveries_app_own_tenant ON billing.notice_deliveries TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
CREATE POLICY notice_deliveries_readonly_all ON billing.notice_deliveries FOR SELECT TO alphakolect_readonly
  USING (true);
REVOKE ALL ON billing.notice_deliveries FROM alphakolect_app;
GRANT SELECT ON billing.notice_deliveries TO alphakolect_readonly;

-- The last day to pay an invoice: the seventh day after the later of its billing date and the day its notice was shown to an
-- owner, West Africa Time. Null until a notice has reached one: until then the business is not restricted for it.
CREATE FUNCTION billing.last_day_to_pay(p_invoice_id uuid) RETURNS date
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT greatest(i.billing_on, util.wat_date(d.shown_at)) + 7
    FROM billing.invoices i
    JOIN billing.notice_deliveries d ON d.invoice_id = i.id AND d.outcome = 'shown'
   WHERE i.id = p_invoice_id;
$fn$;
REVOKE ALL ON FUNCTION billing.last_day_to_pay(uuid) FROM PUBLIC;

-- What the team is shown about an invoice's notice: 'shown' to an owner, 'nobody' could be given it, 'failed', or 'waiting'.
CREATE FUNCTION billing.notice_state(p_invoice_id uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT coalesce(
           (SELECT d.outcome FROM billing.notice_deliveries d WHERE d.invoice_id = i.id),
           CASE WHEN NOT EXISTS (SELECT 1 FROM billing.queued_notices q
                                  WHERE q.kind = 'invoice_issued' AND q.subject_id = i.id)
                 AND NOT EXISTS (SELECT 1 FROM tenancy.merchant_memberships mm
                                  WHERE mm.merchant_id = i.merchant_id AND mm.kind = 'owner' AND mm.status = 'active')
                THEN 'nobody' ELSE 'waiting' END)
    FROM billing.invoices i WHERE i.id = p_invoice_id;
$fn$;
REVOKE ALL ON FUNCTION billing.notice_state(uuid) FROM PUBLIC;

-- Called by the relay's dispatch once it has written the notifications, in its transaction: keeps what became of an
-- invoice's notice. The first answer stays.
CREATE FUNCTION billing.record_notice_shown_locked(p_event_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  INSERT INTO billing.notice_deliveries (merchant_id, invoice_id, outcome, shown_at)
  SELECT q.merchant_id, q.subject_id, CASE WHEN n.shown_at IS NULL THEN 'nobody' ELSE 'shown' END, n.shown_at
    FROM billing.queued_notices q
   CROSS JOIN LATERAL (SELECT min(x.created_at) AS shown_at
                         FROM notifications.notifications x
                         JOIN tenancy.merchant_memberships mm
                           ON mm.merchant_id = x.merchant_id AND mm.identity_id = x.identity_id AND mm.kind = 'owner'
                        WHERE x.event_id = q.event_id AND x.merchant_id = q.merchant_id) n
   WHERE q.event_id = p_event_id AND q.kind = 'invoice_issued'
  ON CONFLICT (invoice_id) DO NOTHING;
END
$fn$;
REVOKE ALL ON FUNCTION billing.record_notice_shown_locked(uuid) FROM PUBLIC;

-- A notice the relay gave up on: kept by the sweep, before the outbox deletes the event.
CREATE FUNCTION billing.record_failure_locked() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_merchant uuid;
  v_invoice uuid;
BEGIN
  SELECT q.merchant_id, q.subject_id INTO v_merchant, v_invoice
    FROM billing.queued_notices q
    JOIN jobs.outbox_events o ON o.id = q.event_id AND o.state = 'dead'
   WHERE q.kind = 'invoice_issued'
     AND NOT EXISTS (SELECT 1 FROM billing.notice_deliveries kept WHERE kept.invoice_id = q.subject_id)
   ORDER BY q.queued_at, q.id
   LIMIT 1;
  IF v_invoice IS NULL THEN
    RETURN 0;
  END IF;
  INSERT INTO billing.notice_deliveries (merchant_id, invoice_id, outcome)
  VALUES (v_merchant, v_invoice, 'failed');
  RETURN 1;
END
$fn$;
REVOKE ALL ON FUNCTION billing.record_failure_locked() FROM PUBLIC;
