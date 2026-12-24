-- P12 platform services: support tickets (docs/architecture/P12_IMPLEMENTATION_PLAN.md §4.6; manifest S-01 to S-08;
-- the owner's Q7: the business owner and staff the owner allows open tickets to AlphaKolect). The first real outbox
-- events (§19.1).
--
-- - support.tickets and support.messages: a business's own records (RLS, no application privilege; functions only).
--   A message is never edited or deleted. Message text is plain text; it goes into no audit record and no event.
-- - Opening and replying take the caller's idempotency key: the same request again answers with what the first one
--   made and writes nothing (no second ticket, message, audit event, outbox event or notice); the key with another
--   request is refused ('key_reused').
-- - Every change locks the ticket's own row (a new ticket: the business's row) before its events, and writes its audit
--   event and its outbox event in the same transaction.
-- Not in this slice: attachments (documents do not exist), email, internal notes, assignment and the close-after-14-days
-- task. A billing-restricted business is not treated differently (S11b is not answered; nothing restricts one yet).
-- - A ticket carries the branch of the member who opened it (none for a member of all branches) and keeps it, also when
--   that member moves. A member limited to a branch lists, reads and answers only that branch's tickets, and only while
--   the branch is active; another branch's ticket, or one with no branch, is not found. Access follows the branch the
--   member has now. Notices follow the same rule.
-- Forward-only; earlier migrations untouched.

-- ── permissions (D12) ──
INSERT INTO identity.permission_catalog (identifier, scope, grantable, description) VALUES
  ('merchant.support.read', 'merchant', true, 'Read the business''s support tickets to AlphaKolect.'),
  ('merchant.support.create', 'merchant', true, 'Open support tickets to AlphaKolect and reply to them.'),
  ('platform.support.read', 'platform', true, 'Read every business''s support tickets.'),
  ('platform.support.manage', 'platform', true, 'Reply to support tickets and change their state.');

-- ── audit events: ids and closed values only ──
INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('support.ticket_opened', 'success', 'atomic', 'A', '{"category": {"type": "string", "max": 16}}'),
  ('support.message_added', 'success', 'atomic', 'A', '{"reopened": {"type": "boolean"}}'),
  ('platform.support_message_added', 'success', 'atomic', 'A', '{}'),
  ('platform.support_ticket_status_changed', 'success', 'atomic', 'A',
   '{"from": {"type": "string", "max": 24}, "to": {"type": "string", "max": 24}}'),
  ('platform.support_queue_read', 'success', 'sensitive_read', NULL,
   '{"limit": {"type": "integer"}, "continued": {"type": "boolean"}}'),
  ('platform.support_ticket_read', 'success', 'sensitive_read', NULL, '{}');

-- ── the outbox events: the ticket's id and nothing of its text ──
INSERT INTO jobs.event_types (name, schema_version, scope, owner_module, payload_spec) VALUES
  ('support.ticket.opened', 1, 'platform', 'support', '{"ticketId": {"type": "uuid", "required": true}}'),
  ('support.request.replied', 1, 'platform', 'support', '{"ticketId": {"type": "uuid", "required": true}}'),
  ('support.message.added', 1, 'tenant', 'support',
   '{"ticketId": {"type": "uuid", "required": true}, "branchId": {"type": "uuid", "required": false}}'),
  ('support.ticket.status_changed', 1, 'tenant', 'support',
   '{"ticketId": {"type": "uuid", "required": true}, "branchId": {"type": "uuid", "required": false}}');

