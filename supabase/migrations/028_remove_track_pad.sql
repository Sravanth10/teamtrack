-- =====================================================================
-- Migration 028: Remove the retired Track Pad feature
-- =====================================================================
-- Run after deploying the frontend that removes Track Pad.
-- Drops all saved sticky notes and their table-owned policies, constraints,
-- and indexes. Shared team, member, task, and task-update objects are kept.
-- Historical migration 012 stays in place for the existing migration chain.

BEGIN;

DROP TABLE IF EXISTS public.sticky_notes;

COMMIT;
