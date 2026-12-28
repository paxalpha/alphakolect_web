-- A branch-limited person's own branch (P14 walk, finding 24): its name, and for those who approve hand-ins, the agents
-- they can receive cash from. It widens what a role can see, within its own branch only.
--
-- An agent belongs to no branch (memberships hold a branch for staff only). "The branch's agents" are therefore the
-- active agents who now serve an active customer of the branch, or still hold cash not yet handed in from one — the
-- second so that a customer who changed agent does not hide the collections the first one must hand in.
CREATE FUNCTION savings.read_my_branch(p_session_id uuid)
 RETURNS TABLE(branch_id uuid, branch_name text, may_list_agents boolean, agent_membership_id uuid,
               agent_display_name text, agent_email text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT b.id, b.name, 'merchant.remittances.approve' = ANY (a.permissions), agent.id, agent.display_name, agent.email
    FROM identity.session_authority(p_session_id) a
    JOIN tenancy.branches b ON b.merchant_id = a.merchant_id AND b.id = a.branch_id AND b.status = 'active'
    LEFT JOIN LATERAL (
      SELECT mm.id, mm.display_name, i.email, mm.created_at
        FROM tenancy.merchant_memberships mm
        JOIN identity.identities i ON i.id = mm.identity_id
       WHERE 'merchant.remittances.approve' = ANY (a.permissions)
         AND mm.merchant_id = a.merchant_id AND mm.kind = 'agent' AND mm.status = 'active'
         AND (EXISTS (SELECT 1 FROM customers.assignments s
                        JOIN customers.customers c ON c.merchant_id = s.merchant_id AND c.id = s.customer_id
                       WHERE s.merchant_id = a.merchant_id AND s.agent_membership_id = mm.id AND s.ended_at IS NULL
                         AND c.branch_id = a.branch_id AND c.status = 'active')
              OR EXISTS (SELECT 1 FROM savings.collections x
                           JOIN customers.customers c ON c.merchant_id = x.merchant_id AND c.id = x.customer_id
                          WHERE x.merchant_id = a.merchant_id AND x.agent_membership_id = mm.id
                            AND x.status = 'recorded' AND c.branch_id = a.branch_id))
    ) agent ON true
   WHERE a.audience = 'merchant'
   ORDER BY agent.created_at, agent.id;
$function$;
REVOKE ALL ON FUNCTION savings.read_my_branch(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION savings.read_my_branch(uuid) TO alphakolect_app;
