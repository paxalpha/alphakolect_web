-- P11 investments, first slice: products and applications with a preview of the return. No money moves: nothing here
-- takes money in or pays it out, posts to the ledger or holds a balance (docs: the investment accounting contract).
-- Every table is reached only through definer functions (B1): RLS and an app policy, no app privilege.
-- Forward-only; earlier migrations untouched.

GRANT USAGE ON SCHEMA investments TO alphakolect_app, alphakolect_readonly;

CREATE TABLE investments.products (
  id                       uuid NOT NULL DEFAULT util.uuid_v7(),
  merchant_id              uuid NOT NULL,
  name                     text NOT NULL,
  rate_bp                  integer NOT NULL,
  term_days                integer NOT NULL,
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
  -- A flat rate for the whole term, in basis points of the amount invested (owner Q11).
  CONSTRAINT products_rate_valid CHECK (rate_bp BETWEEN 0 AND 100000),
  CONSTRAINT products_term_valid CHECK (term_days BETWEEN 1 AND 3660),
  CONSTRAINT products_min_valid CHECK (min_principal_minor >= 1 AND min_principal_minor <= max_principal_minor),
  CONSTRAINT products_max_valid CHECK (max_principal_minor <= 10000000000000),
  CONSTRAINT products_status_valid CHECK (status IN ('active', 'archived')),
  CONSTRAINT products_archived_consistent CHECK ((status = 'archived') = (archived_at IS NOT NULL))
);
CREATE UNIQUE INDEX products_one_active_name ON investments.products (merchant_id, lower(name)) WHERE status = 'active';
CREATE INDEX products_merchant_created_idx ON investments.products (merchant_id, created_at, id);

ALTER TABLE investments.products ENABLE ROW LEVEL SECURITY;
CREATE POLICY products_app_own_tenant ON investments.products TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
CREATE POLICY products_readonly_all ON investments.products FOR SELECT TO alphakolect_readonly USING (true);
REVOKE ALL ON investments.products FROM alphakolect_app;
GRANT SELECT ON investments.products TO alphakolect_readonly;
