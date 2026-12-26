-- P10: a notice that failed, or reached nobody, can be sent again. Each sending is an attempt: the first is the queued
-- notice itself, each later one a row here, and what became of each is kept apart. The first shown still counts.
-- Forward-only.

CREATE TABLE billing.notice_resends (
  id                       uuid NOT NULL DEFAULT util.uuid_v7(),
  merchant_id              uuid NOT NULL,
  invoice_id               uuid NOT NULL,
  attempt                  integer NOT NULL,
  event_id                 uuid NOT NULL,
  requested_by_identity_id uuid NOT NULL,
  requested_at             timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT notice_resends_pkey PRIMARY KEY (id),
  CONSTRAINT notice_resends_merchant_id_id_key UNIQUE (merchant_id, id),
  CONSTRAINT notice_resends_attempt_key UNIQUE (invoice_id, attempt),
  CONSTRAINT notice_resends_attempt_valid CHECK (attempt >= 2),
  CONSTRAINT notice_resends_invoice_fkey FOREIGN KEY (merchant_id, invoice_id)
    REFERENCES billing.invoices (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX notice_resends_event_idx ON billing.notice_resends (event_id);
CREATE TRIGGER notice_resends_protect BEFORE UPDATE OR DELETE ON billing.notice_resends
  FOR EACH ROW EXECUTE FUNCTION billing.protect_history();

ALTER TABLE billing.notice_resends ENABLE ROW LEVEL SECURITY;
CREATE POLICY notice_resends_app_own_tenant ON billing.notice_resends TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
CREATE POLICY notice_resends_readonly_all ON billing.notice_resends FOR SELECT TO alphakolect_readonly
  USING (true);
REVOKE ALL ON billing.notice_resends FROM alphakolect_app;
GRANT SELECT ON billing.notice_resends TO alphakolect_readonly;

ALTER TABLE billing.notice_deliveries ADD COLUMN attempt integer NOT NULL DEFAULT 1;
ALTER TABLE billing.notice_deliveries DROP CONSTRAINT notice_deliveries_invoice_key;
ALTER TABLE billing.notice_deliveries ADD CONSTRAINT notice_deliveries_attempt_key UNIQUE (invoice_id, attempt);
CREATE UNIQUE INDEX notice_deliveries_shown_key ON billing.notice_deliveries (invoice_id) WHERE outcome = 'shown';

-- What the team is shown: what became of the latest attempt, or that it is still waiting.
CREATE OR REPLACE FUNCTION billing.notice_state(p_invoice_id uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT coalesce(
           (SELECT d.outcome FROM billing.notice_deliveries d
             WHERE d.invoice_id = i.id
               AND d.attempt = coalesce((SELECT max(r.attempt) FROM billing.notice_resends r
                                          WHERE r.invoice_id = i.id), 1)),
           CASE WHEN NOT EXISTS (SELECT 1 FROM billing.queued_notices q
                                  WHERE q.kind = 'invoice_issued' AND q.subject_id = i.id)
                 AND NOT EXISTS (SELECT 1 FROM tenancy.merchant_memberships mm
                                  WHERE mm.merchant_id = i.merchant_id AND mm.kind = 'owner' AND mm.status = 'active')
                THEN 'nobody' ELSE 'waiting' END)
    FROM billing.invoices i WHERE i.id = p_invoice_id;
$fn$;

CREATE OR REPLACE FUNCTION billing.record_notice_shown_locked(p_event_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  INSERT INTO billing.notice_deliveries (merchant_id, invoice_id, attempt, outcome, shown_at)
  SELECT a.merchant_id, a.invoice_id, a.attempt, CASE WHEN n.shown_at IS NULL THEN 'nobody' ELSE 'shown' END,
         n.shown_at
    FROM (SELECT q.merchant_id, q.subject_id AS invoice_id, 1 AS attempt, q.event_id
            FROM billing.queued_notices q
           WHERE q.kind = 'invoice_issued' AND q.event_id = p_event_id
          UNION ALL
          SELECT r.merchant_id, r.invoice_id, r.attempt, r.event_id
            FROM billing.notice_resends r
           WHERE r.event_id = p_event_id) a
   CROSS JOIN LATERAL (SELECT min(x.created_at) AS shown_at
                         FROM notifications.notifications x
                         JOIN tenancy.merchant_memberships mm
                           ON mm.merchant_id = x.merchant_id AND mm.identity_id = x.identity_id AND mm.kind = 'owner'
                        WHERE x.event_id = a.event_id AND x.merchant_id = a.merchant_id) n
  ON CONFLICT DO NOTHING;
END
$fn$;

CREATE OR REPLACE FUNCTION billing.record_failure_locked() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_merchant uuid;
  v_invoice uuid;
  v_attempt integer;
BEGIN
  SELECT a.merchant_id, a.invoice_id, a.attempt INTO v_merchant, v_invoice, v_attempt
    FROM (SELECT q.merchant_id, q.subject_id AS invoice_id, 1 AS attempt, q.event_id
            FROM billing.queued_notices q
           WHERE q.kind = 'invoice_issued'
          UNION ALL
          SELECT r.merchant_id, r.invoice_id, r.attempt, r.event_id FROM billing.notice_resends r) a
    JOIN jobs.outbox_events o ON o.id = a.event_id AND o.state = 'dead'
   WHERE NOT EXISTS (SELECT 1 FROM billing.notice_deliveries kept
                      WHERE kept.invoice_id = a.invoice_id AND kept.attempt = a.attempt)
   ORDER BY a.invoice_id, a.attempt
   LIMIT 1;
  IF v_invoice IS NULL THEN
    RETURN 0;
  END IF;
  INSERT INTO billing.notice_deliveries (merchant_id, invoice_id, attempt, outcome)
  VALUES (v_merchant, v_invoice, v_attempt, 'failed');
  RETURN 1;
END
$fn$;
