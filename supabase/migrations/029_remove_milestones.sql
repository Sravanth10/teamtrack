-- =====================================================================
-- Migration 029: Remove the retired milestones feature
-- =====================================================================
-- Run after deploying the frontend that removes milestone tabs and actions.
-- Deletes saved milestone summaries and their table-owned policies, indexes,
-- and constraints. Original tasks and task_updates (progress notes) remain.
-- Historical migration 005 stays in place for the existing migration chain.

BEGIN;

DROP TABLE IF EXISTS public.milestones;

COMMIT;
