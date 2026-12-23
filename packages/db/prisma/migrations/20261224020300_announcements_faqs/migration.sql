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
  CONSTRAINT faqs_pkey PRIMARY KEY (id),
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
