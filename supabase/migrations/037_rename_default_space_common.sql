-- Rename the default spaces without changing their category, IDs or memberships.
BEGIN;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.teams old_space JOIN public.teams common_space
      ON common_space.lab_id = old_space.lab_id AND common_space.id <> old_space.id
    WHERE lower(trim(old_space.name)) = 'general' AND old_space.category = 'general'
      AND lower(trim(common_space.name)) = 'common'
  ) THEN
    RAISE EXCEPTION 'A Common space already exists in a Build Team with a General space. Resolve the name conflict before renaming.';
  END IF;
END;
$$;

UPDATE public.teams
SET name = 'Common',
    description = regexp_replace(description, '^General team space for ', 'Common team space for ', 'i')
WHERE lower(trim(name)) = 'general' AND category = 'general';

COMMIT;
