-- Loans and investments each sit behind a switch that the platform controls, off by default, so that an unfinished
-- product is never exposed. The switch is per business [D]: it is set by an operator (never by the API or by the
-- business), recorded with its reason, and it gates the product's permissions, so that every endpoint, database command
-- and screen that asks for one refuses a business without it, its owner included.
--
-- [D] A business never switched on holds nothing of the product. One switched off again takes on nothing new (products,
-- applications, approvals, disbursements, investments), and keeps what it needs to see through what already exists:
-- reading, repayments and settlement, withdrawals due, and corrections with a second person. Scheduled accrual and
-- maturity ask for no permission and never ask the switch. Forward-only.

CREATE TABLE tenancy.product_access (
  id          uuid NOT NULL DEFAULT util.uuid_v7(),
  merchant_id uuid NOT NULL,
  product     text NOT NULL,
  enabled     boolean NOT NULL,
  -- When it was first switched on: what was taken on then has to be seen through after a switch off.
  first_enabled_at timestamptz(6),
  updated_at  timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT product_access_pkey PRIMARY KEY (id),
  CONSTRAINT product_access_merchant_id_id_key UNIQUE (merchant_id, id),
  CONSTRAINT product_access_one_per_product UNIQUE (merchant_id, product),
  CONSTRAINT product_access_merchant_fkey FOREIGN KEY (merchant_id) REFERENCES tenancy.merchants (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT product_access_product_known CHECK (product IN ('loans', 'investments')),
  CONSTRAINT product_access_on_was_first_enabled CHECK (NOT enabled OR first_enabled_at IS NOT NULL)
);

ALTER TABLE tenancy.product_access ENABLE ROW LEVEL SECURITY;
CREATE POLICY product_access_app_own_tenant ON tenancy.product_access TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
CREATE POLICY product_access_readonly_all ON tenancy.product_access FOR SELECT TO alphakolect_readonly USING (true);
REVOKE ALL ON tenancy.product_access FROM alphakolect_app;
GRANT SELECT ON tenancy.product_access TO alphakolect_readonly;

INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('platform.product_access_set', 'success', 'atomic', 'A',
   '{"merchantId": {"type": "string", "max": 36}, "product": {"type": "string", "max": 16}, "enabled": {"type": "boolean"}, "reason": {"type": "string", "max": 500}, "by": {"type": "string", "max": 100}}');

-- Switch a product on or off for a business. Operator only. Outcomes: 'ok', 'invalid', 'not_found'. p_by is the name
-- the operator typed: it says who to ask, and is not proof of identity (the event has no authenticated actor).
CREATE FUNCTION tenancy.set_product_access(p_merchant_id uuid, p_product text, p_enabled boolean, p_reason text,
                                             p_by text)
 RETURNS TABLE(outcome text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_reason text := btrim(coalesce(p_reason, ''));
  v_by     text := btrim(coalesce(p_by, ''));
BEGIN
  IF coalesce(p_product, '') NOT IN ('loans', 'investments') OR p_enabled IS NULL
     OR char_length(v_reason) NOT BETWEEN 1 AND 500 OR char_length(v_by) NOT BETWEEN 1 AND 100 THEN
    RETURN QUERY SELECT 'invalid';
    RETURN;
  END IF;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = p_merchant_id FOR SHARE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found';
    RETURN;
  END IF;
  INSERT INTO tenancy.product_access (merchant_id, product, enabled, first_enabled_at)
  VALUES (p_merchant_id, p_product, p_enabled, CASE WHEN p_enabled THEN now() END)
  ON CONFLICT (merchant_id, product) DO UPDATE
    SET enabled = excluded.enabled,
        first_enabled_at = coalesce(product_access.first_enabled_at, excluded.first_enabled_at),
        updated_at = now();
  INSERT INTO audit.audit_events (actor_identity_id, actor_audience, action, target_type, target_id, outcome, summary)
  VALUES (NULL, NULL, 'platform.product_access_set', 'merchant', p_merchant_id::text, 'success',
          jsonb_build_object('merchantId', p_merchant_id::text, 'product', p_product, 'enabled', p_enabled,
                             'reason', v_reason, 'by', v_by));
  RETURN QUERY SELECT 'ok';
END
$function$;
REVOKE ALL ON FUNCTION tenancy.set_product_access(uuid, text, boolean, text, text) FROM PUBLIC;

-- The resolver, as of 20261014000200_containment with 20261224030500's jit setting kept, and the switch: a permission
-- of a switched product (merchant.loans.*, merchant.investments.*) is held while the business's switch for it is on; after
-- a switch off, only the permissions named here are, so that a new one is withheld until somebody decides otherwise.
CREATE OR REPLACE FUNCTION identity.permissions_of(
  p_audience text, p_scope text, p_kind text, p_membership_id uuid, p_merchant_id uuid, p_role_id uuid
)
RETURNS text[]
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp SET jit = off
AS $fn$
  SELECT coalesce(array_agg(c."identifier" ORDER BY c."identifier"), '{}'::text[])
    FROM identity.permission_catalog c
    -- The containment switch (§11.1), read without a lock; a missing row counts as suspended (fail closed).
    LEFT JOIN util.authorization_containment s ON s."id"
   WHERE c."status" = 'active'
     AND p_scope = 'full'
     AND (
       (p_audience = 'platform' AND c."scope" = 'platform' AND (
          p_kind = 'super_admin'
          OR (c."grantable" AND NOT coalesce(s."platform_grants_suspended", true) AND EXISTS (
                SELECT 1 FROM identity.platform_membership_grants g
                 WHERE g."platform_membership_id" = p_membership_id AND g."permission" = c."identifier"))))
       OR
       (p_audience = 'merchant' AND c."scope" = 'merchant' AND (
          p_kind = 'owner'
          OR (p_kind = 'staff' AND c."grantable" AND NOT coalesce(s."merchant_grants_suspended", true) AND EXISTS (
                SELECT 1 FROM tenancy.role_permissions rp
                  JOIN tenancy.roles r ON r."merchant_id" = rp."merchant_id" AND r."id" = rp."role_id"
                                      AND r."status" = 'active'
                 WHERE rp."merchant_id" = p_merchant_id AND rp."role_id" = p_role_id
                   AND rp."permission" = c."identifier")))
       -- The product switches, read without a lock: off unless the business's row says on.
       AND (split_part(c."identifier", '.', 2) NOT IN ('loans', 'investments') OR EXISTS (
              SELECT 1 FROM tenancy.product_access pa
               WHERE pa."merchant_id" = p_merchant_id AND pa."product" = split_part(c."identifier", '.', 2)
                 AND (pa."enabled"
                      OR (pa."first_enabled_at" IS NOT NULL
                          AND split_part(c."identifier", '.', 3) IN ('read', 'repay', 'reverse', 'default', 'write_off',
                                                                     'withdraw'))))))
     );
$fn$;
