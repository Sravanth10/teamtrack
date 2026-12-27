-- Planned engagement items are separate from daily Board tasks.
BEGIN;

CREATE TABLE IF NOT EXISTS public.engagement_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  item_number bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  item_code text GENERATED ALWAYS AS ('ENG-' || item_number::text) STORED,
  item_type text NOT NULL CHECK (item_type IN ('Feature','Task','Sub-Task')),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  details text NOT NULL CHECK (length(trim(details)) BETWEEN 1 AND 20000),
  creation_date date NOT NULL DEFAULT CURRENT_DATE, target_date date NOT NULL,
  assignee_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'New' CHECK (status IN ('New','In-Progress','On-Hold','Completed','In-Testing','Rejected','Closed')),
  priority text CHECK (priority IN ('P1','P2','P3','P4')),
  severity text CHECK (severity IN ('Simple','Medium','Complex')),
  parent_id uuid REFERENCES public.engagement_items(id) ON DELETE RESTRICT,
  dependency_ids uuid[] NOT NULL DEFAULT '{}',
  tech_skills jsonb NOT NULL DEFAULT '[]', additional_info text NOT NULL DEFAULT '',
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (target_date >= creation_date),
  CHECK ((item_type='Sub-Task' AND parent_id IS NOT NULL) OR (item_type<>'Sub-Task' AND parent_id IS NULL)),
  CHECK (jsonb_typeof(tech_skills)='array'),
  CHECK (length(additional_info)<=10000)
);
CREATE INDEX IF NOT EXISTS engagement_items_team_idx ON public.engagement_items(team_id,item_number DESC);
CREATE INDEX IF NOT EXISTS engagement_items_assignee_idx ON public.engagement_items(assignee_id,team_id);
CREATE INDEX IF NOT EXISTS engagement_items_parent_idx ON public.engagement_items(parent_id);

