-- Current assignees may edit existing items; staff retain creation and assignment control.
-- Preserve both the legacy writer payload and multi-assignee storage.
BEGIN;

CREATE OR REPLACE FUNCTION public.save_engagement_item_single(p_team_id uuid,p_id uuid,p_expected_version integer,p_changes jsonb)
RETURNS public.engagement_items LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE previous public.engagement_items%ROWTYPE; edited public.engagement_items%ROWTYPE; field text; skill jsonb;
  allowed_skills jsonb := '{"AI Platform & Runtime":["Agent Runtime","Cloud Run","Gemini Enterprise Agent Platform"],"Backend":["Drools","FastAPI","Flask","Google Cloud functions","Microservices","Python","Rest API"],"Data & Databases":["BigQuery","cloudSQL","CosmosDB","Fire Store","Neo4j","NoSQL","PosGresSQL","SQL Lite"],"Frontend":["CSS","HTML","React","React Native","React.js","Streamlit","Tailwind"]}';
  assignee_email text; membership public.team_members%ROWTYPE; can_manage boolean;
BEGIN
  can_manage:=public.can_access_engagement(p_team_id,true);
  IF NOT can_manage AND (p_id IS NULL OR NOT public.can_access_engagement(p_team_id,false)) THEN
    RAISE EXCEPTION 'Only this Build Team''s lead admins and supervisors can create items; current assignees can edit their assigned items.' USING ERRCODE='42501';
  END IF;
  -- Serialize edits within an engagement so concurrent dependency changes cannot create cycles.
  PERFORM 1 FROM public.teams WHERE id=p_team_id AND is_active IS DISTINCT FROM false FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This engagement is archived and read-only.'; END IF;
  IF jsonb_typeof(p_changes) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Provide assignment details.'; END IF;
  FOR field IN SELECT jsonb_object_keys(p_changes) LOOP
    IF field NOT IN ('item_type','title','details','creation_date','target_date','assignee_id','status','priority','severity','parent_id','dependency_ids','tech_skills','additional_info') THEN
      RAISE EXCEPTION 'This assignment field cannot be changed: %',field;
    END IF;
  END LOOP;
  IF p_id IS NOT NULL THEN
    SELECT * INTO previous FROM public.engagement_items WHERE id=p_id AND team_id=p_team_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Assignment item not found in this engagement.'; END IF;
    IF NOT can_manage AND NOT EXISTS(SELECT 1 FROM public.engagement_item_assignees WHERE item_id=p_id AND user_id=auth.uid()) THEN
      RAISE EXCEPTION 'Only current assignees, lead admins and supervisors can edit this item.' USING ERRCODE='42501';
    END IF;
    IF previous.version IS DISTINCT FROM p_expected_version THEN RAISE EXCEPTION 'This item was edited by someone else. Refresh and try again.' USING ERRCODE='40001'; END IF;
  ELSE
    previous.id:=gen_random_uuid(); previous.team_id:=p_team_id;
    previous.creation_date:=CURRENT_DATE; previous.status:='New'; previous.dependency_ids:='{}';
    previous.tech_skills:='[]'; previous.additional_info:='';
  END IF;
  edited:=jsonb_populate_record(previous,p_changes);
  IF NOT can_manage AND edited.assignee_id IS DISTINCT FROM previous.assignee_id THEN
    RAISE EXCEPTION 'Only lead admins and supervisors can change assignees.' USING ERRCODE='42501';
  END IF;
  edited.title:=trim(edited.title); edited.details:=trim(edited.details); edited.additional_info:=coalesce(trim(edited.additional_info),'');
  IF edited.item_type IS NULL OR edited.item_type NOT IN ('Feature','Task','Sub-Task')
    OR edited.status IS NULL OR edited.status NOT IN ('New','In-Progress','On-Hold','Completed','In-Testing','Rejected','Closed')
    OR coalesce(length(edited.title),0) NOT BETWEEN 1 AND 200 OR coalesce(length(edited.details),0) NOT BETWEEN 1 AND 20000 THEN
    RAISE EXCEPTION 'Provide a name, details, valid item type and status.';
  END IF;
  IF edited.creation_date IS NULL OR edited.target_date IS NULL OR edited.target_date<edited.creation_date THEN RAISE EXCEPTION 'Target date must be on or after creation date.'; END IF;
  IF edited.item_type='Sub-Task' THEN
    IF edited.parent_id IS NULL OR edited.parent_id=previous.id OR NOT EXISTS (
      SELECT 1 FROM public.engagement_items i WHERE i.id=edited.parent_id AND i.team_id=p_team_id AND i.item_type IN ('Feature','Task')
    ) THEN RAISE EXCEPTION 'A Sub-Task requires a parent Feature or Task in this engagement.'; END IF;
    IF EXISTS(SELECT 1 FROM public.engagement_items WHERE parent_id=previous.id) THEN RAISE EXCEPTION 'An item with Sub-Tasks cannot itself become a Sub-Task.'; END IF;
  ELSIF edited.parent_id IS NOT NULL THEN RAISE EXCEPTION 'Only Sub-Tasks have a parent item.';
  END IF;
  IF edited.dependency_ids IS NULL OR cardinality(edited.dependency_ids)>200 OR EXISTS(
    SELECT 1 FROM unnest(edited.dependency_ids) d(id) WHERE d.id IS NULL OR d.id=previous.id
      OR NOT EXISTS(SELECT 1 FROM public.engagement_items i WHERE i.id=d.id AND i.team_id=p_team_id AND i.item_type='Feature')
  ) THEN RAISE EXCEPTION 'Dependent features must be other Features in the same engagement.'; END IF;
  SELECT coalesce(array_agg(DISTINCT dependency),'{}') INTO edited.dependency_ids FROM unnest(edited.dependency_ids) dependency;
  IF EXISTS(WITH RECURSIVE reachable(id) AS (
    SELECT unnest(edited.dependency_ids) UNION
    SELECT unnest(i.dependency_ids) FROM public.engagement_items i JOIN reachable r ON i.id=r.id
  ) SELECT 1 FROM reachable WHERE id=previous.id) THEN RAISE EXCEPTION 'These dependencies would create a cycle.'; END IF;
  IF edited.item_type<>'Feature' AND EXISTS(SELECT 1 FROM public.engagement_items WHERE previous.id=ANY(dependency_ids)) THEN
    RAISE EXCEPTION 'Other items depend on this Feature. Remove those dependencies before changing its type.';
  END IF;
  IF edited.tech_skills IS NULL OR jsonb_typeof(edited.tech_skills)<>'array' OR jsonb_array_length(edited.tech_skills)>50 THEN RAISE EXCEPTION 'Choose valid technical skills.'; END IF;
  FOR skill IN SELECT * FROM jsonb_array_elements(edited.tech_skills) LOOP
    IF jsonb_typeof(skill)<>'object' OR NOT coalesce((allowed_skills -> (skill->>'category')) ? (skill->>'skill'),false) THEN RAISE EXCEPTION 'Choose skills from the configured category lists.'; END IF;
  END LOOP;
  IF can_manage AND edited.assignee_id IS NOT NULL THEN
    SELECT candidate.email INTO assignee_email FROM public.get_engagement_assignees(p_team_id) candidate WHERE candidate.id=edited.assignee_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Choose an approved person from this Build Team, or Unassigned.'; END IF;
    SELECT * INTO membership FROM public.team_members m WHERE m.team_id=p_team_id
      AND (m.user_id=edited.assignee_id OR lower(m.email)=lower(assignee_email)) LIMIT 1;
    IF FOUND THEN
      IF membership.user_id IS NULL THEN UPDATE public.team_members SET user_id=edited.assignee_id WHERE id=membership.id;
      ELSIF membership.user_id<>edited.assignee_id THEN RAISE EXCEPTION 'The engagement membership email belongs to a different account.'; END IF;
    ELSE
      INSERT INTO public.team_members(team_id,user_id,email) VALUES(p_team_id,edited.assignee_id,assignee_email);
    END IF;
  END IF;
  IF p_id IS NULL THEN
    INSERT INTO public.engagement_items(id,team_id,item_type,title,details,creation_date,target_date,assignee_id,status,priority,severity,parent_id,dependency_ids,tech_skills,additional_info,created_by,updated_by)
    VALUES(previous.id,p_team_id,edited.item_type,edited.title,edited.details,edited.creation_date,edited.target_date,edited.assignee_id,edited.status,edited.priority,edited.severity,edited.parent_id,edited.dependency_ids,edited.tech_skills,edited.additional_info,auth.uid(),auth.uid())
    RETURNING * INTO edited;
  ELSE
    UPDATE public.engagement_items SET item_type=edited.item_type,title=edited.title,details=edited.details,
      creation_date=edited.creation_date,target_date=edited.target_date,assignee_id=edited.assignee_id,status=edited.status,
      priority=edited.priority,severity=edited.severity,parent_id=edited.parent_id,dependency_ids=edited.dependency_ids,
      tech_skills=edited.tech_skills,additional_info=edited.additional_info,version=version+1,updated_by=auth.uid(),updated_at=now()
    WHERE id=p_id RETURNING * INTO edited;
  END IF;
  RETURN edited;
