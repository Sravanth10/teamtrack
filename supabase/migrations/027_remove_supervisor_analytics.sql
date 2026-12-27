-- =====================================================================
-- Migration 027: Remove retired supervisor analytics
-- =====================================================================
-- Skill Distribution and Department KPIs have been removed from the
-- supervisor dashboard. Historical migrations stay in place; this migration
-- removes the database objects used exclusively by those features.
--
-- employee_skills_data still supplies Individual Category in user profiles.
-- Preserve those rows, categories, and the registration sync trigger.
-- users.skill_level is a separate profile field and remains in use.

BEGIN;

-- Drop the function returning the snapshot row type before its table.
DROP FUNCTION IF EXISTS public.calculate_department_kpi(text);
DROP FUNCTION IF EXISTS public.freeze_past_kpi_months(text);
DROP TABLE IF EXISTS public.department_kpi_snapshots;

-- These imported roster columns were only read by Skill Distribution.
ALTER TABLE IF EXISTS public.employee_skills_data
  DROP COLUMN IF EXISTS skill_level,
  DROP COLUMN IF EXISTS sub_team;

COMMIT;
