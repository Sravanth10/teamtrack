-- Only admin-provisioned accounts carrying this app_metadata flag are affected.
BEGIN;

CREATE OR REPLACE FUNCTION public.account_password_change_required()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT coalesce((SELECT raw_app_meta_data ->> 'teamtrack_password_change_required' = 'true'
    FROM auth.users WHERE id = auth.uid()), false);
$$;
REVOKE ALL ON FUNCTION public.account_password_change_required() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.account_password_change_required() TO authenticated, service_role;

-- Only a real native Auth password update completes onboarding. Editing profile
-- data, user_metadata, browser state or a stale JWT cannot clear the requirement.
CREATE OR REPLACE FUNCTION public.complete_imported_account_password_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF OLD.raw_app_meta_data ->> 'teamtrack_password_change_required' = 'true'
    AND NEW.encrypted_password IS DISTINCT FROM OLD.encrypted_password
    AND coalesce(NEW.encrypted_password, '') <> '' THEN
    NEW.raw_app_meta_data := coalesce(NEW.raw_app_meta_data, '{}'::jsonb)
      || jsonb_build_object('teamtrack_password_change_required', false,
                           'teamtrack_password_changed_at', now());
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.complete_imported_account_password_change() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS teamtrack_complete_first_password_change ON auth.users;
CREATE TRIGGER teamtrack_complete_first_password_change
  BEFORE UPDATE OF encrypted_password ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.complete_imported_account_password_change();

-- Combine with existing permissive policies; keep the user's own profile
-- readable so the first-login page can show their name. No profile writes or
-- application data access are allowed until the password has been changed.
DO $$
DECLARE app_table text;
BEGIN
  FOR app_table IN SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND rowsecurity = true
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS "Complete first login before access" ON public.%I', app_table);
    EXECUTE format('DROP POLICY IF EXISTS "First login profile read" ON public.%I', app_table);
    EXECUTE format('DROP POLICY IF EXISTS "First login profile insert" ON public.%I', app_table);
    EXECUTE format('DROP POLICY IF EXISTS "First login profile update" ON public.%I', app_table);
    EXECUTE format('DROP POLICY IF EXISTS "First login profile delete" ON public.%I', app_table);
    IF app_table = 'users' THEN
      EXECUTE 'CREATE POLICY "First login profile read" ON public.users AS RESTRICTIVE FOR SELECT TO authenticated
        USING (NOT (SELECT public.account_password_change_required()) OR id = (SELECT auth.uid()))';
      EXECUTE 'CREATE POLICY "First login profile insert" ON public.users AS RESTRICTIVE FOR INSERT TO authenticated
        WITH CHECK (NOT (SELECT public.account_password_change_required()))';
      EXECUTE 'CREATE POLICY "First login profile update" ON public.users AS RESTRICTIVE FOR UPDATE TO authenticated
        USING (NOT (SELECT public.account_password_change_required()))
        WITH CHECK (NOT (SELECT public.account_password_change_required()))';
      EXECUTE 'CREATE POLICY "First login profile delete" ON public.users AS RESTRICTIVE FOR DELETE TO authenticated
        USING (NOT (SELECT public.account_password_change_required()))';
    ELSE
      EXECUTE format('CREATE POLICY "Complete first login before access" ON public.%I AS RESTRICTIVE FOR ALL TO authenticated
        USING (NOT (SELECT public.account_password_change_required()))
        WITH CHECK (NOT (SELECT public.account_password_change_required()))', app_table);
    END IF;
  END LOOP;
END;
$$;
NOTIFY pgrst, 'reload schema';
COMMIT;