-- ── tickets ──
CREATE TABLE support.tickets (
  id                  uuid NOT NULL DEFAULT util.uuid_v7(),
  merchant_id         uuid NOT NULL,
  opened_by           uuid NOT NULL,
  -- the opener's branch when it was opened; NULL when they were limited to none
  branch_id           uuid,
  category            text NOT NULL,
  idem_key            text NOT NULL,
  subject             text NOT NULL,
  state               text NOT NULL DEFAULT 'open',
  -- the dense sequence of this ticket's events, in the business's namespace and in the platform's
  tenant_sequence     integer NOT NULL DEFAULT 0,
  platform_sequence   integer NOT NULL DEFAULT 0,
  created_at          timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at          timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  resolved_at         timestamptz(6),
  CONSTRAINT tickets_pkey PRIMARY KEY (id),
  CONSTRAINT tickets_merchant_id_id_key UNIQUE (merchant_id, id),
  CONSTRAINT tickets_merchant_fkey FOREIGN KEY (merchant_id) REFERENCES tenancy.merchants (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT tickets_branch_fkey FOREIGN KEY (merchant_id, branch_id) REFERENCES tenancy.branches (merchant_id, id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT tickets_opened_by_fkey FOREIGN KEY (opened_by) REFERENCES identity.identities (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT tickets_category_valid CHECK (category IN ('billing', 'wallet', 'account', 'kyc', 'other')),
  -- flat comparisons, not BETWEEN: a dump and restore must read a constraint back the same
  CONSTRAINT tickets_subject_valid CHECK (length(btrim(subject)) >= 1 AND length(btrim(subject)) <= 150 AND subject !~ '[\x00-\x1f\x7f]'),
  CONSTRAINT tickets_state_valid CHECK (state IN ('open', 'in_progress', 'waiting_on_business', 'resolved', 'closed'))
);
CREATE INDEX tickets_merchant_updated_idx ON support.tickets (merchant_id, updated_at, id);
CREATE INDEX tickets_updated_idx ON support.tickets (updated_at, id);
-- The request key is looked up, not constrained: every writer of one holds the business's row (or, for the team, the
-- ticket's) before it looks, so two copies of a request cannot both write; a unique key would be a wait the outbox's own
-- row lock must not follow.
CREATE INDEX tickets_request_idx ON support.tickets (merchant_id, opened_by, idem_key);

CREATE TABLE support.messages (
  id           uuid NOT NULL DEFAULT util.uuid_v7(),
  merchant_id  uuid NOT NULL,
  ticket_id    uuid NOT NULL,
  author_id    uuid NOT NULL,
  from_platform boolean NOT NULL,
  body         text NOT NULL,
  idem_key     text NOT NULL,
  created_at   timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT messages_pkey PRIMARY KEY (id),
  CONSTRAINT messages_merchant_id_id_key UNIQUE (merchant_id, id),
  CONSTRAINT messages_ticket_fkey FOREIGN KEY (merchant_id, ticket_id) REFERENCES support.tickets (merchant_id, id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT messages_author_fkey FOREIGN KEY (author_id) REFERENCES identity.identities (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  -- plain text: line breaks and tabs, no other control characters
  CONSTRAINT messages_body_valid CHECK (length(btrim(body)) >= 1 AND length(btrim(body)) <= 5000
                                        AND body !~ '[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]')
);
CREATE INDEX messages_ticket_idx ON support.messages (merchant_id, ticket_id, created_at, id);
CREATE INDEX messages_request_idx ON support.messages (merchant_id, author_id, idem_key);

ALTER TABLE support.tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE support.messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY tickets_app_own_tenant ON support.tickets TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
CREATE POLICY messages_app_own_tenant ON support.messages TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
REVOKE ALL ON support.tickets, support.messages FROM PUBLIC, alphakolect_app, alphakolect_worker,
  alphakolect_readonly, alphakolect_core_jobs, alphakolect_platform;
GRANT USAGE ON SCHEMA support TO alphakolect_app;

-- ── S-01: a business's person opens a ticket ──
-- At most 5 tickets not yet resolved or closed, and 20 new ones a day (Lagos), per business: the business's row is
-- locked first, so two requests cannot both pass. Outcomes: 'ok', 'forbidden', 'too_many_open', 'daily_limit',
-- 'key_reused', and 'branch_closed' for a member limited to an archived branch: they could not read what they opened.
CREATE FUNCTION support.open_ticket(p_session_id uuid, p_category text, p_subject text, p_body text, p_idempotency_key text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, ticket_id uuid, ticket_state text, ticket_created_at timestamptz, ticket_updated_at timestamptz)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_merchant uuid;
  v_actor uuid;
  v_actor_identity uuid;
  v_actor_role uuid;
  v_branch uuid;
  v_branch_status text;
  v_ticket uuid;
  v_same boolean;
  v_visible boolean;
  v_state text;
  v_created timestamptz;
  v_updated timestamptz;
  v_today date := (now() AT TIME ZONE 'Africa/Lagos')::date;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id INTO v_merchant, v_actor, v_actor_identity, v_actor_role
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR NO KEY UPDATE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  IF tenancy.assert_authority(p_session_id, 'merchant.support.create') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;
  SELECT s.branch_id, s.branch_status INTO v_branch, v_branch_status FROM identity.session_authority(p_session_id) s;
  -- the same request again, before any cap: what it made the first time
  SELECT t.id, t.state, t.created_at, t.updated_at,
         (v_branch IS NULL OR (t.branch_id = v_branch AND v_branch_status = 'active')) IS TRUE,
         t.category = p_category AND t.subject = btrim(p_subject)
         -- the opener's own first message: someone else may since have used the same key on this ticket
         AND (SELECT g.body FROM support.messages g WHERE g.merchant_id = t.merchant_id AND g.ticket_id = t.id
                 AND g.author_id = t.opened_by AND g.idem_key = t.idem_key) = p_body
    INTO v_ticket, v_state, v_created, v_updated, v_visible, v_same
    FROM support.tickets t
   WHERE t.merchant_id = v_merchant AND t.opened_by = v_actor_identity AND t.idem_key = p_idempotency_key;
  IF FOUND THEN
    -- a ticket the member can no longer open is not answered about at all, whatever the request says now
    IF NOT v_visible THEN
      RETURN QUERY SELECT 'not_found', NULL::uuid, NULL::text, NULL::timestamptz, NULL::timestamptz;
    ELSIF v_same THEN
      RETURN QUERY SELECT 'ok', v_ticket, v_state, v_created, v_updated;
    ELSE
      RETURN QUERY SELECT 'key_reused', NULL::uuid, NULL::text, NULL::timestamptz, NULL::timestamptz;
    END IF;
    RETURN;
  END IF;
  IF v_branch IS NOT NULL AND v_branch_status IS DISTINCT FROM 'active' THEN
    RETURN QUERY SELECT 'branch_closed', NULL::uuid, NULL::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;
  IF (SELECT count(*) FROM support.tickets t
       WHERE t.merchant_id = v_merchant AND t.state NOT IN ('resolved', 'closed')) >= 5 THEN
    RETURN QUERY SELECT 'too_many_open', NULL::uuid, NULL::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;
  IF (SELECT count(*) FROM support.tickets t
       WHERE t.merchant_id = v_merchant AND (t.created_at AT TIME ZONE 'Africa/Lagos')::date = v_today) >= 20 THEN
    RETURN QUERY SELECT 'daily_limit', NULL::uuid, NULL::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;

  INSERT INTO support.tickets (merchant_id, opened_by, branch_id, category, subject, idem_key, platform_sequence)
  VALUES (v_merchant, v_actor_identity, v_branch, p_category, btrim(p_subject), p_idempotency_key, 1)
  RETURNING id, state, created_at, updated_at INTO v_ticket, v_state, v_created, v_updated;
  INSERT INTO support.messages (merchant_id, ticket_id, author_id, from_platform, body, idem_key)
  VALUES (v_merchant, v_ticket, v_actor_identity, false, p_body, p_idempotency_key);
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'support.ticket_opened', 'support_ticket', v_ticket::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id, jsonb_build_object('category', p_category));
  PERFORM jobs.enqueue_event('support.ticket.opened', 1, NULL, 'ticket:' || v_ticket, 1, 'ticket:' || v_ticket, v_today,
                             jsonb_build_object('ticketId', v_ticket));
  RETURN QUERY SELECT 'ok', v_ticket, v_state, v_created, v_updated;
END
$function$;

-- ── S-02: the business replies ──
-- A reply reopens a ticket that waits on the business, or one resolved within 14 days. 'closed' (also resolved longer
-- ago): open a new ticket. 60 messages a day per business. Outcomes: 'ok', 'forbidden', 'not_found', 'closed',
-- 'daily_limit', 'key_reused'.
CREATE FUNCTION support.add_message(p_session_id uuid, p_ticket_id uuid, p_body text, p_idempotency_key text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, message_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_merchant uuid;
  v_actor uuid;
  v_actor_identity uuid;
  v_actor_role uuid;
  v_branch uuid;
  v_branch_status text;
  v_state text;
  v_resolved timestamptz;
  v_sequence integer;
  v_message uuid;
  v_reopened boolean;
  v_same boolean;
  v_today date := (now() AT TIME ZONE 'Africa/Lagos')::date;
BEGIN
  SELECT v.merchant_id, v.membership_id, v.identity_id, v.role_id INTO v_merchant, v_actor, v_actor_identity, v_actor_role
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'merchant';
  IF v_merchant IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  PERFORM 1 FROM tenancy.merchants m WHERE m.id = v_merchant FOR NO KEY UPDATE;
  PERFORM tenancy.lock_memberships(NULL, ARRAY[v_actor]);
  PERFORM tenancy.lock_roles(ARRAY[v_actor_role], NULL);
  IF tenancy.assert_authority(p_session_id, 'merchant.support.create') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  SELECT s.branch_id, s.branch_status INTO v_branch, v_branch_status FROM identity.session_authority(p_session_id) s;
  -- before anything about the ticket is answered, a repeat included: is it one this member can open? (its branch never
  -- changes, so no lock is needed for this)
  IF NOT EXISTS (SELECT 1 FROM support.tickets t
                  WHERE t.id = p_ticket_id AND t.merchant_id = v_merchant
                    AND (v_branch IS NULL OR (t.branch_id = v_branch AND v_branch_status = 'active'))) THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid;
    RETURN;
  END IF;
  SELECT g.id, g.ticket_id = p_ticket_id AND g.body = p_body INTO v_message, v_same
    FROM support.messages g
   WHERE g.merchant_id = v_merchant AND g.author_id = v_actor_identity AND g.idem_key = p_idempotency_key;
  IF FOUND THEN
    RETURN QUERY SELECT CASE WHEN v_same THEN 'ok' ELSE 'key_reused' END, CASE WHEN v_same THEN v_message END;
    RETURN;
  END IF;
  SELECT t.state, t.resolved_at, t.platform_sequence INTO v_state, v_resolved, v_sequence
    FROM support.tickets t WHERE t.id = p_ticket_id AND t.merchant_id = v_merchant FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid;
    RETURN;
  END IF;
  IF v_state = 'closed' OR (v_state = 'resolved' AND v_resolved < now() - interval '14 days') THEN
    RETURN QUERY SELECT 'closed', NULL::uuid;
    RETURN;
  END IF;
  IF (SELECT count(*) FROM support.messages g
       WHERE g.merchant_id = v_merchant AND NOT g.from_platform
         AND (g.created_at AT TIME ZONE 'Africa/Lagos')::date = v_today) >= 60 THEN
    RETURN QUERY SELECT 'daily_limit', NULL::uuid;
    RETURN;
  END IF;

  v_reopened := v_state IN ('waiting_on_business', 'resolved');
  INSERT INTO support.messages (merchant_id, ticket_id, author_id, from_platform, body, idem_key)
  VALUES (v_merchant, p_ticket_id, v_actor_identity, false, p_body, p_idempotency_key) RETURNING id INTO v_message;
  UPDATE support.tickets
     SET state = CASE WHEN v_reopened THEN 'open' ELSE v_state END,
         resolved_at = CASE WHEN v_reopened THEN NULL ELSE v_resolved END,
         platform_sequence = v_sequence + 1, updated_at = now()
   WHERE id = p_ticket_id;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'merchant', v_actor, 'support.message_added', 'support_ticket',
          p_ticket_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('reopened', v_reopened));
  PERFORM jobs.enqueue_event('support.request.replied', 1, NULL, 'ticket:' || p_ticket_id, v_sequence + 1,
                             'message:' || v_message, v_today, jsonb_build_object('ticketId', p_ticket_id));
  RETURN QUERY SELECT 'ok', v_message;
END
$function$;

-- ── the platform team replies ──
CREATE FUNCTION support.add_staff_message(p_session_id uuid, p_ticket_id uuid, p_body text, p_idempotency_key text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, message_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
  v_merchant uuid;
  v_branch uuid;
  v_state text;
  v_sequence integer;
  v_message uuid;
  v_same boolean;
BEGIN
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  IF tenancy.assert_authority(p_session_id, 'platform.support.manage') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid;
    RETURN;
  END IF;
  SELECT t.merchant_id, t.branch_id, t.state, t.tenant_sequence INTO v_merchant, v_branch, v_state, v_sequence
    FROM support.tickets t WHERE t.id = p_ticket_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid;
    RETURN;
  END IF;
  SELECT g.id, g.ticket_id = p_ticket_id AND g.body = p_body INTO v_message, v_same
    FROM support.messages g
   WHERE g.merchant_id = v_merchant AND g.author_id = v_actor_identity AND g.idem_key = p_idempotency_key;
  IF FOUND THEN
    RETURN QUERY SELECT CASE WHEN v_same THEN 'ok' ELSE 'key_reused' END, CASE WHEN v_same THEN v_message END;
    RETURN;
  END IF;
  IF v_state = 'closed' THEN
    RETURN QUERY SELECT 'closed', NULL::uuid;
    RETURN;
  END IF;

  INSERT INTO support.messages (merchant_id, ticket_id, author_id, from_platform, body, idem_key)
  VALUES (v_merchant, p_ticket_id, v_actor_identity, true, p_body, p_idempotency_key) RETURNING id INTO v_message;
  UPDATE support.tickets SET tenant_sequence = v_sequence + 1, updated_at = now() WHERE id = p_ticket_id;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'platform', v_actor, 'platform.support_message_added', 'support_ticket',
          p_ticket_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id, '{}'::jsonb);
  PERFORM jobs.enqueue_event('support.message.added', 1, v_merchant, 'ticket:' || p_ticket_id, v_sequence + 1,
                             'message:' || v_message, (now() AT TIME ZONE 'Africa/Lagos')::date,
                             jsonb_strip_nulls(jsonb_build_object('ticketId', p_ticket_id, 'branchId', v_branch)));
  RETURN QUERY SELECT 'ok', v_message;
END
$function$;

-- ── S-08: the platform team changes a ticket's state ──
-- open -> in_progress, waiting_on_business or resolved; in_progress and waiting_on_business -> each other or resolved;
-- resolved -> in_progress or closed; closed is final. Outcomes: 'ok', 'forbidden', 'not_found', 'not_allowed'.
CREATE FUNCTION support.set_status(p_session_id uuid, p_ticket_id uuid, p_status text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
  v_merchant uuid;
  v_branch uuid;
  v_state text;
  v_sequence integer;
BEGIN
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN 'forbidden';
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  IF tenancy.assert_authority(p_session_id, 'platform.support.manage') <> 'ok' THEN
    RETURN 'forbidden';
  END IF;
  SELECT t.merchant_id, t.branch_id, t.state, t.tenant_sequence INTO v_merchant, v_branch, v_state, v_sequence
    FROM support.tickets t WHERE t.id = p_ticket_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF NOT ((v_state = 'open' AND p_status IN ('in_progress', 'waiting_on_business', 'resolved'))
       OR (v_state = 'in_progress' AND p_status IN ('waiting_on_business', 'resolved'))
       OR (v_state = 'waiting_on_business' AND p_status IN ('in_progress', 'resolved'))
       OR (v_state = 'resolved' AND p_status IN ('in_progress', 'closed'))) THEN
    RETURN 'not_allowed';
  END IF;

  UPDATE support.tickets
     SET state = p_status, tenant_sequence = v_sequence + 1, updated_at = now(),
         resolved_at = CASE WHEN p_status = 'resolved' THEN now() WHEN p_status = 'closed' THEN resolved_at END
   WHERE id = p_ticket_id;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'platform', v_actor, 'platform.support_ticket_status_changed', 'support_ticket',
          p_ticket_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('from', v_state, 'to', p_status));
  PERFORM jobs.enqueue_event('support.ticket.status_changed', 1, v_merchant, 'ticket:' || p_ticket_id, v_sequence + 1,
                             'ticket:' || p_ticket_id || ':' || (v_sequence + 1),
                             (now() AT TIME ZONE 'Africa/Lagos')::date,
                             jsonb_strip_nulls(jsonb_build_object('ticketId', p_ticket_id, 'branchId', v_branch)));
  RETURN 'ok';
END
$function$;

-- ── S-03: the business's tickets, newest change first ──
CREATE FUNCTION support.list_tickets(p_session_id uuid, p_before_at timestamptz, p_before_id uuid, p_limit integer)
 RETURNS TABLE(id uuid, category text, subject text, state text, created_at timestamptz, updated_at timestamptz)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT t.id, t.category, t.subject, t.state, t.created_at, t.updated_at
    FROM identity.session_authority(p_session_id) s
    JOIN support.tickets t ON t.merchant_id = s.merchant_id
   WHERE s.audience = 'merchant' AND s.scope = 'full' AND 'merchant.support.read' = ANY (s.permissions)
     AND (s.branch_id IS NULL OR (t.branch_id = s.branch_id AND s.branch_status = 'active'))
     AND (p_before_at IS NULL OR (t.updated_at, t.id) < (p_before_at, p_before_id))
   ORDER BY t.updated_at DESC, t.id DESC
   LIMIT least(greatest(p_limit, 1), 100) + 1;
$function$;

-- ── S-04: one ticket of the business, with its messages; no row when it is not the business's ──
CREATE FUNCTION support.get_ticket(p_session_id uuid, p_ticket_id uuid)
 RETURNS TABLE(id uuid, category text, subject text, state text, created_at timestamptz, updated_at timestamptz, messages jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT t.id, t.category, t.subject, t.state, t.created_at, t.updated_at,
         coalesce((SELECT jsonb_agg(jsonb_build_object('id', g.id, 'fromPlatform', g.from_platform, 'body', g.body,
                                                       'createdAt', g.created_at) ORDER BY g.created_at, g.id)
                     FROM support.messages g WHERE g.merchant_id = s.merchant_id AND g.ticket_id = t.id), '[]'::jsonb)
    FROM identity.session_authority(p_session_id) s
    JOIN support.tickets t ON t.merchant_id = s.merchant_id
   WHERE t.id = p_ticket_id AND s.audience = 'merchant' AND s.scope = 'full'
     AND 'merchant.support.read' = ANY (s.permissions)
     AND (s.branch_id IS NULL OR (t.branch_id = s.branch_id AND s.branch_status = 'active'));
$function$;

-- ── S-05: the platform queue; each page is recorded before it is returned ──
CREATE FUNCTION support.list_staff_tickets(p_session_id uuid, p_state text, p_before_at timestamptz, p_before_id uuid, p_limit integer, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, id uuid, merchant_id uuid, merchant_name text, category text, subject text, state text, created_at timestamptz, updated_at timestamptz)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
BEGIN
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;
  PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  IF tenancy.assert_authority(p_session_id, 'platform.support.read') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (NULL, v_actor_identity, 'platform', v_actor, 'platform.support_queue_read', NULL, NULL, 'success',
          p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('limit', p_limit, 'continued', p_before_id IS NOT NULL));
  RETURN QUERY
  SELECT 'ok', t.id, t.merchant_id, m.name, t.category, t.subject, t.state, t.created_at, t.updated_at
    FROM support.tickets t JOIN tenancy.merchants m ON m.id = t.merchant_id
   WHERE (p_state IS NULL OR t.state = p_state)
     AND (p_before_at IS NULL OR (t.updated_at, t.id) < (p_before_at, p_before_id))
   ORDER BY t.updated_at DESC, t.id DESC
   LIMIT least(greatest(p_limit, 1), 100) + 1;
END
$function$;

-- ── S-06: one ticket for the platform team; recorded before it is returned ──
CREATE FUNCTION support.get_staff_ticket(p_session_id uuid, p_ticket_id uuid, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, id uuid, merchant_id uuid, merchant_name text, category text, subject text, state text, created_at timestamptz, updated_at timestamptz, messages jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
  v_merchant uuid;
BEGIN
  SELECT v.identity_id, v.membership_id INTO v_actor_identity, v_actor
    FROM identity.validate_session(p_session_id) v WHERE v.audience = 'platform';
  IF v_actor IS NOT NULL THEN
    PERFORM identity.lock_platform_memberships(ARRAY[v_actor], NULL);
  END IF;
  IF v_actor IS NULL OR tenancy.assert_authority(p_session_id, 'platform.support.read') <> 'ok' THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text, NULL::timestamptz, NULL::timestamptz, NULL::jsonb;
    RETURN;
  END IF;
  SELECT t.merchant_id INTO v_merchant FROM support.tickets t WHERE t.id = p_ticket_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text, NULL::timestamptz, NULL::timestamptz, NULL::jsonb;
    RETURN;
  END IF;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (v_merchant, v_actor_identity, 'platform', v_actor, 'platform.support_ticket_read', 'support_ticket',
          p_ticket_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id, '{}'::jsonb);
  RETURN QUERY
  SELECT 'ok', t.id, t.merchant_id, m.name, t.category, t.subject, t.state, t.created_at, t.updated_at,
         coalesce((SELECT jsonb_agg(jsonb_build_object('id', g.id, 'fromPlatform', g.from_platform, 'body', g.body,
                                                       'createdAt', g.created_at) ORDER BY g.created_at, g.id)
                     FROM support.messages g WHERE g.merchant_id = t.merchant_id AND g.ticket_id = t.id), '[]'::jsonb)
    FROM support.tickets t JOIN tenancy.merchants m ON m.id = t.merchant_id
   WHERE t.id = p_ticket_id;
END
$function$;

REVOKE ALL ON FUNCTION support.open_ticket(uuid, text, text, text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION support.add_message(uuid, uuid, text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION support.add_staff_message(uuid, uuid, text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION support.set_status(uuid, uuid, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION support.list_tickets(uuid, timestamptz, uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION support.get_ticket(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION support.list_staff_tickets(uuid, text, timestamptz, uuid, integer, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION support.get_staff_ticket(uuid, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION support.open_ticket(uuid, text, text, text, text, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION support.add_message(uuid, uuid, text, text, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION support.add_staff_message(uuid, uuid, text, text, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION support.set_status(uuid, uuid, text, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION support.list_tickets(uuid, timestamptz, uuid, integer) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION support.get_ticket(uuid, uuid) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION support.list_staff_tickets(uuid, text, timestamptz, uuid, integer, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION support.get_staff_ticket(uuid, uuid, text, text, text) TO alphakolect_app;

-- ── J-03 again: a notice may be for members of all branches only ──
-- A ticket with no branch is not visible to a member limited to one, so neither is its notice; "branchId" cannot say
-- that. Otherwise as in 20261223020300_notifications; its grant is unchanged.
CREATE OR REPLACE FUNCTION jobs.record_event_dispatched(p_event_id uuid, p_lease_token uuid, p_notices jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_state text;
  v_epoch bigint;
  v_row_state text;
  v_token uuid;
  v_until timestamptz;
  v_claimed bigint;
  v_quarantined timestamptz;
  v_merchant uuid;
  v_scope text;
  v_notice jsonb;
  v_branch uuid;
  v_all_branches_only boolean;
  v_written integer := 0;
  v_count integer;
BEGIN
  IF p_notices IS NULL OR jsonb_typeof(p_notices) <> 'array' OR jsonb_array_length(p_notices) > 20 THEN
    RAISE EXCEPTION 'JOBS_DISPATCH_REJECTED: give at most 20 notices' USING ERRCODE = 'check_violation';
  END IF;
  SELECT r.state, r.epoch INTO v_state, v_epoch FROM jobs.relay_state r WHERE r.id = 1 FOR SHARE;
  IF v_state <> 'running' THEN
    RAISE EXCEPTION 'JOBS_RELAY_NOT_RUNNING' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  SELECT o.state, o.lease_token, o.lease_until, o.claimed_epoch, o.quarantined_at, o.merchant_id
    INTO v_row_state, v_token, v_until, v_claimed, v_quarantined, v_merchant
    FROM jobs.outbox_events o WHERE o.id = p_event_id FOR NO KEY UPDATE;
  IF NOT FOUND OR v_row_state <> 'pending' OR v_token IS DISTINCT FROM p_lease_token OR p_lease_token IS NULL
     OR v_claimed IS DISTINCT FROM v_epoch OR v_until <= clock_timestamp() OR v_quarantined IS NOT NULL THEN
    RETURN -1;
  END IF;
  v_scope := CASE WHEN v_merchant IS NULL THEN 'platform' ELSE 'merchant' END;

  FOR v_notice IN SELECT n.value FROM jsonb_array_elements(p_notices) AS n LOOP
    PERFORM jobs.assert_payload(
      '{"ruleId": {"type": "string", "required": true, "max": 64},
        "permission": {"type": "string", "required": true, "max": 100},
        "type": {"type": "string", "required": true, "max": 100},
        "title": {"type": "string", "required": true, "max": 120},
        "body": {"type": "string", "required": true, "max": 500},
        "branchId": {"type": "uuid"},
        "allBranchesOnly": {"type": "boolean"}}'::jsonb, v_notice);
    v_branch := (v_notice ->> 'branchId')::uuid;
    v_all_branches_only := coalesce((v_notice ->> 'allBranchesOnly')::boolean, false);
    IF v_branch IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tenancy.branches br
                                             WHERE br.merchant_id = v_merchant AND br.id = v_branch) THEN
      RAISE EXCEPTION 'JOBS_DISPATCH_REJECTED: not a branch of the event''s business' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM identity.permission_catalog c
                    WHERE c.identifier = v_notice ->> 'permission' AND c.scope = v_scope) THEN
      RAISE EXCEPTION 'JOBS_DISPATCH_REJECTED: no such permission for this event' USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO notifications.notifications (identity_id, audience, merchant_id, event_id, rule_id, type, title, body)
    SELECT who.identity_id, v_scope, v_merchant, p_event_id, v_notice ->> 'ruleId', v_notice ->> 'type',
           v_notice ->> 'title', v_notice ->> 'body'
      FROM (
        SELECT mm.identity_id FROM tenancy.merchant_memberships mm
         WHERE v_merchant IS NOT NULL AND mm.merchant_id = v_merchant AND mm.status = 'active'
           AND (NOT v_all_branches_only OR mm.branch_id IS NULL)
           AND (v_branch IS NULL OR mm.branch_id IS NULL
                OR (mm.branch_id = v_branch AND EXISTS (
                      SELECT 1 FROM tenancy.branches br
                       WHERE br.merchant_id = v_merchant AND br.id = v_branch AND br.status = 'active')))
           AND v_notice ->> 'permission' = ANY (
                 identity.permissions_of('merchant', 'full', mm.kind, mm.id, mm.merchant_id, mm.role_id))
        UNION
        SELECT pm.identity_id FROM identity.platform_memberships pm
         WHERE v_merchant IS NULL AND pm.status = 'active'
           AND v_notice ->> 'permission' = ANY (
                 identity.permissions_of('platform', 'full', pm.role, pm.id, NULL, NULL))
      ) AS who
    ON CONFLICT (event_id, rule_id, identity_id) DO NOTHING;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    v_written := v_written + v_count;
  END LOOP;

  UPDATE jobs.outbox_events SET state = 'dispatched', terminal_at = now(), lease_until = NULL, lease_token = NULL
   WHERE id = p_event_id;
  RETURN v_written;
END
$function$;
