-- Small versioned image files keep logo bytes out of database API responses.
BEGIN;
INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
VALUES('build-team-logos','build-team-logos',true,204800,ARRAY['image/webp','image/png','image/jpeg'])
ON CONFLICT(id) DO UPDATE SET public=true,file_size_limit=204800,allowed_mime_types=EXCLUDED.allowed_mime_types;

CREATE OR REPLACE FUNCTION public.can_manage_build_team_logo(p_object_name text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT NOT public.account_password_change_required() AND EXISTS(
    SELECT 1 FROM public.users u JOIN public.labs l ON l.id::text=split_part(p_object_name,'/',1)
    WHERE u.id=auth.uid() AND u.role='supervisor' AND u.approved_status='approved'
      AND p_object_name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.(webp|png|jpg)$'
  );
$$;
REVOKE ALL ON FUNCTION public.can_manage_build_team_logo(text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.can_manage_build_team_logo(text) TO authenticated;

DROP POLICY IF EXISTS "Supervisors upload build team logos" ON storage.objects;
CREATE POLICY "Supervisors upload build team logos" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK(bucket_id='build-team-logos' AND public.can_manage_build_team_logo(name));
DROP POLICY IF EXISTS "Supervisors read logo metadata" ON storage.objects;
CREATE POLICY "Supervisors read logo metadata" ON storage.objects FOR SELECT TO authenticated
  USING(bucket_id='build-team-logos' AND public.can_manage_build_team_logo(name));
DROP POLICY IF EXISTS "Supervisors remove old build team logos" ON storage.objects;
CREATE POLICY "Supervisors remove old build team logos" ON storage.objects FOR DELETE TO authenticated
  USING(bucket_id='build-team-logos' AND public.can_manage_build_team_logo(name));

-- Only short HTTPS references may be saved by the application going forward.
CREATE OR REPLACE FUNCTION public.keep_build_team_logo_reference_small()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.logo_url IS NOT NULL AND (octet_length(NEW.logo_url)>2048 OR NEW.logo_url !~ '^https://') THEN
    RAISE EXCEPTION 'Upload a compressed logo file instead of saving embedded image data.';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.keep_build_team_logo_reference_small() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS keep_build_team_logo_reference_small ON public.labs;
CREATE TRIGGER keep_build_team_logo_reference_small BEFORE INSERT OR UPDATE OF logo_url ON public.labs
  FOR EACH ROW EXECUTE FUNCTION public.keep_build_team_logo_reference_small();
NOTIFY pgrst,'reload schema';
COMMIT;
