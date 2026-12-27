-- P10: one invoice as a business prints it, with the confirmed payment that makes its receipt. Forward-only.

CREATE FUNCTION billing.merchant_invoice(p_session_id uuid, p_invoice_id uuid)
RETURNS TABLE (number bigint, business_name text, billing_on date, period_end date, agents_counted integer,
  amount_minor bigint, status text, issued_at timestamptz, last_pay_on date, confirmed_on timestamptz, paid_method text,
  paid_reference text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT i.number, m.name, i.billing_on, i.period_end, i.agents_counted, i.amount_minor, i.status, i.created_at,
         CASE WHEN i.status = 'issued' THEN billing.last_day_to_pay(i.id) END, p.decided_at, p.method, p.reference
    FROM identity.session_authority(p_session_id) s
    JOIN billing.invoices i ON i.merchant_id = s.merchant_id AND i.id = p_invoice_id
    JOIN tenancy.merchants m ON m.id = i.merchant_id
    LEFT JOIN billing.payments p
      ON p.merchant_id = s.merchant_id AND p.invoice_id = i.id AND p.status = 'confirmed'
   WHERE s.audience = 'merchant' AND s.scope = 'full' AND 'merchant.subscription.read' = ANY (s.permissions);
$fn$;
REVOKE ALL ON FUNCTION billing.merchant_invoice(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.merchant_invoice(uuid, uuid) TO alphakolect_app;
