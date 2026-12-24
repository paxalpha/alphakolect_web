-- P12: indexes for the two halves of notifications.purge_old's condition (read over 90 days ago; unread and over 180
-- days old), so the daily clean-up does not read every notice as the table grows. Partial: each holds only the rows its
-- half can match. Building them locks the table against writes for the time it takes. Forward-only.
CREATE INDEX notifications_read_at_idx ON notifications.notifications (read_at) WHERE read_at IS NOT NULL;
CREATE INDEX notifications_unread_age_idx ON notifications.notifications (created_at) WHERE read_at IS NULL;
