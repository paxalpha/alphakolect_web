-- P10: more that is told: a payment waiting (to the team), confirmed or rejected, the coming charge and a price change.
-- What happened before this is marked as told, so that none of it is announced. Forward-only.

INSERT INTO jobs.event_types (name, schema_version, scope, owner_module, payload_spec) VALUES
  ('billing.payment.submitted', 1, 'platform', 'billing', '{}'),
  ('billing.payment.confirmed', 1, 'tenant', 'billing', '{}'),
  ('billing.payment.rejected', 1, 'tenant', 'billing', '{}'),
  ('billing.charge.coming', 1, 'tenant', 'billing', '{}'),
  ('billing.price.changed', 1, 'tenant', 'billing', '{}');

ALTER TABLE billing.queued_notices DROP CONSTRAINT queued_notices_kind_valid;
ALTER TABLE billing.queued_notices ADD CONSTRAINT queued_notices_kind_valid CHECK (kind IN
  ('invoice_issued', 'due_soon', 'invoice_cancelled', 'restricted', 'restored',
   'payment_submitted', 'payment_confirmed', 'payment_rejected', 'charge_coming', 'price_changed'));

INSERT INTO billing.queued_notices (merchant_id, kind, subject_id)
SELECT p.merchant_id, CASE p.status WHEN 'pending' THEN 'payment_submitted' ELSE 'payment_' || p.status END, p.id
  FROM billing.payments p;
INSERT INTO billing.queued_notices (merchant_id, kind, subject_id)
SELECT c.merchant_id, 'price_changed', c.id FROM billing.custom_prices c;
INSERT INTO billing.queued_notices (merchant_id, kind, subject_id)
SELECT s.merchant_id, 'price_changed', md5(p.id::text || ':' || s.id::text)::uuid
  FROM billing.plans p JOIN billing.subscriptions s ON p.created_at > s.created_at;
