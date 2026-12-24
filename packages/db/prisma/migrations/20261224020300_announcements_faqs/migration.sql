-- P12 platform services: announcements and FAQs (P12 plan §4.6; manifest S-10 to S-14 and S-16; the owner's Q5).
-- Authors need platform.support.manage; a business's people read them with merchant.support.read. Plain text; no
-- personal data.
--
-- An announcement is told to each targeted business's owner by a scheduled task, a bounded batch of businesses at a
-- time, never one transaction for all. The task writes the notices itself: one outbox event per business in one batch
-- would be a row-lock wait after a unique insert, which the lock order forbids. The words of the notice are fixed.
-- Category 26 (after the schedule row the task holds, before the outbox). Forward-only; earlier migrations untouched.

-- ── audit events: ids and counts only ──
INSERT INTO audit.event_catalog (identifier, outcome, class, writer_pattern, summary_allowlist) VALUES
  ('platform.announcement_published', 'success', 'atomic', 'A',
   '{"allBusinesses": {"type": "boolean"}, "targets": {"type": "integer"}}'),
  ('platform.announcement_updated', 'success', 'atomic', 'A', '{}'),
  ('platform.faq_set', 'success', 'atomic', 'A', '{"published": {"type": "boolean"}}');

-- ── announcements ──
CREATE TABLE support.announcements (
  id             uuid NOT NULL DEFAULT util.uuid_v7(),
  title          text NOT NULL,
  body           text NOT NULL,
  all_businesses boolean NOT NULL,
  publish_at     timestamptz(6) NOT NULL,
  expires_at     timestamptz(6),
  created_by     uuid NOT NULL,
  idem_key       text NOT NULL,
  -- what was asked, as sent: a retry is compared with this, not with the words as later edited
  request_digest text NOT NULL,
  created_at     timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- the fan-out's place: the last business told, and when the last one was
  fan_out_after  uuid,
  fanned_out_at  timestamptz(6),
  CONSTRAINT announcements_pkey PRIMARY KEY (id),
  CONSTRAINT announcements_request_key UNIQUE (created_by, idem_key),
  CONSTRAINT announcements_author_fkey FOREIGN KEY (created_by) REFERENCES identity.identities (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT announcements_title_valid CHECK (length(btrim(title)) >= 1 AND length(btrim(title)) <= 150
                                             AND title !~ '[\x00-\x1f\x7f]'),
  CONSTRAINT announcements_body_valid CHECK (length(btrim(body)) >= 1 AND length(btrim(body)) <= 5000
                                            AND body !~ '[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]'),
  CONSTRAINT announcements_digest_valid CHECK (request_digest ~ '^[0-9a-f]{64}$'),
  CONSTRAINT announcements_expiry_valid CHECK (expires_at IS NULL OR expires_at > publish_at)
);
CREATE INDEX announcements_publish_idx ON support.announcements (publish_at, id);

-- the businesses of an announcement that is not for all
CREATE TABLE support.announcement_targets (
  announcement_id uuid NOT NULL,
  merchant_id     uuid NOT NULL,
  CONSTRAINT announcement_targets_pkey PRIMARY KEY (announcement_id, merchant_id),
  CONSTRAINT announcement_targets_announcement_fkey FOREIGN KEY (announcement_id)
    REFERENCES support.announcements (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT announcement_targets_merchant_fkey FOREIGN KEY (merchant_id) REFERENCES tenancy.merchants (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX announcement_targets_merchant_idx ON support.announcement_targets (merchant_id, announcement_id);

-- ── FAQs ──
CREATE TABLE support.faqs (
  id         uuid NOT NULL DEFAULT util.uuid_v7(),
  question   text NOT NULL,
  answer     text NOT NULL,
  position   integer NOT NULL,
  published  boolean NOT NULL,
  updated_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- the request that added it, so that a retry adds nothing
  created_by     uuid NOT NULL,
  idem_key       text NOT NULL,
  request_digest text NOT NULL,
  CONSTRAINT faqs_pkey PRIMARY KEY (id),
  CONSTRAINT faqs_request_key UNIQUE (created_by, idem_key),
  CONSTRAINT faqs_author_fkey FOREIGN KEY (created_by) REFERENCES identity.identities (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT faqs_digest_valid CHECK (request_digest ~ '^[0-9a-f]{64}$'),
  CONSTRAINT faqs_question_valid CHECK (length(btrim(question)) >= 1 AND length(btrim(question)) <= 200
                                        AND question !~ '[\x00-\x1f\x7f]'),
  CONSTRAINT faqs_answer_valid CHECK (length(btrim(answer)) >= 1 AND length(btrim(answer)) <= 5000
                                      AND answer !~ '[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]'),
  CONSTRAINT faqs_position_valid CHECK (position >= 0 AND position <= 10000)
);

ALTER TABLE support.announcement_targets ENABLE ROW LEVEL SECURITY;
CREATE POLICY announcement_targets_app_own_tenant ON support.announcement_targets TO alphakolect_app
  USING (merchant_id = util.current_merchant_id()) WITH CHECK (merchant_id = util.current_merchant_id());
REVOKE ALL ON support.announcements, support.announcement_targets, support.faqs FROM PUBLIC, alphakolect_app,
  alphakolect_worker, alphakolect_readonly, alphakolect_core_jobs, alphakolect_platform;

-- ── S-10: publish ──
-- p_merchant_ids NULL: every business; otherwise 1 to 100 of them. The same request with its key again answers with the
-- first announcement, however late. Outcomes: 'ok', 'forbidden', 'invalid_targets', 'key_reused', 'invalid_window'.
CREATE FUNCTION support.publish_announcement(p_session_id uuid, p_title text, p_body text, p_merchant_ids uuid[], p_publish_at timestamptz, p_expires_at timestamptz, p_idempotency_key text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, announcement_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
  v_id uuid;
  v_digest text;
  v_same boolean;
  v_targets uuid[];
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
  IF p_merchant_ids IS NOT NULL THEN
    v_targets := ARRAY(SELECT DISTINCT x FROM unnest(p_merchant_ids) x ORDER BY x);
    IF cardinality(v_targets) < 1 OR cardinality(v_targets) > 100
       OR (SELECT count(*) FROM tenancy.merchants m WHERE m.id = ANY (v_targets)) <> cardinality(v_targets) THEN
      RETURN QUERY SELECT 'invalid_targets', NULL::uuid;
      RETURN;
    END IF;
  END IF;

  -- the whole request: words, audience (NULL for all), the start as sent (NULL when absent) and the end; instants as
  -- epochs, so that no session setting changes the digest
  v_digest := encode(sha256(convert_to(jsonb_build_array(btrim(p_title), p_body, to_jsonb(v_targets),
    extract(epoch FROM p_publish_at), extract(epoch FROM p_expires_at))::text, 'UTF8')), 'hex');

  -- a repeat is answered before the window is judged: its end may have passed since it was first accepted
  SELECT a.id, a.request_digest = v_digest INTO v_id, v_same
    FROM support.announcements a WHERE a.created_by = v_actor_identity AND a.idem_key = p_idempotency_key;
  IF FOUND THEN
    RETURN QUERY SELECT CASE WHEN v_same THEN 'ok' ELSE 'key_reused' END, CASE WHEN v_same THEN v_id END;
    RETURN;
  END IF;
  IF p_expires_at <= coalesce(p_publish_at, now()) THEN
    RETURN QUERY SELECT 'invalid_window', NULL::uuid;
    RETURN;
  END IF;

  INSERT INTO support.announcements
    (title, body, all_businesses, publish_at, expires_at, created_by, idem_key, request_digest)
  VALUES (btrim(p_title), p_body, p_merchant_ids IS NULL, coalesce(p_publish_at, now()), p_expires_at,
          v_actor_identity, p_idempotency_key, v_digest)
  ON CONFLICT (created_by, idem_key) DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    SELECT a.id, a.request_digest = v_digest INTO v_id, v_same
      FROM support.announcements a WHERE a.created_by = v_actor_identity AND a.idem_key = p_idempotency_key;
    RETURN QUERY SELECT CASE WHEN v_same THEN 'ok' ELSE 'key_reused' END, CASE WHEN v_same THEN v_id END;
    RETURN;
  END IF;
  IF p_merchant_ids IS NOT NULL THEN
    INSERT INTO support.announcement_targets (announcement_id, merchant_id) SELECT v_id, x FROM unnest(v_targets) x;
  END IF;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (NULL, v_actor_identity, 'platform', v_actor, 'platform.announcement_published', 'announcement', v_id::text,
          'success', p_ip, left(p_user_agent, 512), p_request_id,
          jsonb_build_object('allBusinesses', p_merchant_ids IS NULL, 'targets', coalesce(cardinality(v_targets), 0)));
  RETURN QUERY SELECT 'ok', v_id;
END
$function$;

-- ── S-11: change the words or the end; notices already sent stay as they were ──
CREATE FUNCTION support.update_announcement(p_session_id uuid, p_announcement_id uuid, p_title text, p_body text, p_expires_at timestamptz, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
  v_from timestamptz;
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
  SELECT a.publish_at INTO v_from FROM support.announcements a WHERE a.id = p_announcement_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF p_expires_at <= v_from THEN
    RETURN 'invalid_window';
  END IF;
  UPDATE support.announcements SET title = btrim(p_title), body = p_body, expires_at = p_expires_at
   WHERE id = p_announcement_id;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (NULL, v_actor_identity, 'platform', v_actor, 'platform.announcement_updated', 'announcement',
          p_announcement_id::text, 'success', p_ip, left(p_user_agent, 512), p_request_id, '{}'::jsonb);
  RETURN 'ok';
END
$function$;

-- ── S-13: add or change a FAQ (p_faq_id NULL adds one) ──
-- Adding takes a request key: the same request with it again answers with the first FAQ, also after it was changed.
-- Outcomes: 'ok', 'forbidden', 'not_found', 'key_reused'.
CREATE FUNCTION support.set_faq(p_session_id uuid, p_faq_id uuid, p_question text, p_answer text, p_position integer, p_published boolean, p_idempotency_key text, p_ip text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_request_id text DEFAULT NULL::text)
 RETURNS TABLE(outcome text, faq_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid;
  v_actor_identity uuid;
  v_id uuid;
  v_digest text;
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
  IF p_faq_id IS NOT NULL THEN
    SELECT q.id INTO v_id FROM support.faqs q WHERE q.id = p_faq_id FOR NO KEY UPDATE;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'not_found', NULL::uuid;
      RETURN;
    END IF;
    UPDATE support.faqs SET question = btrim(p_question), answer = p_answer, position = p_position,
                            published = p_published, updated_at = now()
     WHERE id = p_faq_id;
  ELSE
    v_digest := encode(sha256(convert_to(
      jsonb_build_array(btrim(p_question), p_answer, p_position, p_published)::text, 'UTF8')), 'hex');
    INSERT INTO support.faqs (question, answer, position, published, created_by, idem_key, request_digest)
    VALUES (btrim(p_question), p_answer, p_position, p_published, v_actor_identity, p_idempotency_key, v_digest)
    ON CONFLICT (created_by, idem_key) DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      SELECT q.id, q.request_digest = v_digest INTO v_id, v_same
        FROM support.faqs q WHERE q.created_by = v_actor_identity AND q.idem_key = p_idempotency_key;
      RETURN QUERY SELECT CASE WHEN v_same THEN 'ok' ELSE 'key_reused' END, CASE WHEN v_same THEN v_id END;
      RETURN;
    END IF;
  END IF;
  INSERT INTO audit.audit_events
    (merchant_id, actor_identity_id, actor_audience, actor_membership_id, action, target_type, target_id, outcome,
     ip, user_agent, request_id, summary)
  VALUES (NULL, v_actor_identity, 'platform', v_actor, 'platform.faq_set', 'faq', v_id::text, 'success', p_ip,
          left(p_user_agent, 512), p_request_id, jsonb_build_object('published', p_published));
  RETURN QUERY SELECT 'ok', v_id;
END
$function$;

-- ── S-12: what a business reads: published, not ended, for all or for it ──
CREATE FUNCTION support.list_announcements(p_session_id uuid)
 RETURNS TABLE(id uuid, title text, body text, publish_at timestamptz, expires_at timestamptz)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT a.id, a.title, a.body, a.publish_at, a.expires_at
    FROM identity.session_authority(p_session_id) s
    JOIN support.announcements a ON a.publish_at <= now() AND (a.expires_at IS NULL OR a.expires_at > now())
   WHERE s.audience = 'merchant' AND s.scope = 'full' AND 'merchant.support.read' = ANY (s.permissions)
     AND (a.all_businesses OR EXISTS (SELECT 1 FROM support.announcement_targets t
                                       WHERE t.announcement_id = a.id AND t.merchant_id = s.merchant_id))
   ORDER BY a.publish_at DESC, a.id DESC
   LIMIT 50;
$function$;

-- ── what the platform team reads: every announcement, newest first ──
CREATE FUNCTION support.list_staff_announcements(p_session_id uuid)
 RETURNS TABLE(id uuid, title text, body text, publish_at timestamptz, expires_at timestamptz, all_businesses boolean, fanned_out_at timestamptz)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT a.id, a.title, a.body, a.publish_at, a.expires_at, a.all_businesses, a.fanned_out_at
    FROM identity.session_authority(p_session_id) s
    JOIN support.announcements a ON true
   WHERE s.audience = 'platform' AND s.scope = 'full' AND 'platform.support.read' = ANY (s.permissions)
   ORDER BY a.created_at DESC, a.id DESC
   LIMIT 100;
$function$;

-- ── S-14: FAQs: the team sees all, a business the published ones ──
CREATE FUNCTION support.list_faqs(p_session_id uuid)
 RETURNS TABLE(id uuid, question text, answer text, "position" integer, published boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT q.id, q.question, q.answer, q.position, q.published
    FROM identity.session_authority(p_session_id) s
    JOIN support.faqs q ON true
   WHERE s.scope = 'full'
     AND ((s.audience = 'platform' AND 'platform.support.read' = ANY (s.permissions))
       OR (s.audience = 'merchant' AND 'merchant.support.read' = ANY (s.permissions) AND q.published))
   ORDER BY q.position, q.id
   LIMIT 200;
$function$;

-- ── S-16: tell the owners, a batch of businesses at a time ──
-- One due announcement per call: the next p_batch active businesses after its place, in id order; each owner (whoever
-- holds the owner-only permission) gets one notice per business. Returns how many businesses it covered. Another run
-- continues; a run again writes nothing twice. While the relay is held it writes nothing and keeps its place.
CREATE FUNCTION support.fan_out_announcements(p_batch integer)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_id uuid;
  v_all boolean;
  v_after uuid;
  v_merchants uuid[];
  v_count integer;
  v_state text;
BEGIN
  IF p_batch IS NULL OR p_batch < 1 OR p_batch > 500 THEN
    RAISE EXCEPTION 'JOBS_TASK_REJECTED: the batch is 1 to 500' USING ERRCODE = 'check_violation';
  END IF;
  -- the system-wide hold: shared until this transaction ends, so a hold issued meanwhile waits for the batch and the
  -- next one writes nothing
  SELECT r.state INTO v_state FROM jobs.relay_state r WHERE r.id = 1 FOR SHARE;
  IF v_state <> 'running' THEN
    RAISE EXCEPTION 'JOBS_RELAY_NOT_RUNNING' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  SELECT a.id, a.all_businesses, a.fan_out_after INTO v_id, v_all, v_after
    FROM support.announcements a
   WHERE a.fanned_out_at IS NULL AND a.publish_at <= now() AND (a.expires_at IS NULL OR a.expires_at > now())
   ORDER BY a.publish_at, a.id
   LIMIT 1
     FOR NO KEY UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;
  v_merchants := ARRAY(
    SELECT m.id FROM tenancy.merchants m
     WHERE m.status = 'active' AND (v_after IS NULL OR m.id > v_after)
       AND (v_all OR EXISTS (SELECT 1 FROM support.announcement_targets t
                              WHERE t.announcement_id = v_id AND t.merchant_id = m.id))
     ORDER BY m.id
     LIMIT p_batch);
  v_count := cardinality(v_merchants);

  INSERT INTO notifications.notifications (identity_id, audience, merchant_id, event_id, rule_id, type, title, body)
  SELECT mm.identity_id, 'merchant', mm.merchant_id, v_id, 'owner:' || mm.merchant_id, 'announcement.published',
         'A new announcement', 'AlphaKolect has posted an announcement. Open Support to read it.'
    FROM tenancy.merchant_memberships mm
   WHERE mm.merchant_id = ANY (v_merchants) AND mm.status = 'active'
     AND 'merchant.members.manage' = ANY (
           identity.permissions_of('merchant', 'full', mm.kind, mm.id, mm.merchant_id, mm.role_id))
  ON CONFLICT (event_id, rule_id, identity_id) DO NOTHING;

  UPDATE support.announcements
     SET fan_out_after = CASE WHEN v_count > 0 THEN v_merchants[v_count] ELSE fan_out_after END,
         fanned_out_at = CASE WHEN v_count < p_batch THEN now() END
   WHERE id = v_id;
  RETURN v_count;
END
$function$;

REVOKE ALL ON FUNCTION support.publish_announcement(uuid, text, text, uuid[], timestamptz, timestamptz, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION support.update_announcement(uuid, uuid, text, text, timestamptz, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION support.set_faq(uuid, uuid, text, text, integer, boolean, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION support.list_announcements(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION support.list_staff_announcements(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION support.list_faqs(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION support.fan_out_announcements(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION support.publish_announcement(uuid, text, text, uuid[], timestamptz, timestamptz, text, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION support.update_announcement(uuid, uuid, text, text, timestamptz, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION support.set_faq(uuid, uuid, text, text, integer, boolean, text, text, text, text) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION support.list_announcements(uuid) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION support.list_staff_announcements(uuid) TO alphakolect_app;
GRANT EXECUTE ON FUNCTION support.list_faqs(uuid) TO alphakolect_app;

-- ── the scheduled task: every minute, at most 500 businesses a run ──
INSERT INTO jobs.task_catalog (task, internal_function, kind, max_per_run, gate, owner_module) VALUES
  ('support.fan_out_announcements', 'support.fan_out_announcements(integer)', 'state_change', 500,
   'a published announcement not yet told to every targeted business', 'support');
INSERT INTO jobs.schedules (task, every_seconds) VALUES ('support.fan_out_announcements', 60);

-- ── J-11 again, with the new arm; its grant is unchanged ──
CREATE OR REPLACE FUNCTION jobs.run_scheduled_task(p_task text, p_lease_token uuid, p_batch integer DEFAULT 100, p_subject_id uuid DEFAULT NULL)
 RETURNS TABLE(outcome text, subject_id uuid, processed integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_token uuid;
  v_until timestamptz;
  v_max integer;
  v_enabled boolean;
  v_bound integer;
  v_state text;
  v_count integer := 0;
  v_outcome text := 'done';
  v_due boolean;
  v_awaited boolean;
  v_days integer;
BEGIN
  IF p_batch IS NULL OR p_batch < 1 THEN
    RAISE EXCEPTION 'JOBS_TASK_REJECTED: the batch is at least 1' USING ERRCODE = 'check_violation';
  END IF;
  SELECT s.lease_token, s.lease_until INTO v_token, v_until FROM jobs.schedules s WHERE s.task = p_task
    FOR NO KEY UPDATE;
  IF NOT FOUND OR p_lease_token IS NULL OR v_token IS DISTINCT FROM p_lease_token OR v_until <= clock_timestamp() THEN
    RETURN QUERY SELECT 'stale'::text, NULL::uuid, 0;
    RETURN;
  END IF;
  SELECT c.max_per_run, c.enabled INTO v_max, v_enabled FROM jobs.task_catalog c WHERE c.task = p_task;
  IF NOT v_enabled THEN
    RAISE EXCEPTION 'JOBS_TASK_REJECTED: the task is disabled' USING ERRCODE = 'check_violation';
  END IF;
  v_bound := least(p_batch, v_max);

  CASE p_task
    WHEN 'jobs.purge_terminal', 'jobs.purge_dedupe_keys' THEN
      SELECT r.state INTO v_state FROM jobs.relay_state r WHERE r.id = 1 FOR SHARE;
      IF v_state <> 'running' THEN
        v_outcome := 'relay_held';
      ELSE
        IF p_task = 'jobs.purge_terminal' THEN
          v_count := jobs.purge_terminal(v_bound);
        ELSE
          v_count := jobs.purge_dedupe_keys(v_bound);
        END IF;
        IF v_count >= v_bound THEN
          v_outcome := 'bound_reached';
        END IF;
      END IF;
    WHEN 'support.fan_out_announcements' THEN
      SELECT r.state INTO v_state FROM jobs.relay_state r WHERE r.id = 1 FOR SHARE;
      IF v_state <> 'running' THEN
        v_outcome := 'relay_held';
      ELSE
        v_count := support.fan_out_announcements(v_bound);
        IF v_count >= v_bound THEN
          v_outcome := 'bound_reached';
        END IF;
      END IF;
    WHEN 'notifications.purge_old' THEN
      v_count := notifications.purge_old(v_bound);
      IF v_count >= v_bound THEN
        v_outcome := 'bound_reached';
      END IF;
    WHEN 'jobs.purge_reminder_state' THEN
      SELECT q.due, q.copy_awaited, q.copy_waiting_days INTO v_due, v_awaited, v_days FROM jobs.purge_reminder_state() q;
      v_count := v_days;
      v_outcome := CASE WHEN v_days >= 7 THEN 'copy_waiting' WHEN v_awaited THEN 'copy_awaited'
                        WHEN v_due THEN 'purge_due' ELSE 'nothing' END;
    ELSE
      RAISE EXCEPTION 'JOBS_TASK_UNKNOWN' USING ERRCODE = 'check_violation';
  END CASE;

  RETURN QUERY SELECT v_outcome, p_subject_id, v_count;
END
$function$;
