-- P10 slice 1: billing by hand — prices, a business's subscription, and its invoices
-- (docs/architecture/P10_IMPLEMENTATION_PLAN.md on the P10 branch; the owner's answers of 2026-11-11 and 2026-11-13).
--
-- - billing.plans (BR-10.1, 10.2, 12.2; Q8): the price of a band of agents from a date. A new price is a new row with a
--   later date, never an edit; an invoice keeps the amount it was issued with.
-- - billing.subscriptions: one for a business. Its trial is 90 days from the day it confirmed its email (BR-2.5 and its
--   note; Q1); a business with 21 or more agents pays the custom price set for it (Q9).
-- - billing.invoices: one for a business and billing date, so issuing is idempotent. Billing posts NO journal entry:
--   accounting for subscriptions is not authorised, and this schema has no link to the ledger.
-- Forward-only; earlier migrations untouched; safe on a database that already holds data (new tables only).

GRANT USAGE ON SCHEMA billing TO alphakolect_app, alphakolect_readonly;

CREATE TABLE billing.plans (
  id             uuid NOT NULL DEFAULT util.uuid_v7(),
  min_agents     integer NOT NULL,
  max_agents     integer NOT NULL,
  price_minor    bigint NOT NULL,
  effective_from date NOT NULL,
  created_at     timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT plans_pkey PRIMARY KEY (id),
  CONSTRAINT plans_band_valid CHECK (min_agents >= 1 AND max_agents BETWEEN min_agents AND 20),
  CONSTRAINT plans_price_positive CHECK (price_minor > 0),
  CONSTRAINT plans_band_date_key UNIQUE (min_agents, effective_from),
  -- No two bands from the same start date share an agent count (ranges alone, so no extension is needed).
  CONSTRAINT plans_band_overlap EXCLUDE USING gist (
    daterange(effective_from, effective_from, '[]') WITH &&,
    int4range(min_agents, max_agents, '[]') WITH &&)
);

-- BR-10.1: the bands and prices, in kobo.
INSERT INTO billing.plans (min_agents, max_agents, price_minor, effective_from) VALUES
  (1, 3, 500000, DATE '2026-01-01'),
  (4, 6, 1000000, DATE '2026-01-01'),
  (7, 10, 1500000, DATE '2026-01-01'),
  (11, 20, 4000000, DATE '2026-01-01');

CREATE TABLE billing.subscriptions (
  id                 uuid NOT NULL DEFAULT util.uuid_v7(),
  merchant_id        uuid NOT NULL,
  status             text NOT NULL,
  trial_ends_on      date NOT NULL,
  anchor_day         integer NOT NULL,
  next_invoice_on    date NOT NULL,
  created_at         timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at         timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT subscriptions_pkey PRIMARY KEY (id),
  CONSTRAINT subscriptions_status_valid CHECK (status IN ('trial', 'active', 'suspended', 'cancelled')),
  CONSTRAINT subscriptions_anchor_valid CHECK (anchor_day BETWEEN 1 AND 31),
  CONSTRAINT subscriptions_merchant_key UNIQUE (merchant_id),
  CONSTRAINT subscriptions_merchant_id_id_key UNIQUE (merchant_id, id),
  CONSTRAINT subscriptions_merchant_fkey FOREIGN KEY (merchant_id)
    REFERENCES tenancy.merchants (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX subscriptions_due_idx ON billing.subscriptions (next_invoice_on);
CREATE INDEX subscriptions_created_idx ON billing.subscriptions (created_at, id);

CREATE TABLE billing.invoices (
  id              uuid NOT NULL DEFAULT util.uuid_v7(),
  merchant_id     uuid NOT NULL,
  subscription_id uuid NOT NULL,
  billing_on      date NOT NULL,
  period_end      date NOT NULL,
  agents_counted  integer NOT NULL,
  amount_minor    bigint NOT NULL,
  status          text NOT NULL DEFAULT 'issued',
  created_at      timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT invoices_pkey PRIMARY KEY (id),
  CONSTRAINT invoices_status_valid CHECK (status IN ('issued', 'paid', 'void')),
  CONSTRAINT invoices_amount_positive CHECK (amount_minor > 0),
  CONSTRAINT invoices_period_valid CHECK (period_end >= billing_on AND agents_counted >= 0),
  CONSTRAINT invoices_merchant_id_id_key UNIQUE (merchant_id, id),
  CONSTRAINT invoices_date_key UNIQUE (subscription_id, billing_on),
  CONSTRAINT invoices_subscription_fkey FOREIGN KEY (merchant_id, subscription_id)
    REFERENCES billing.subscriptions (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX invoices_created_idx ON billing.invoices (created_at, id);
CREATE INDEX invoices_merchant_created_idx ON billing.invoices (merchant_id, created_at, id);

-- What billing was decided from is never rewritten: history is appended to, and nothing else.
CREATE FUNCTION billing.protect_history() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  RAISE EXCEPTION 'billing: history is append-only' USING ERRCODE = 'restrict_violation';
END
$fn$;
REVOKE ALL ON FUNCTION billing.protect_history() FROM PUBLIC;

CREATE TRIGGER custom_prices_protect BEFORE UPDATE OR DELETE ON billing.custom_prices
  FOR EACH ROW EXECUTE FUNCTION billing.protect_history();

-- Q9, F3: the price set for a business with 21 or more agents, each with the time it was set. A billing date takes the
-- latest one set before the moment that date is decided.
CREATE TABLE billing.custom_prices (
  id              uuid NOT NULL DEFAULT util.uuid_v7(),
  merchant_id     uuid NOT NULL,
  subscription_id uuid NOT NULL,
  price_minor     bigint NOT NULL,
  set_at          timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT custom_prices_pkey PRIMARY KEY (id),
  CONSTRAINT custom_prices_positive CHECK (price_minor > 0),
  CONSTRAINT custom_prices_subscription_fkey FOREIGN KEY (merchant_id, subscription_id)
    REFERENCES billing.subscriptions (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX custom_prices_subscription_idx ON billing.custom_prices (subscription_id, set_at);

-- What an invoice says does not change once issued, and no invoice is deleted (BR-11.1): only its status moves.
CREATE FUNCTION billing.protect_invoice() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'billing: invoices are never deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.id, NEW.merchant_id, NEW.subscription_id, NEW.billing_on, NEW.period_end, NEW.agents_counted,
      NEW.amount_minor, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.merchant_id, OLD.subscription_id, OLD.billing_on, OLD.period_end, OLD.agents_counted,
      OLD.amount_minor, OLD.created_at) THEN
    RAISE EXCEPTION 'billing: an issued invoice does not change' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION billing.protect_invoice() FROM PUBLIC;
CREATE TRIGGER invoices_protect BEFORE UPDATE OR DELETE ON billing.invoices
  FOR EACH ROW EXECUTE FUNCTION billing.protect_invoice();

-- One row for a subscription and billing date: the invoice it gave, or why it gave none. Written once.
CREATE TABLE billing.periods (
  id              uuid NOT NULL DEFAULT util.uuid_v7(),
  merchant_id     uuid NOT NULL,
  subscription_id uuid NOT NULL,
  billing_on      date NOT NULL,
  outcome         text NOT NULL,
  reason          text,
  invoice_id      uuid,
  decided_as_of   timestamptz(6) NOT NULL,
  created_at      timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT periods_pkey PRIMARY KEY (id),
  CONSTRAINT periods_outcome_valid CHECK (
    (outcome = 'invoiced' AND invoice_id IS NOT NULL AND reason IS NULL)
    OR (outcome = 'unbilled' AND invoice_id IS NULL AND reason IS NOT NULL
        AND reason IN ('deactivated', 'awaiting_price'))),
  CONSTRAINT periods_date_key UNIQUE (subscription_id, billing_on),
  CONSTRAINT periods_subscription_fkey FOREIGN KEY (merchant_id, subscription_id)
    REFERENCES billing.subscriptions (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT periods_invoice_fkey FOREIGN KEY (merchant_id, invoice_id)
    REFERENCES billing.invoices (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX periods_created_idx ON billing.periods (created_at, id);
CREATE TRIGGER periods_protect BEFORE UPDATE OR DELETE ON billing.periods
  FOR EACH ROW EXECUTE FUNCTION billing.protect_history();

-- G1: every deactivation and reactivation with its time, written by the lifecycle function in the same transaction.
-- tenancy.merchants keeps only the latest one. A business with no row at or before a moment was not deactivated then:
-- no billing date is earlier than the day its subscription started, which is after this migration.
CREATE TABLE billing.lifecycle_history (
  id          uuid NOT NULL DEFAULT util.uuid_v7(),
  merchant_id uuid NOT NULL,
  deactivated boolean NOT NULL,
  changed_at  timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT lifecycle_history_pkey PRIMARY KEY (id),
  CONSTRAINT lifecycle_history_merchant_fkey FOREIGN KEY (merchant_id)
    REFERENCES tenancy.merchants (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX lifecycle_history_merchant_idx ON billing.lifecycle_history (merchant_id, changed_at);
CREATE TRIGGER lifecycle_history_protect BEFORE UPDATE OR DELETE ON billing.lifecycle_history
  FOR EACH ROW EXECUTE FUNCTION billing.protect_history();
-- Businesses that are deactivated when this runs.
INSERT INTO billing.lifecycle_history (merchant_id, deactivated, changed_at)
SELECT m.id, true, coalesce(m.deactivated_at, CURRENT_TIMESTAMP) FROM tenancy.merchants m WHERE m.status = 'deactivated';

-- Row-level security on the tenant tables; the app holds no privilege on any billing table.
ALTER TABLE billing.subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.lifecycle_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.custom_prices ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.periods ENABLE ROW LEVEL SECURITY;
CREATE POLICY subscriptions_app_own_tenant ON billing.subscriptions TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
CREATE POLICY invoices_app_own_tenant ON billing.invoices TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
CREATE POLICY lifecycle_history_app_own_tenant ON billing.lifecycle_history TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
CREATE POLICY lifecycle_history_readonly_all ON billing.lifecycle_history FOR SELECT TO alphakolect_readonly USING (true);
CREATE POLICY custom_prices_app_own_tenant ON billing.custom_prices TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
CREATE POLICY custom_prices_readonly_all ON billing.custom_prices FOR SELECT TO alphakolect_readonly USING (true);
CREATE POLICY periods_app_own_tenant ON billing.periods TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
CREATE POLICY periods_readonly_all ON billing.periods FOR SELECT TO alphakolect_readonly USING (true);
CREATE POLICY subscriptions_readonly_all ON billing.subscriptions FOR SELECT TO alphakolect_readonly USING (true);
CREATE POLICY invoices_readonly_all ON billing.invoices FOR SELECT TO alphakolect_readonly USING (true);
REVOKE ALL ON billing.plans, billing.subscriptions, billing.invoices, billing.lifecycle_history,
  billing.custom_prices,
  billing.periods FROM alphakolect_app;
GRANT SELECT ON billing.plans, billing.subscriptions, billing.invoices, billing.lifecycle_history,
  billing.custom_prices,
  billing.periods TO alphakolect_readonly;
