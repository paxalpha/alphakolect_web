-- P10: what a business will be charged, for those of its people who see the subscription. Forward-only.

-- If the next invoice were made with today's agents. Null price: a price has still to be agreed.
CREATE FUNCTION billing.merchant_next_charge(p_session_id uuid)
RETURNS TABLE (next_on date, agents integer, expected_minor bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT b.next_invoice_on, a.agents,
         CASE WHEN a.agents >= 21
              THEN (SELECT c.price_minor FROM billing.custom_prices c
                     WHERE c.merchant_id = s.merchant_id AND c.subscription_id = b.id ORDER BY c.set_at DESC, c.id DESC LIMIT 1)
              ELSE (SELECT p.price_minor FROM billing.plans p
                     WHERE p.min_agents <= greatest(a.agents, 1) AND p.max_agents >= greatest(a.agents, 1)
                       AND p.effective_from <= greatest(b.next_invoice_on, util.wat_date())
                     ORDER BY p.effective_from DESC LIMIT 1) END
    FROM identity.session_authority(p_session_id) s
    JOIN billing.subscriptions b ON b.merchant_id = s.merchant_id AND b.status <> 'cancelled'
   CROSS JOIN LATERAL (SELECT billing.active_agents(b.merchant_id, util.wat_date()) AS agents) a
   WHERE s.audience = 'merchant' AND s.scope = 'full' AND 'merchant.subscription.read' = ANY (s.permissions);
$fn$;
REVOKE ALL ON FUNCTION billing.merchant_next_charge(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.merchant_next_charge(uuid) TO alphakolect_app;

-- The prices by number of agents: the one in force for each band, and any still to start.
CREATE FUNCTION billing.merchant_plans(p_session_id uuid)
RETURNS TABLE (min_agents integer, max_agents integer, price_minor bigint, effective_from date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT p.min_agents, p.max_agents, p.price_minor, p.effective_from
    FROM identity.session_authority(p_session_id) s
    JOIN billing.plans p ON p.effective_from >= coalesce(
           (SELECT max(q.effective_from) FROM billing.plans q
             WHERE q.min_agents = p.min_agents AND q.effective_from <= util.wat_date()), p.effective_from)
   WHERE s.audience = 'merchant' AND s.scope = 'full' AND 'merchant.subscription.read' = ANY (s.permissions)
   ORDER BY p.min_agents, p.effective_from;
$fn$;
REVOKE ALL ON FUNCTION billing.merchant_plans(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.merchant_plans(uuid) TO alphakolect_app;