CREATE TABLE IF NOT EXISTS public.engagement_item_updates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL REFERENCES public.engagement_items(id) ON DELETE CASCADE,
  author_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  author_name text NOT NULL,
  note text NOT NULL CHECK (length(trim(note)) BETWEEN 1 AND 10000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS engagement_updates_item_idx ON public.engagement_item_updates(item_id,created_at DESC);

ALTER TABLE public.engagement_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.engagement_item_updates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.engagement_items,public.engagement_item_updates FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.engagement_items,public.engagement_item_updates TO authenticated;
GRANT ALL ON public.engagement_items,public.engagement_item_updates TO service_role;
GRANT USAGE,SELECT ON SEQUENCE public.engagement_items_item_number_seq TO service_role;

CREATE OR REPLACE FUNCTION public.can_access_engagement(p_team_id uuid,p_manage boolean DEFAULT false)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT NOT public.account_password_change_required() AND EXISTS (
    SELECT 1 FROM public.users actor JOIN public.teams t ON t.id=p_team_id
    WHERE actor.id=auth.uid() AND actor.approved_status='approved'
      AND t.lab_id IS NOT NULL AND coalesce(lower(trim(t.category)),'') NOT IN ('','general')
      AND (actor.role='supervisor'
        OR (actor.role='admin' AND EXISTS(SELECT 1 FROM public.lab_admins a WHERE a.user_id=actor.id AND a.lab_id=t.lab_id))
        OR (NOT p_manage AND actor.role='member' AND EXISTS(SELECT 1 FROM public.team_members m WHERE m.team_id=t.id AND m.user_id=actor.id)))
  );
$$;
REVOKE ALL ON FUNCTION public.can_access_engagement(uuid,boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.can_access_engagement(uuid,boolean) TO authenticated;

DROP POLICY IF EXISTS "Read engagement items" ON public.engagement_items;
CREATE POLICY "Read engagement items" ON public.engagement_items FOR SELECT TO authenticated
  USING (public.can_access_engagement(team_id,false));
DROP POLICY IF EXISTS "Read engagement updates" ON public.engagement_item_updates;
CREATE POLICY "Read engagement updates" ON public.engagement_item_updates FOR SELECT TO authenticated
  USING (EXISTS(SELECT 1 FROM public.engagement_items i WHERE i.id=item_id AND public.can_access_engagement(i.team_id,false)));

CREATE OR REPLACE FUNCTION public.get_engagement_assignees(p_team_id uuid)
RETURNS TABLE(id uuid,name text,email text,employee_id text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NOT public.can_access_engagement(p_team_id,true) THEN RAISE EXCEPTION 'Only this Build Team''s lead admins and supervisors can assign engagement items.' USING ERRCODE='42501'; END IF;
  RETURN QUERY SELECT u.id,u.name,u.email,u.employee_id FROM public.users u
  JOIN public.teams space ON space.id=p_team_id
  WHERE u.approved_status='approved' AND (
    EXISTS(SELECT 1 FROM public.team_members m JOIN public.teams t ON t.id=m.team_id WHERE m.user_id=u.id AND t.lab_id=space.lab_id)
    OR EXISTS(SELECT 1 FROM public.lab_admins a WHERE a.user_id=u.id AND a.lab_id=space.lab_id)
    OR (u.id=auth.uid() AND u.role='supervisor')
  ) ORDER BY u.name NULLS LAST,u.id;
END;
$$;
REVOKE ALL ON FUNCTION public.get_engagement_assignees(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_engagement_assignees(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.save_engagement_item(p_team_id uuid,p_id uuid,p_expected_version integer,p_changes jsonb)
RETURNS public.engagement_items LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE previous public.engagement_items%ROWTYPE; edited public.engagement_items%ROWTYPE; field text; skill jsonb;
  allowed_skills jsonb := '{"AI Platform & Runtime":["Agent Runtime","Cloud Run","Gemini Enterprise Agent Platform"],"Backend":["Drools","FastAPI","Flask","Google Cloud functions","Microservices","Python","Rest API"],"Data & Databases":["BigQuery","cloudSQL","CosmosDB","Fire Store","Neo4j","NoSQL","PosGresSQL","SQL Lite"],"Frontend":["CSS","HTML","React","React Native","React.js","Streamlit","Tailwind"]}';
  assignee_email text; membership public.team_members%ROWTYPE;
BEGIN
  IF NOT public.can_access_engagement(p_team_id,true) THEN RAISE EXCEPTION 'Only this Build Team''s lead admins and supervisors can create or edit assignment items.' USING ERRCODE='42501'; END IF;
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
    IF previous.version IS DISTINCT FROM p_expected_version THEN RAISE EXCEPTION 'This item was edited by someone else. Refresh and try again.' USING ERRCODE='40001'; END IF;
  ELSE
    previous.id:=gen_random_uuid(); previous.team_id:=p_team_id;
    previous.creation_date:=CURRENT_DATE; previous.status:='New'; previous.dependency_ids:='{}';
    previous.tech_skills:='[]'; previous.additional_info:='';
  END IF;
  edited:=jsonb_populate_record(previous,p_changes);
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
  IF edited.assignee_id IS NOT NULL THEN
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
REVOKE ALL ON FUNCTION public.save_engagement_item(uuid,uuid,integer,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.save_engagement_item(uuid,uuid,integer,jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.post_engagement_update(p_item_id uuid,p_note text)
RETURNS public.engagement_item_updates LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE item public.engagement_items%ROWTYPE; result public.engagement_item_updates%ROWTYPE; person text;
BEGIN
  SELECT * INTO item FROM public.engagement_items WHERE id=p_item_id;
  IF NOT FOUND OR NOT public.can_access_engagement(item.team_id,false) OR item.assignee_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Only the assigned person can post progress updates.' USING ERRCODE='42501';
  END IF;
  PERFORM 1 FROM public.teams WHERE id=item.team_id AND is_active IS DISTINCT FROM false FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This engagement is archived and read-only.'; END IF;
  SELECT * INTO item FROM public.engagement_items WHERE id=p_item_id FOR SHARE;
  IF item.assignee_id IS DISTINCT FROM auth.uid() THEN RAISE EXCEPTION 'The assigned person changed. Refresh and try again.' USING ERRCODE='42501'; END IF;
  IF coalesce(length(trim(p_note)),0) NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'Enter a progress note of up to 10000 characters.'; END IF;
  SELECT coalesce(nullif(trim(name),''),email) INTO person FROM public.users WHERE id=auth.uid();
  INSERT INTO public.engagement_item_updates(item_id,author_id,author_name,note) VALUES(p_item_id,auth.uid(),person,trim(p_note)) RETURNING * INTO result;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.post_engagement_update(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.post_engagement_update(uuid,text) TO authenticated;

NOTIFY pgrst,'reload schema';
COMMIT;