END;
$$;

CREATE OR REPLACE FUNCTION public.save_engagement_item(p_team_id uuid,p_id uuid,p_expected_version integer,p_changes jsonb)
RETURNS public.engagement_items LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE previous public.engagement_items%ROWTYPE; saved public.engagement_items%ROWTYPE;
  previous_ids uuid[] := '{}'; selected_ids uuid[] := '{}'; primary_id uuid; legacy_id uuid;
  person record; membership public.team_members%ROWTYPE; eligible_count integer; can_manage boolean;
BEGIN
  can_manage:=public.can_access_engagement(p_team_id,true);
  IF NOT can_manage AND (p_id IS NULL OR NOT public.can_access_engagement(p_team_id,false)) THEN
    RAISE EXCEPTION 'Only this Build Team''s lead admins and supervisors can create items; current assignees can edit their assigned items.' USING ERRCODE='42501';
  END IF;
  PERFORM 1 FROM public.teams WHERE id=p_team_id AND is_active IS DISTINCT FROM false FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This engagement is archived and read-only.'; END IF;
  IF jsonb_typeof(p_changes) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Provide assignment details.'; END IF;
  IF p_id IS NOT NULL THEN
    SELECT * INTO previous FROM public.engagement_items WHERE id=p_id AND team_id=p_team_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Assignment item not found in this engagement.'; END IF;
    IF NOT can_manage AND NOT EXISTS(SELECT 1 FROM public.engagement_item_assignees WHERE item_id=p_id AND user_id=auth.uid()) THEN
      RAISE EXCEPTION 'Only current assignees, lead admins and supervisors can edit this item.' USING ERRCODE='42501';
    END IF;
    IF previous.version IS DISTINCT FROM p_expected_version THEN RAISE EXCEPTION 'This item was edited by someone else. Refresh and try again.' USING ERRCODE='40001'; END IF;
    SELECT coalesce(array_agg(a.user_id ORDER BY a.user_id),'{}') INTO previous_ids FROM public.engagement_item_assignees a WHERE a.item_id=p_id;
    IF cardinality(previous_ids)=0 AND previous.assignee_id IS NOT NULL THEN previous_ids:=ARRAY[previous.assignee_id]; END IF;
  END IF;
  IF p_changes ? 'assignee_ids' THEN
    IF jsonb_typeof(p_changes->'assignee_ids') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Choose a list of assignees, or leave it empty for Unassigned.'; END IF;
    SELECT coalesce(array_agg(DISTINCT value::uuid),'{}') INTO selected_ids FROM jsonb_array_elements_text(p_changes->'assignee_ids');
    IF array_position(selected_ids,NULL) IS NOT NULL THEN RAISE EXCEPTION 'Choose valid assignees from this Build Team.'; END IF;
  ELSIF p_changes ? 'assignee_id' THEN
    legacy_id:=(p_changes->>'assignee_id')::uuid;
    IF p_id IS NOT NULL AND legacy_id IS NOT DISTINCT FROM previous.assignee_id THEN selected_ids:=previous_ids;
    ELSIF cardinality(previous_ids)>1 THEN
      RAISE EXCEPTION 'This item has multiple assignees. Use the updated Assignments screen to change them.';
    ELSE selected_ids:=CASE WHEN legacy_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[legacy_id] END;
    END IF;
  ELSE selected_ids:=previous_ids;
  END IF;
  IF NOT can_manage AND (NOT(selected_ids @> previous_ids AND selected_ids <@ previous_ids)
    OR (p_changes ? 'assignee_id' AND (p_changes->>'assignee_id')::uuid IS DISTINCT FROM previous.assignee_id)) THEN
    RAISE EXCEPTION 'Only lead admins and supervisors can change assignees.' USING ERRCODE='42501';
  END IF;
  IF can_manage THEN
  SELECT count(*) INTO eligible_count FROM public.get_engagement_assignees(p_team_id) candidate WHERE candidate.id=ANY(selected_ids);
  IF eligible_count<>cardinality(selected_ids) THEN RAISE EXCEPTION 'Choose approved people from this Build Team, or Unassigned.'; END IF;
  END IF;
  primary_id:=CASE WHEN previous.assignee_id=ANY(selected_ids) THEN previous.assignee_id ELSE selected_ids[1] END;
  SELECT * INTO saved FROM public.save_engagement_item_single(p_team_id,p_id,p_expected_version,
    (p_changes-'assignee_ids'-'assignee_id') || jsonb_build_object('assignee_id',primary_id));

  IF can_manage THEN
  FOR person IN SELECT candidate.id,candidate.email FROM public.get_engagement_assignees(p_team_id) candidate WHERE candidate.id=ANY(selected_ids) LOOP
    SELECT * INTO membership FROM public.team_members m WHERE m.team_id=p_team_id
      AND (m.user_id=person.id OR lower(m.email)=lower(person.email)) LIMIT 1;
    IF FOUND THEN
      IF membership.user_id IS NULL THEN UPDATE public.team_members SET user_id=person.id WHERE id=membership.id;
      ELSIF membership.user_id<>person.id THEN RAISE EXCEPTION 'The engagement membership email belongs to a different account.'; END IF;
    ELSE INSERT INTO public.team_members(team_id,user_id,email) VALUES(p_team_id,person.id,person.email);
    END IF;
  END LOOP;
  END IF;
  DELETE FROM public.engagement_item_assignees WHERE item_id=saved.id AND NOT(user_id=ANY(selected_ids));
  INSERT INTO public.engagement_item_assignees(item_id,user_id) SELECT saved.id,unnest(selected_ids) ON CONFLICT DO NOTHING;
  RETURN saved;
END;
$$;

REVOKE ALL ON FUNCTION public.save_engagement_item_single(uuid,uuid,integer,jsonb) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.save_engagement_item(uuid,uuid,integer,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.save_engagement_item(uuid,uuid,integer,jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
