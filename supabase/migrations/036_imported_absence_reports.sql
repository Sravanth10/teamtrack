-- Historical reports retain source values even when a date/total is uncertain.
-- Only recorded/verified, allocated reports produce calendar task rows.
BEGIN;

CREATE TABLE IF NOT EXISTS public.imported_absence_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE CASCADE,
  absence_type text NOT NULL CHECK (absence_type IN ('leave','wfo exception','holiday')),
  subtype text, date_from date, date_to date, total_days numeric(8,2),
  day_basis text NOT NULL DEFAULT 'working' CHECK (day_basis IN ('working','calendar','custom')),
  day_allocations jsonb NOT NULL DEFAULT '{}'::jsonb,
  reason text, applied_in_ultimatix text CHECK (applied_in_ultimatix IN ('yes','no')),
  description text NOT NULL DEFAULT '',
  review_status text NOT NULL DEFAULT 'recorded' CHECK (review_status IN ('recorded','needs_verification','verified','cancelled')),
  review_issues text[] NOT NULL DEFAULT '{}', verification_note text,
  source_file text NOT NULL, source_sheet text NOT NULL, source_row integer NOT NULL,
  source_digest text NOT NULL, source_values jsonb NOT NULL,
  import_key text NOT NULL UNIQUE,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL, updated_by_name text,
  verified_by uuid REFERENCES auth.users(id) ON DELETE SET NULL, verified_at timestamptz
);
CREATE INDEX IF NOT EXISTS imported_absences_subject_idx ON public.imported_absence_reports(subject_id, date_from);
CREATE INDEX IF NOT EXISTS imported_absences_lab_idx ON public.imported_absence_reports(lab_id, review_status);
ALTER TABLE public.imported_absence_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.imported_absence_reports FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.imported_absence_reports TO authenticated;
GRANT ALL ON public.imported_absence_reports TO service_role;
DROP POLICY IF EXISTS "Read scoped imported absences" ON public.imported_absence_reports;
CREATE POLICY "Read scoped imported absences" ON public.imported_absence_reports FOR SELECT TO authenticated
  USING (NOT (SELECT public.account_password_change_required()) AND public.can_view_dashboard_absence(subject_id, lab_id));

CREATE TABLE IF NOT EXISTS public.imported_absence_edits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL REFERENCES public.imported_absence_reports(id) ON DELETE CASCADE,
  edited_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  edited_by_name text, edited_at timestamptz NOT NULL DEFAULT now(),
  previous_values jsonb NOT NULL, new_values jsonb NOT NULL
);
ALTER TABLE public.imported_absence_edits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.imported_absence_edits FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.imported_absence_edits TO service_role;

