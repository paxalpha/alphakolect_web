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
