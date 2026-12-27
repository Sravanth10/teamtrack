-- Supervisors no longer supply Discussed With / Approved By when reporting.
-- Lead-admin validation, reporting scope and existing records are preserved.
BEGIN;

CREATE OR REPLACE FUNCTION public.report_dashboard_absence(
  p_subject_id uuid, p_lab_id uuid, p_type text, p_subtype text,
  p_leave_id text, p_discussed_with text, p_approved_by text,
  p_reason text, p_date_from date, p_date_to date,
  p_applied_in_ultimatix text DEFAULT NULL
)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  report_id uuid := gen_random_uuid();
  actor_role text;
  lab_name text;
  discussed text;
  approved text;
  contact_id text;
  contact_label text;
  description_text text;
  idx integer;
BEGIN
  SELECT role INTO actor_role FROM public.users
    WHERE id = auth.uid() AND approved_status = 'approved';
  IF coalesce(actor_role, '') NOT IN ('admin', 'supervisor')
    OR NOT public.can_report_absence(p_subject_id, p_lab_id) THEN
    RAISE EXCEPTION 'You cannot report leave or WFO for this person in this Build Team.' USING ERRCODE = '42501';
  END IF;
  IF p_type IS NULL OR p_subtype IS NULL OR NOT (
    (p_type = 'leave' AND p_subtype IN ('Casual Leave', 'Sick Leave', 'Earned Leave'))
    OR (p_type = 'wfo exception' AND p_subtype IN ('WFH - personal flexibility', 'Other WFO exceptions'))
  ) THEN RAISE EXCEPTION 'Select a valid leave or WFO type.'; END IF;
  IF p_type = 'wfo exception' AND coalesce(p_applied_in_ultimatix, '') NOT IN ('yes', 'no') THEN
    RAISE EXCEPTION 'Select Yes or No for Applied in Ultimatix.';
  END IF;
  IF p_type = 'leave' AND coalesce(trim(p_leave_id), '') = '' THEN
    RAISE EXCEPTION 'Leave ID is required.';
  END IF;
  IF coalesce(trim(p_reason), '') = '' THEN RAISE EXCEPTION 'Reason / Description is required.'; END IF;
  IF p_date_from IS NULL OR p_date_to IS NULL OR p_date_to < p_date_from
    OR extract(isodow FROM p_date_from) > 5 OR extract(isodow FROM p_date_to) > 5 THEN
    RAISE EXCEPTION 'Choose a valid date range with working days as its start and end.';
  END IF;

  -- The exemption follows the authenticated reporter's database role, never
  -- a caller-supplied role or the role of the person whose leave is recorded.
  IF actor_role <> 'supervisor' THEN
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
  END IF;
  description_text := '[Type: ' || upper(p_type) || '] [Subtype: ' || p_subtype || ']'
    || CASE WHEN p_type = 'leave' THEN ' [Leave ID: ' || trim(p_leave_id) || ']' ELSE '' END
    || CASE WHEN p_type = 'wfo exception' THEN ' [Applied in Ultimatix: '
      || CASE p_applied_in_ultimatix WHEN 'yes' THEN 'Yes' ELSE 'No' END || ']' ELSE '' END
    || CASE WHEN actor_role <> 'supervisor' THEN
      ' [Discussed With: ' || discussed || '] [Approved By: ' || approved || ']' ELSE '' END
    || ' Reason: ' || trim(p_reason);

  INSERT INTO public.tasks (team_id, title, description, status, created_by, created_at, leave_lab_id, leave_report_id)
  SELECT NULL, 'Leave', description_text, 'Blocked', p_subject_id,
    (day::date + time '12:00') AT TIME ZONE 'UTC', p_lab_id, report_id
  FROM generate_series(p_date_from::timestamp, p_date_to::timestamp, interval '1 day') day
  WHERE extract(isodow FROM day) <= 5;
  RETURN report_id;
END;
$$;

REVOKE ALL ON FUNCTION public.report_dashboard_absence(uuid, uuid, text, text, text, text, text, text, date, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.report_dashboard_absence(uuid, uuid, text, text, text, text, text, text, date, date, text) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