ALTER TABLE public.tasks
  ADD COLUMN IF NOT EXISTS imported_absence_report_id uuid REFERENCES public.imported_absence_reports(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS absence_day_fraction numeric(3,2) NOT NULL DEFAULT 1 CHECK (absence_day_fraction > 0 AND absence_day_fraction <= 1);
CREATE INDEX IF NOT EXISTS tasks_imported_absence_idx ON public.tasks(imported_absence_report_id) WHERE imported_absence_report_id IS NOT NULL;

-- Clients edit the canonical report through the checked RPC, never its task rows.
DROP POLICY IF EXISTS "Imported absence tasks insert through report" ON public.tasks;
CREATE POLICY "Imported absence tasks insert through report" ON public.tasks AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (imported_absence_report_id IS NULL);
DROP POLICY IF EXISTS "Imported absence tasks update through report" ON public.tasks;
CREATE POLICY "Imported absence tasks update through report" ON public.tasks AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (imported_absence_report_id IS NULL) WITH CHECK (imported_absence_report_id IS NULL);
DROP POLICY IF EXISTS "Imported absence tasks delete through report" ON public.tasks;
CREATE POLICY "Imported absence tasks delete through report" ON public.tasks AS RESTRICTIVE FOR DELETE TO authenticated
  USING (imported_absence_report_id IS NULL);

CREATE OR REPLACE FUNCTION public.imported_absence_allocations(p_from date, p_to date, p_total numeric, p_basis text, p_custom jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE allocation jsonb := '{}'::jsonb; item record; value numeric; day date; allocated numeric := 0;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 366 OR p_total IS NULL OR p_total <= 0 THEN
    RAISE EXCEPTION 'Verification requires valid dates (at most 367 days) and a positive day total.';
  END IF;
  IF p_basis = 'custom' THEN
    IF jsonb_typeof(p_custom) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Provide a daily allocation.'; END IF;
    FOR item IN SELECT * FROM jsonb_each(p_custom) LOOP
      IF item.key !~ '^\d{4}-\d{2}-\d{2}$' OR jsonb_typeof(item.value) <> 'number' THEN RAISE EXCEPTION 'Invalid daily allocation.'; END IF;
      day := item.key::date; value := item.value::text::numeric;
      IF day < p_from OR day > p_to OR value NOT IN (0,0.5,1) THEN RAISE EXCEPTION 'Daily allocations must be 0, 0.5 or 1 within the report dates.'; END IF;
      IF value > 0 THEN allocation := allocation || jsonb_build_object(item.key, value); allocated := allocated + value; END IF;
    END LOOP;
  ELSIF p_from = p_to AND p_total IN (0.5,1) THEN
    allocation := jsonb_build_object(p_from::text, p_total); allocated := p_total;
  ELSIF p_basis IN ('working','calendar') THEN
    FOR day IN SELECT generate_series(p_from::timestamp,p_to::timestamp,interval '1 day')::date LOOP
      IF p_basis = 'calendar' OR extract(isodow FROM day) <= 5 THEN
        allocation := allocation || jsonb_build_object(day::text, 1); allocated := allocated + 1;
      END IF;
    END LOOP;
  ELSE RAISE EXCEPTION 'Select a valid day-count basis.';
  END IF;
  IF allocated <> p_total THEN RAISE EXCEPTION 'The daily allocation totals % days; the report states %. Use custom allocation for excluded days or half days.', allocated, p_total; END IF;
  RETURN allocation;
END;
$$;
REVOKE ALL ON FUNCTION public.imported_absence_allocations(date,date,numeric,text,jsonb) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.prepare_imported_absence()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  NEW.description := '[Type: ' || upper(NEW.absence_type) || ']'
    || CASE WHEN NEW.subtype IS NOT NULL THEN ' [Subtype: ' || NEW.subtype || ']' ELSE '' END
    || CASE WHEN NEW.applied_in_ultimatix IS NOT NULL THEN ' [Applied in Ultimatix: ' || initcap(NEW.applied_in_ultimatix) || ']' ELSE '' END
    || ' Reason: ' || coalesce(NEW.reason, '');
  IF NEW.review_status IN ('recorded','verified') THEN
    NEW.day_allocations := public.imported_absence_allocations(NEW.date_from,NEW.date_to,NEW.total_days,NEW.day_basis,NEW.day_allocations);
  ELSE NEW.day_allocations := '{}'::jsonb; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS prepare_imported_absence ON public.imported_absence_reports;
CREATE TRIGGER prepare_imported_absence BEFORE INSERT OR UPDATE ON public.imported_absence_reports
  FOR EACH ROW EXECUTE FUNCTION public.prepare_imported_absence();

CREATE OR REPLACE FUNCTION public.sync_imported_absence_days()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  DELETE FROM public.tasks WHERE imported_absence_report_id = NEW.id;
  IF NEW.review_status IN ('recorded','verified') THEN
    INSERT INTO public.tasks(team_id,title,description,status,created_by,created_at,leave_lab_id,leave_report_id,imported_absence_report_id,absence_day_fraction)
    SELECT NULL,'Leave',NEW.description,'Blocked',NEW.subject_id,
      (item.key::date + time '12:00') AT TIME ZONE 'UTC',NEW.lab_id,NEW.id,NEW.id,item.value::text::numeric
    FROM jsonb_each(NEW.day_allocations) item;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS sync_imported_absence_days ON public.imported_absence_reports;
CREATE TRIGGER sync_imported_absence_days AFTER INSERT OR UPDATE ON public.imported_absence_reports
  FOR EACH ROW EXECUTE FUNCTION public.sync_imported_absence_days();

-- Preserve the existing task rules, allowing only nested canonical-report
-- projection inserts to represent a member's imported absence without a team.
CREATE OR REPLACE FUNCTION public.enforce_absence_reporting()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE actor_id uuid := auth.uid(); actor public.users%ROWTYPE; report_lab_id uuid;
BEGIN
  IF actor_id IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.title = 'Leave' THEN
    IF NEW.title IS DISTINCT FROM OLD.title OR NEW.created_by IS DISTINCT FROM OLD.created_by
      OR NEW.team_id IS DISTINCT FROM OLD.team_id OR NEW.leave_lab_id IS DISTINCT FROM OLD.leave_lab_id
      OR NEW.leave_report_id IS DISTINCT FROM OLD.leave_report_id
      OR NEW.reported_by IS DISTINCT FROM OLD.reported_by OR NEW.reported_by_name IS DISTINCT FROM OLD.reported_by_name
      OR NEW.reported_by_employee_id IS DISTINCT FROM OLD.reported_by_employee_id
      OR NEW.imported_absence_report_id IS DISTINCT FROM OLD.imported_absence_report_id THEN
      RAISE EXCEPTION 'The person, location, and reporting identity of a leave cannot be changed.' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF NEW.title <> 'Leave' THEN RETURN NEW; END IF;
  SELECT * INTO actor FROM public.users WHERE id = actor_id;
  IF NEW.team_id IS NOT NULL THEN
    SELECT t.lab_id INTO report_lab_id FROM public.teams t WHERE t.id = NEW.team_id;
    IF NEW.leave_lab_id IS NOT NULL AND NEW.leave_lab_id IS DISTINCT FROM report_lab_id THEN
      RAISE EXCEPTION 'The Build Team does not match the workspace.' USING ERRCODE = '42501';
    END IF;
  ELSE report_lab_id := NEW.leave_lab_id; END IF;
  IF NOT public.can_report_absence(NEW.created_by,report_lab_id) THEN
    RAISE EXCEPTION 'You cannot report leave or WFO for this person in this Build Team.' USING ERRCODE = '42501';
  END IF;
  IF NEW.imported_absence_report_id IS NOT NULL AND (pg_trigger_depth() < 2 OR NOT EXISTS (
    SELECT 1 FROM public.imported_absence_reports r WHERE r.id = NEW.imported_absence_report_id
      AND r.id = NEW.leave_report_id AND r.subject_id = NEW.created_by AND r.lab_id = report_lab_id
      AND r.description = NEW.description AND r.review_status IN ('recorded','verified')
      AND (r.day_allocations ->> ((NEW.created_at AT TIME ZONE 'UTC')::date)::text)::numeric = NEW.absence_day_fraction
  )) THEN RAISE EXCEPTION 'Edit the imported absence report instead of its calendar rows.' USING ERRCODE = '42501'; END IF;
  IF actor.role = 'member' AND NEW.imported_absence_report_id IS NULL AND (NEW.team_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.team_members m WHERE m.team_id = NEW.team_id AND m.user_id = actor_id)) THEN
    RAISE EXCEPTION 'Members can report only their own absence in their workspace.' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'INSERT' OR OLD.title <> 'Leave' THEN
    NEW.reported_by := actor_id; NEW.reported_by_name := coalesce(nullif(trim(actor.name),''),actor.email);
    NEW.reported_by_employee_id := actor.employee_id; NEW.leave_lab_id := report_lab_id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.edit_imported_absence(p_id uuid,p_expected_version integer,p_changes jsonb)
RETURNS public.imported_absence_reports LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE previous public.imported_absence_reports%ROWTYPE; edited public.imported_absence_reports%ROWTYPE; actor_name text; key text;
BEGIN
  IF auth.uid() IS NULL OR public.account_password_change_required() OR NOT EXISTS (
    SELECT 1 FROM public.users WHERE id=auth.uid() AND approved_status='approved'
  ) THEN RAISE EXCEPTION 'Sign in with an approved account to edit this report.' USING ERRCODE='42501'; END IF;
  SELECT * INTO previous FROM public.imported_absence_reports WHERE id=p_id FOR UPDATE;
  IF NOT FOUND OR NOT public.can_report_absence(previous.subject_id,previous.lab_id) THEN
    RAISE EXCEPTION 'You cannot edit this person''s absence report.' USING ERRCODE='42501';
  END IF;
  IF p_expected_version IS DISTINCT FROM previous.version THEN RAISE EXCEPTION 'This report was edited by someone else. Refresh and try again.' USING ERRCODE='40001'; END IF;
  IF jsonb_typeof(p_changes) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Provide report changes.'; END IF;
  FOR key IN SELECT jsonb_object_keys(p_changes) LOOP
    IF key NOT IN ('absence_type','subtype','date_from','date_to','total_days','day_basis','day_allocations','reason','applied_in_ultimatix','review_status','verification_note') THEN
      RAISE EXCEPTION 'This report field cannot be changed: %',key;
    END IF;
  END LOOP;
  edited := jsonb_populate_record(previous,p_changes);
  IF edited.total_days IS NOT NULL AND (edited.total_days <= 0 OR mod(edited.total_days,0.5) <> 0) THEN
    RAISE EXCEPTION 'Enter a positive day total in half-day increments.';
  END IF;
  IF edited.absence_type NOT IN ('leave','wfo exception','holiday') OR edited.absence_type IS NULL
    OR edited.day_basis NOT IN ('working','calendar','custom') OR edited.day_basis IS NULL
    OR edited.review_status NOT IN ('recorded','needs_verification','verified','cancelled') OR edited.review_status IS NULL THEN RAISE EXCEPTION 'Select valid report options.'; END IF;
  IF edited.subtype IS NOT NULL AND NOT (
    (edited.absence_type='leave' AND edited.subtype IN ('Casual Leave','Sick Leave','Earned Leave'))
    OR (edited.absence_type='wfo exception' AND edited.subtype IN ('WFH - personal flexibility','Other WFO exceptions'))
    OR (edited.absence_type='holiday' AND edited.subtype IN ('Flexi Holidays','SWON Holidays'))
  ) THEN RAISE EXCEPTION 'Choose a valid absence subtype or leave it unspecified.'; END IF;
  IF edited.applied_in_ultimatix IS NOT NULL AND edited.applied_in_ultimatix NOT IN ('yes','no') THEN RAISE EXCEPTION 'Ultimatix must be Yes, No or unknown.'; END IF;
  IF edited.review_status IN ('verified','cancelled') AND coalesce(trim(edited.verification_note),'')='' THEN RAISE EXCEPTION 'Add a verification note explaining the correction or cancellation.'; END IF;
  SELECT coalesce(nullif(trim(name),''),email) INTO actor_name FROM public.users WHERE id=auth.uid();
  UPDATE public.imported_absence_reports SET absence_type=edited.absence_type,subtype=edited.subtype,
    date_from=edited.date_from,date_to=edited.date_to,total_days=edited.total_days,day_basis=edited.day_basis,day_allocations=edited.day_allocations,
    reason=edited.reason,applied_in_ultimatix=edited.applied_in_ultimatix,review_status=edited.review_status,
    review_issues=CASE WHEN edited.review_status='needs_verification' THEN previous.review_issues ELSE '{}'::text[] END,
    verification_note=edited.verification_note,version=version+1,updated_at=now(),updated_by=auth.uid(),updated_by_name=actor_name,
    verified_by=CASE WHEN edited.review_status='verified' THEN auth.uid() ELSE NULL END,
    verified_at=CASE WHEN edited.review_status='verified' THEN now() ELSE NULL END
  WHERE id=p_id RETURNING * INTO edited;
  INSERT INTO public.imported_absence_edits(report_id,edited_by,edited_by_name,previous_values,new_values)
    VALUES(p_id,auth.uid(),actor_name,to_jsonb(previous),to_jsonb(edited));
  RETURN edited;
END;
$$;
REVOKE ALL ON FUNCTION public.edit_imported_absence(uuid,integer,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.edit_imported_absence(uuid,integer,jsonb) TO authenticated;
REVOKE ALL ON FUNCTION public.prepare_imported_absence(),public.sync_imported_absence_days() FROM PUBLIC,anon,authenticated;

-- Imported history and its edits never send notification emails.
CREATE OR REPLACE FUNCTION public.enqueue_absence_email()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (SELECT 1 FROM public.absence_email_settings WHERE singleton AND enabled) THEN RETURN NULL; END IF;
  INSERT INTO public.absence_email_outbox(report_id,subject_id,payload)
  SELECT n.leave_report_id,n.created_by,jsonb_build_object(
    'subject_name',u.name,'subject_email',u.email,'employee_id',u.employee_id,'lab_name',l.name,'description',n.description,
    'reported_by_name',n.reported_by_name,'reported_by_employee_id',n.reported_by_employee_id,
    'from_date',min((n.created_at AT TIME ZONE 'UTC')::date),'to_date',max((n.created_at AT TIME ZONE 'UTC')::date),
    'days',count(*),'task_ids',jsonb_agg(n.id ORDER BY n.id))
  FROM new_absence_rows n JOIN public.users u ON u.id=n.created_by JOIN public.labs l ON l.id=n.leave_lab_id
  WHERE n.title='Leave' AND n.leave_report_id IS NOT NULL AND n.imported_absence_report_id IS NULL
    AND n.reported_by=auth.uid() AND upper(coalesce(substring(n.description FROM '^\[Type: ([^]]+)\]'),'')) IN ('LEAVE','WFO EXCEPTION')
  GROUP BY n.leave_report_id,n.created_by,u.name,u.email,u.employee_id,l.name,n.description,n.reported_by_name,n.reported_by_employee_id
  ON CONFLICT(report_id) DO NOTHING;
  RETURN NULL;
END;
$$;
NOTIFY pgrst,'reload schema';
COMMIT;
