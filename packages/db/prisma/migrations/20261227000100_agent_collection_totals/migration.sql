-- What the signed-in agent's screen counts, so that it need not read their whole history: what they collected on today's
-- Lagos day, cancelled ones left out, and what still awaits the business's approval, whatever its day.
CREATE INDEX collections_agent_day_idx ON savings.collections (merchant_id, agent_membership_id, collected_on);

CREATE FUNCTION savings.agent_collection_totals(p_session_id uuid)
 RETURNS TABLE(day date, today_minor bigint, today_count integer, waiting_minor bigint, waiting_count integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT util.wat_date(),
         coalesce(sum(x.amount_minor) FILTER (WHERE x.collected_on = util.wat_date() AND x.status <> 'cancelled'), 0)::bigint,
         (count(x.id) FILTER (WHERE x.collected_on = util.wat_date() AND x.status <> 'cancelled'))::integer,
         coalesce(sum(x.amount_minor) FILTER (WHERE x.status = 'recorded'), 0)::bigint,
         (count(x.id) FILTER (WHERE x.status = 'recorded'))::integer
    FROM identity.session_authority(p_session_id) s
    LEFT JOIN savings.collections x ON x.merchant_id = s.merchant_id AND x.agent_membership_id = s.membership_id
                                   AND (x.collected_on = util.wat_date() OR x.status = 'recorded')
   WHERE s.audience = 'agent'
   GROUP BY s.membership_id;
$function$;

REVOKE ALL ON FUNCTION savings.agent_collection_totals(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION savings.agent_collection_totals(uuid) TO alphakolect_app;
