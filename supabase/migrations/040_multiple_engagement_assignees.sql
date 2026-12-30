-- One assignment item may have zero, one or multiple assignees.
-- Keep assignee_id as a compatibility reference for the currently deployed UI.
BEGIN;

CREATE TABLE IF NOT EXISTS public.engagement_item_assignees (
  item_id uuid NOT NULL REFERENCES public.engagement_items(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(item_id,user_id)
);
CREATE INDEX IF NOT EXISTS engagement_assignees_user_idx ON public.engagement_item_assignees(user_id,item_id);
INSERT INTO public.engagement_item_assignees(item_id,user_id)
SELECT id,assignee_id FROM public.engagement_items WHERE assignee_id IS NOT NULL
ON CONFLICT DO NOTHING;
ALTER TABLE public.engagement_item_assignees ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.engagement_item_assignees FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.engagement_item_assignees TO authenticated;
GRANT ALL ON public.engagement_item_assignees TO service_role;
DROP POLICY IF EXISTS "Read scoped engagement assignees" ON public.engagement_item_assignees;
CREATE POLICY "Read scoped engagement assignees" ON public.engagement_item_assignees FOR SELECT TO authenticated
  USING(EXISTS(SELECT 1 FROM public.engagement_items i WHERE i.id=item_id AND public.can_access_engagement(i.team_id,false)));

-- Reuse all existing item validation, role checks and optimistic locking.
-- The original writer is internal-only so clients cannot bypass assignee syncing.
DO $$
BEGIN
  IF to_regprocedure('public.save_engagement_item_single(uuid,uuid,integer,jsonb)') IS NULL THEN
    ALTER FUNCTION public.save_engagement_item(uuid,uuid,integer,jsonb) RENAME TO save_engagement_item_single;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.save_engagement_item_single(uuid,uuid,integer,jsonb) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.save_engagement_item(p_team_id uuid,p_id uuid,p_expected_version integer,p_changes jsonb)
RETURNS public.engagement_items LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE previous public.engagement_items%ROWTYPE; saved public.engagement_items%ROWTYPE;
  previous_ids uuid[] := '{}'; selected_ids uuid[] := '{}'; primary_id uuid; legacy_id uuid;
  person record; membership public.team_members%ROWTYPE; eligible_count integer;
BEGIN
  IF NOT public.can_access_engagement(p_team_id,true) THEN RAISE EXCEPTION 'Only this Build Team''s lead admins and supervisors can create or edit assignment items.' USING ERRCODE='42501'; END IF;
  PERFORM 1 FROM public.teams WHERE id=p_team_id AND is_active IS DISTINCT FROM false FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This engagement is archived and read-only.'; END IF;
  IF jsonb_typeof(p_changes) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Provide assignment details.'; END IF;
  IF p_id IS NOT NULL THEN
    SELECT * INTO previous FROM public.engagement_items WHERE id=p_id AND team_id=p_team_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Assignment item not found in this engagement.'; END IF;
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
  SELECT count(*) INTO eligible_count FROM public.get_engagement_assignees(p_team_id) candidate WHERE candidate.id=ANY(selected_ids);
  IF eligible_count<>cardinality(selected_ids) THEN RAISE EXCEPTION 'Choose approved people from this Build Team, or Unassigned.'; END IF;
  primary_id:=CASE WHEN previous.assignee_id=ANY(selected_ids) THEN previous.assignee_id ELSE selected_ids[1] END;
  SELECT * INTO saved FROM public.save_engagement_item_single(p_team_id,p_id,p_expected_version,
    (p_changes-'assignee_ids'-'assignee_id') || jsonb_build_object('assignee_id',primary_id));

  FOR person IN SELECT candidate.id,candidate.email FROM public.get_engagement_assignees(p_team_id) candidate WHERE candidate.id=ANY(selected_ids) LOOP
    SELECT * INTO membership FROM public.team_members m WHERE m.team_id=p_team_id
      AND (m.user_id=person.id OR lower(m.email)=lower(person.email)) LIMIT 1;
    IF FOUND THEN
      IF membership.user_id IS NULL THEN UPDATE public.team_members SET user_id=person.id WHERE id=membership.id;
      ELSIF membership.user_id<>person.id THEN RAISE EXCEPTION 'The engagement membership email belongs to a different account.'; END IF;
    ELSE INSERT INTO public.team_members(team_id,user_id,email) VALUES(p_team_id,person.id,person.email);
    END IF;
  END LOOP;
  DELETE FROM public.engagement_item_assignees WHERE item_id=saved.id AND NOT(user_id=ANY(selected_ids));
  INSERT INTO public.engagement_item_assignees(item_id,user_id) SELECT saved.id,unnest(selected_ids) ON CONFLICT DO NOTHING;
  RETURN saved;
END;
$$;
REVOKE ALL ON FUNCTION public.save_engagement_item(uuid,uuid,integer,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.save_engagement_item(uuid,uuid,integer,jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.post_engagement_update(p_item_id uuid,p_note text)
RETURNS public.engagement_item_updates LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE item public.engagement_items%ROWTYPE; result public.engagement_item_updates%ROWTYPE; person text;
BEGIN
  SELECT * INTO item FROM public.engagement_items WHERE id=p_item_id;
  IF NOT FOUND OR NOT public.can_access_engagement(item.team_id,false) OR NOT EXISTS(
    SELECT 1 FROM public.engagement_item_assignees WHERE item_id=p_item_id AND user_id=auth.uid()
  ) THEN RAISE EXCEPTION 'Only an assigned person can post progress updates.' USING ERRCODE='42501'; END IF;
  PERFORM 1 FROM public.teams WHERE id=item.team_id AND is_active IS DISTINCT FROM false FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This engagement is archived and read-only.'; END IF;
  PERFORM 1 FROM public.engagement_items WHERE id=p_item_id FOR SHARE;
  IF NOT EXISTS(SELECT 1 FROM public.engagement_item_assignees WHERE item_id=p_item_id AND user_id=auth.uid()) THEN
    RAISE EXCEPTION 'The assigned people changed. Refresh and try again.' USING ERRCODE='42501';
  END IF;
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
