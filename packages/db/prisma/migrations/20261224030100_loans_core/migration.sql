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

-- An application keeps the product's terms as they were when it was made: a later change to the product never touches
-- it. The interest and the total are worked out then, in whole kobo.
CREATE TABLE loans.applications (
  id                        uuid NOT NULL DEFAULT util.uuid_v7(),
  merchant_id               uuid NOT NULL,
  customer_id               uuid NOT NULL,
  product_id                uuid NOT NULL,
  product_name              text NOT NULL,
  interest_rate_bp          integer NOT NULL,
  frequency                 text NOT NULL,
  installments              integer NOT NULL,
  charge_minor              bigint NOT NULL,
  principal_minor           bigint NOT NULL,
  interest_minor            bigint NOT NULL,
  total_minor               bigint NOT NULL,
  purpose                   text,
  status                    text NOT NULL DEFAULT 'submitted',
  submitted_by_membership_id uuid NOT NULL,
  decided_by_membership_id  uuid,
  decided_at                timestamptz(6),
  decision_reason           text,
  idem_key                  text NOT NULL,
  created_at                timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT applications_pkey PRIMARY KEY (id),
  CONSTRAINT applications_merchant_id_id_key UNIQUE (merchant_id, id),
  -- A retried submission records once: the member's key is unique per member.
  CONSTRAINT applications_actor_key UNIQUE (merchant_id, submitted_by_membership_id, idem_key),
  CONSTRAINT applications_merchant_fkey FOREIGN KEY (merchant_id) REFERENCES tenancy.merchants (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT applications_customer_fkey FOREIGN KEY (merchant_id, customer_id)
    REFERENCES customers.customers (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT applications_product_fkey FOREIGN KEY (merchant_id, product_id)
    REFERENCES loans.products (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT applications_submitted_by_fkey FOREIGN KEY (merchant_id, submitted_by_membership_id)
    REFERENCES tenancy.merchant_memberships (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT applications_decided_by_fkey FOREIGN KEY (merchant_id, decided_by_membership_id)
    REFERENCES tenancy.merchant_memberships (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  -- Two constraints: PostgreSQL rewrites a BETWEEN chained with AND on restore, and the restored schema would differ.
  CONSTRAINT applications_principal_valid CHECK (principal_minor BETWEEN 1 AND 10000000000000),
  CONSTRAINT applications_total_valid CHECK (interest_minor >= 0 AND total_minor = principal_minor + interest_minor),
  CONSTRAINT applications_status_valid CHECK (status IN ('submitted', 'approved', 'rejected', 'cancelled')),
  CONSTRAINT applications_decision_consistent CHECK ((status = 'submitted') = (decided_at IS NULL)),
  -- Every decision says why.
  CONSTRAINT applications_reason_given CHECK ((status = 'submitted') = (decision_reason IS NULL)),
  -- Nobody approves or rejects what they submitted.
  CONSTRAINT applications_other_person CHECK (
    status NOT IN ('approved', 'rejected') OR decided_by_membership_id IS DISTINCT FROM submitted_by_membership_id),
  CONSTRAINT applications_purpose_valid CHECK (purpose IS NULL OR char_length(purpose) BETWEEN 1 AND 300),
  CONSTRAINT applications_reason_valid CHECK (decision_reason IS NULL OR char_length(decision_reason) BETWEEN 1 AND 300),
  CONSTRAINT applications_key_valid CHECK (idem_key ~ '^[\x21-\x7e]{1,255}$')
);
-- One application waiting per customer.
CREATE UNIQUE INDEX applications_one_waiting ON loans.applications (customer_id) WHERE status = 'submitted';
CREATE INDEX applications_merchant_created_idx ON loans.applications (merchant_id, created_at, id);
CREATE INDEX applications_customer_idx ON loans.applications (customer_id, created_at, id);

ALTER TABLE loans.applications ENABLE ROW LEVEL SECURITY;
CREATE POLICY applications_app_own_tenant ON loans.applications TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
CREATE POLICY applications_readonly_all ON loans.applications FOR SELECT TO alphakolect_readonly USING (true);
REVOKE ALL ON loans.applications FROM alphakolect_app;
GRANT SELECT ON loans.applications TO alphakolect_readonly;

-- The repayment schedule of an application: whole kobo, the parts adding up to the principal and the interest. Due
-- dates are not stored: they follow from the day the money is handed over, which is not part of this slice.
CREATE TABLE loans.application_installments (
  merchant_id     uuid NOT NULL,
  application_id  uuid NOT NULL,
  number          integer NOT NULL,
  principal_minor bigint NOT NULL,
  interest_minor  bigint NOT NULL,
  amount_minor    bigint NOT NULL,
  CONSTRAINT application_installments_pkey PRIMARY KEY (merchant_id, application_id, number),
  CONSTRAINT application_installments_merchant_fkey FOREIGN KEY (merchant_id) REFERENCES tenancy.merchants (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT application_installments_application_fkey FOREIGN KEY (merchant_id, application_id)
    REFERENCES loans.applications (merchant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT application_installments_number_valid CHECK (number BETWEEN 1 AND 400),
  CONSTRAINT application_installments_parts_valid CHECK (
    principal_minor >= 0 AND interest_minor >= 0 AND amount_minor = principal_minor + interest_minor)
);

ALTER TABLE loans.application_installments ENABLE ROW LEVEL SECURITY;
CREATE POLICY application_installments_app_own_tenant ON loans.application_installments TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
CREATE POLICY application_installments_readonly_all ON loans.application_installments FOR SELECT TO alphakolect_readonly USING (true);
REVOKE ALL ON loans.application_installments FROM alphakolect_app;
GRANT SELECT ON loans.application_installments TO alphakolect_readonly;
