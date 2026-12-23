-- P11 loans, first slice: products, applications and their repayment schedules. No money moves: nothing here posts to
-- the ledger or holds a balance (docs: the loan accounting contract in this pull request).
-- Every table is reached only through definer functions (B1): RLS and an app policy, no app privilege.
-- Forward-only; earlier migrations untouched.

GRANT USAGE ON SCHEMA loans TO alphakolect_app, alphakolect_readonly;

CREATE TABLE loans.products (
  id                       uuid NOT NULL DEFAULT util.uuid_v7(),
  merchant_id              uuid NOT NULL,
  name                     text NOT NULL,
  interest_rate_bp         integer NOT NULL,
  frequency                text NOT NULL,
  installments             integer NOT NULL,
  charge_minor             bigint NOT NULL DEFAULT 0,
  min_principal_minor      bigint NOT NULL,
  max_principal_minor      bigint NOT NULL,
  status                   text NOT NULL DEFAULT 'active',
  created_by_membership_id uuid,
  created_at               timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at               timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  archived_at              timestamptz(6),
  CONSTRAINT products_pkey PRIMARY KEY (id),
  CONSTRAINT products_merchant_id_id_key UNIQUE (merchant_id, id),
  CONSTRAINT products_merchant_fkey FOREIGN KEY (merchant_id) REFERENCES tenancy.merchants (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT products_created_by_fkey FOREIGN KEY (merchant_id, created_by_membership_id)
    REFERENCES tenancy.merchant_memberships (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT products_name_valid CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 80),
  -- Flat interest for the whole loan, in basis points of the amount borrowed (owner Q2).
  CONSTRAINT products_rate_valid CHECK (interest_rate_bp BETWEEN 0 AND 100000),
  CONSTRAINT products_frequency_valid CHECK (frequency IN ('daily', 'weekly', 'monthly')),
  CONSTRAINT products_installments_valid CHECK (installments BETWEEN 1 AND 400),
  CONSTRAINT products_charge_valid CHECK (charge_minor BETWEEN 0 AND 10000000000000),
  -- At least one kobo per instalment, so no instalment's principal is empty.
  CONSTRAINT products_limits_valid CHECK (
    min_principal_minor >= installments AND min_principal_minor <= max_principal_minor
    AND max_principal_minor <= 10000000000000),
  CONSTRAINT products_status_valid CHECK (status IN ('active', 'archived')),
  CONSTRAINT products_archived_consistent CHECK ((status = 'archived') = (archived_at IS NOT NULL))
);
CREATE UNIQUE INDEX products_one_active_name ON loans.products (merchant_id, lower(name)) WHERE status = 'active';
CREATE INDEX products_merchant_created_idx ON loans.products (merchant_id, created_at, id);

ALTER TABLE loans.products ENABLE ROW LEVEL SECURITY;
CREATE POLICY products_app_own_tenant ON loans.products TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
CREATE POLICY products_readonly_all ON loans.products FOR SELECT TO alphakolect_readonly USING (true);
REVOKE ALL ON loans.products FROM alphakolect_app;
GRANT SELECT ON loans.products TO alphakolect_readonly;
