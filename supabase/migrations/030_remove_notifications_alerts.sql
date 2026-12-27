-- =====================================================================
-- Migration 030: Remove notifications and missed-progress alerts
-- =====================================================================
-- Run after deploying the frontend without Alerts or Notifications Access.
-- Removes the retired permission flag and any remaining legacy notification
-- records/backfill function. Tasks, progress notes, leave records, and the
-- personal activity calendar remain intact.
-- Historical migrations 020 and 025 stay in the existing migration chain.

BEGIN;

DROP FUNCTION IF EXISTS public.generate_missed_progress_notifications();
DROP TABLE IF EXISTS public.notifications;

ALTER TABLE IF EXISTS public.users
  DROP COLUMN IF EXISTS notifications_access;

COMMIT;
