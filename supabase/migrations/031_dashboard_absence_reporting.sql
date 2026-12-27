-- Dashboard leave/WFO reporting. Existing member forms and leave rows are kept.
-- Apply this migration before using the new dashboard reporting action.
BEGIN;

ALTER TABLE public.tasks
  ALTER COLUMN team_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS leave_lab_id uuid REFERENCES public.labs(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS leave_report_id uuid,
  ADD COLUMN IF NOT EXISTS reported_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reported_by_name text,
  ADD COLUMN IF NOT EXISTS reported_by_employee_id text;

ALTER TABLE public.tasks DROP CONSTRAINT IF EXISTS tasks_workspace_or_absence;
ALTER TABLE public.tasks ADD CONSTRAINT tasks_workspace_or_absence
  CHECK (team_id IS NOT NULL OR (title = 'Leave' AND leave_lab_id IS NOT NULL));

CREATE INDEX IF NOT EXISTS tasks_dashboard_absence_lab_date_idx
  ON public.tasks (leave_lab_id, created_at DESC) WHERE title = 'Leave' AND team_id IS NULL;
CREATE INDEX IF NOT EXISTS tasks_absence_subject_date_idx
  ON public.tasks (created_by, created_at) WHERE title = 'Leave';

-- Reporting permissions depend on these server-owned account attributes.
-- Ordinary self-profile edits must not permit self-promotion or self-approval.
CREATE OR REPLACE FUNCTION public.protect_absence_reporting_roles()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  actor_role text;
  actor_status text;
BEGIN
  IF auth.uid() IS NULL THEN RETURN NEW; END IF; -- trusted SQL/service maintenance
  IF NEW.role IS NOT DISTINCT FROM OLD.role
    AND NEW.approved_status IS NOT DISTINCT FROM OLD.approved_status THEN RETURN NEW; END IF;
  SELECT role, approved_status INTO actor_role, actor_status FROM public.users WHERE id = auth.uid();
  IF actor_status IS DISTINCT FROM 'approved' OR coalesce(actor_role, '') NOT IN ('admin', 'supervisor') THEN
    RAISE EXCEPTION 'Only approved lead admins and supervisors can change roles or approval status.' USING ERRCODE = '42501';
  END IF;
  IF actor_role <> 'supervisor' AND (OLD.role = 'supervisor' OR NEW.role = 'supervisor') THEN
    RAISE EXCEPTION 'Only supervisors can grant or change the supervisor role.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS protect_absence_reporting_roles ON public.users;
CREATE TRIGGER protect_absence_reporting_roles BEFORE UPDATE OF role, approved_status ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.protect_absence_reporting_roles();

CREATE OR REPLACE FUNCTION public.can_report_absence(p_subject_id uuid, p_lab_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.users actor
    JOIN public.users subject ON subject.id = p_subject_id
    JOIN public.labs lab ON lab.id = p_lab_id
    WHERE actor.id = auth.uid()
      AND actor.approved_status = 'approved' AND subject.approved_status = 'approved'
      AND (
        (actor.role = 'supervisor' AND (subject.id = actor.id OR subject.role IN ('admin', 'member')))
        OR (actor.role = 'admin' AND (subject.id = actor.id OR subject.role = 'member')
          AND EXISTS (SELECT 1 FROM public.lab_admins a WHERE a.user_id = actor.id AND a.lab_id = lab.id))
        OR (actor.role = 'member' AND subject.id = actor.id)
      )
      AND (
        (subject.id = actor.id AND actor.role IN ('admin', 'supervisor'))
        OR (subject.role = 'admin' AND EXISTS (
          SELECT 1 FROM public.lab_admins a WHERE a.user_id = subject.id AND a.lab_id = lab.id))
        OR (subject.role = 'member' AND EXISTS (
          SELECT 1 FROM public.team_members m JOIN public.teams t ON t.id = m.team_id
          WHERE m.user_id = subject.id AND t.lab_id = lab.id))
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.can_view_dashboard_absence(p_subject_id uuid, p_lab_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.users actor
    WHERE actor.id = auth.uid() AND actor.approved_status = 'approved'
      AND (actor.id = p_subject_id OR actor.role = 'supervisor'
        OR (actor.role = 'admin' AND EXISTS (
          SELECT 1 FROM public.lab_admins a WHERE a.user_id = actor.id AND a.lab_id = p_lab_id)))
  );
$$;

CREATE OR REPLACE FUNCTION public.get_absence_reporting_labs()
RETURNS TABLE (id uuid, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT lab.id, lab.name FROM public.labs lab
  JOIN public.users actor ON actor.id = auth.uid()
  WHERE actor.approved_status = 'approved' AND (
    actor.role = 'supervisor' OR (actor.role = 'admin' AND EXISTS (
      SELECT 1 FROM public.lab_admins a WHERE a.user_id = actor.id AND a.lab_id = lab.id)))
  ORDER BY lab.name;
$$;

CREATE OR REPLACE FUNCTION public.search_absence_reporting_people(p_lab_id uuid, p_query text DEFAULT '')
RETURNS TABLE (id uuid, name text, employee_id text, role text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT subject.id, subject.name, subject.employee_id, subject.role
  FROM public.users subject
  WHERE subject.id <> auth.uid()
    AND EXISTS (SELECT 1 FROM public.users actor WHERE actor.id = auth.uid()
      AND actor.role IN ('admin', 'supervisor') AND actor.approved_status = 'approved')
    AND public.can_report_absence(subject.id, p_lab_id)
    AND (position(lower(trim(coalesce(p_query, ''))) IN lower(coalesce(subject.name, ''))) > 0
      OR position(lower(trim(coalesce(p_query, ''))) IN lower(coalesce(subject.employee_id, ''))) > 0)
  ORDER BY subject.name NULLS LAST, subject.id LIMIT 50;
$$;

-- Enforce the same hierarchy on direct task writes, not just the dashboard RPC.
-- The submitter is derived from the signed-in user; caller-supplied audit fields
-- are overwritten on creation and cannot be rewritten later.
CREATE OR REPLACE FUNCTION public.enforce_absence_reporting()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  actor_id uuid := auth.uid();
  actor public.users%ROWTYPE;
  lab_id uuid;
BEGIN
  IF actor_id IS NULL THEN RETURN NEW; END IF; -- trusted SQL/service maintenance
  IF TG_OP = 'UPDATE' AND OLD.title = 'Leave' THEN
    IF NEW.title IS DISTINCT FROM OLD.title OR NEW.created_by IS DISTINCT FROM OLD.created_by
      OR NEW.team_id IS DISTINCT FROM OLD.team_id OR NEW.leave_lab_id IS DISTINCT FROM OLD.leave_lab_id
      OR NEW.leave_report_id IS DISTINCT FROM OLD.leave_report_id
      OR NEW.reported_by IS DISTINCT FROM OLD.reported_by
      OR NEW.reported_by_name IS DISTINCT FROM OLD.reported_by_name
      OR NEW.reported_by_employee_id IS DISTINCT FROM OLD.reported_by_employee_id THEN
      RAISE EXCEPTION 'The person, location, and reporting identity of a leave cannot be changed.' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF NEW.title <> 'Leave' THEN RETURN NEW; END IF;

  SELECT * INTO actor FROM public.users WHERE id = actor_id;
  IF NEW.team_id IS NOT NULL THEN
    SELECT t.lab_id INTO lab_id FROM public.teams t WHERE t.id = NEW.team_id;
    IF NEW.leave_lab_id IS NOT NULL AND NEW.leave_lab_id IS DISTINCT FROM lab_id THEN
      RAISE EXCEPTION 'The Build Team does not match the workspace.' USING ERRCODE = '42501';
    END IF;
  ELSE
    lab_id := NEW.leave_lab_id;
  END IF;
  IF NOT public.can_report_absence(NEW.created_by, lab_id) THEN
    RAISE EXCEPTION 'You cannot report leave or WFO for this person in this Build Team.' USING ERRCODE = '42501';
  END IF;
  IF actor.role = 'member' AND (NEW.team_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.team_members m WHERE m.team_id = NEW.team_id AND m.user_id = actor_id)) THEN
    RAISE EXCEPTION 'Members can report only their own absence in their workspace.' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'INSERT' OR OLD.title <> 'Leave' THEN
    NEW.reported_by := actor_id;
    NEW.reported_by_name := coalesce(nullif(trim(actor.name), ''), actor.email);
    NEW.reported_by_employee_id := actor.employee_id;
    NEW.leave_lab_id := lab_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS enforce_absence_reporting ON public.tasks;
CREATE TRIGGER enforce_absence_reporting BEFORE INSERT OR UPDATE ON public.tasks
  FOR EACH ROW EXECUTE FUNCTION public.enforce_absence_reporting();

DROP POLICY IF EXISTS "Subjects can view dashboard absences" ON public.tasks;
CREATE POLICY "Subjects can view dashboard absences" ON public.tasks FOR SELECT TO authenticated
  USING (title = 'Leave' AND team_id IS NULL AND created_by = auth.uid());
DROP POLICY IF EXISTS "Subjects can cancel own dashboard absences" ON public.tasks;
CREATE POLICY "Subjects can cancel own dashboard absences" ON public.tasks FOR DELETE TO authenticated
  USING (title = 'Leave' AND team_id IS NULL AND created_by = auth.uid());
DROP POLICY IF EXISTS "Scope dashboard absence reads" ON public.tasks;
CREATE POLICY "Scope dashboard absence reads" ON public.tasks AS RESTRICTIVE FOR SELECT TO authenticated
  USING (team_id IS NOT NULL OR public.can_view_dashboard_absence(created_by, leave_lab_id));
DROP POLICY IF EXISTS "Scope dashboard absence deletes" ON public.tasks;
DROP POLICY IF EXISTS "Scope absence deletes" ON public.tasks;
CREATE POLICY "Scope absence deletes" ON public.tasks AS RESTRICTIVE FOR DELETE TO authenticated
  USING (title <> 'Leave' OR public.can_report_absence(created_by, coalesce(leave_lab_id,
    (SELECT t.lab_id FROM public.teams t WHERE t.id = tasks.team_id))));

CREATE OR REPLACE FUNCTION public.report_dashboard_absence(
  p_subject_id uuid, p_lab_id uuid, p_type text, p_subtype text,
  p_leave_id text, p_discussed_with text, p_approved_by text,
  p_reason text, p_date_from date, p_date_to date
)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  report_id uuid := gen_random_uuid();
  lab_name text;
  discussed text;
  approved text;
  contact_id text;
  contact_label text;
  description_text text;
  idx integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid()
    AND role IN ('admin', 'supervisor') AND approved_status = 'approved')
    OR NOT public.can_report_absence(p_subject_id, p_lab_id) THEN
    RAISE EXCEPTION 'You cannot report leave or WFO for this person in this Build Team.' USING ERRCODE = '42501';
  END IF;
  IF p_type IS NULL OR p_subtype IS NULL OR NOT (
    (p_type = 'leave' AND p_subtype IN ('Casual Leave', 'Sick Leave', 'Earned Leave'))
    OR (p_type = 'wfo exception' AND p_subtype IN ('WFH - personal flexibility', 'Other WFO exceptions'))
  ) THEN RAISE EXCEPTION 'Select a valid leave or WFO type.'; END IF;
  IF p_type = 'leave' AND coalesce(trim(p_leave_id), '') = '' THEN
    RAISE EXCEPTION 'Leave ID is required.';
  END IF;
  IF coalesce(trim(p_reason), '') = '' THEN RAISE EXCEPTION 'Reason / Description is required.'; END IF;
  IF p_date_from IS NULL OR p_date_to IS NULL OR p_date_to < p_date_from
    OR extract(isodow FROM p_date_from) > 5 OR extract(isodow FROM p_date_to) > 5 THEN
    RAISE EXCEPTION 'Choose a valid date range with working days as its start and end.';
  END IF;

  SELECT lower(trim(name)) INTO lab_name FROM public.labs WHERE id = p_lab_id;
  FOR idx IN 1..2 LOOP
    contact_id := CASE idx WHEN 1 THEN p_discussed_with ELSE p_approved_by END;
    contact_label := CASE
      WHEN lab_name = 'stellar' AND contact_id = '124114' THEN 'Manjula Menon (124114)'
      WHEN lab_name = 'stellar' AND contact_id = '2170725' THEN 'Sanitha M.A (2170725)'
      WHEN lab_name = 'stride' AND contact_id = '1520802' THEN 'Priyanka Tota (1520802)'
      WHEN lab_name = 'stride' AND contact_id = '118524' THEN 'Veera Mudi Reddy (118524)'
      WHEN lab_name IN ('stellar', 'stride') AND contact_id = '117133' THEN 'Hema Vijayam (117133)'
      ELSE NULL END;
    IF contact_label IS NULL THEN RAISE EXCEPTION 'Select Discussed With and Approved By from this Build Team''s contacts.'; END IF;
    IF idx = 1 THEN discussed := contact_label; ELSE approved := contact_label; END IF;
  END LOOP;
  description_text := '[Type: ' || upper(p_type) || '] [Subtype: ' || p_subtype || ']'
    || CASE WHEN p_type = 'leave' THEN ' [Leave ID: ' || trim(p_leave_id) || ']' ELSE '' END
    || ' [Discussed With: ' || discussed || '] [Approved By: ' || approved || '] Reason: ' || trim(p_reason);

  -- Keep the existing per-working-day Leave task format so calendars, absence
  -- checks, and exports attribute the absence to its subject, not its reporter.
  INSERT INTO public.tasks (team_id, title, description, status, created_by, created_at, leave_lab_id, leave_report_id)
  SELECT NULL, 'Leave', description_text, 'Blocked', p_subject_id,
    (day::date + time '12:00') AT TIME ZONE 'UTC', p_lab_id, report_id
  FROM generate_series(p_date_from::timestamp, p_date_to::timestamp, interval '1 day') day
  WHERE extract(isodow FROM day) <= 5;
  RETURN report_id;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_absence_reporting() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.protect_absence_reporting_roles() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.can_report_absence(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_view_dashboard_absence(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_absence_reporting_labs() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.search_absence_reporting_people(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.report_dashboard_absence(uuid, uuid, text, text, text, text, text, text, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_report_absence(uuid, uuid), public.can_view_dashboard_absence(uuid, uuid),
  public.get_absence_reporting_labs(), public.search_absence_reporting_people(uuid, text),
  public.report_dashboard_absence(uuid, uuid, text, text, text, text, text, text, date, date) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
