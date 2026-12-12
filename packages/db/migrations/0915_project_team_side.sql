-- Project boards are the agency team's work (docs/ONBOARDING-REVAMP.md §2, seesClientSide in packages/core). Everyone
-- who signs in at the client-account level is the client, whatever their role there (an Account owner or admin holds
-- the Projects module too); only the agency's own team (agency-wide members) and platform staff on a support grant are
-- the team. The agency's own (internal) account has no client.
-- Until now the write policies only asked for the Projects module, so a client's owner or admin could change their
-- project (status, board, notes) with a direct call. Writes now also need the team side; the client still ticks their
-- own steps through app.set_client_task (SECURITY DEFINER, unchanged). Team notes become team-only to read as well.
-- The ALL write policies are split per command so reads (projects_select etc., unchanged) never run the extra check.
CREATE FUNCTION app.project_team_side(p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((
    SELECT s.kind <> 'client'
      OR EXISTS (SELECT 1 FROM public.memberships m
                 WHERE m.user_id = auth.uid() AND m.agency_id = s.agency_id AND m.sub_account_id IS NULL AND m.status = 'active')
      OR app.platform_sub_access(s.id)
    FROM public.sub_accounts s WHERE s.id = p_sub_account_id), false);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.project_team_side(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.project_team_side(uuid) TO authenticated;
--> statement-breakpoint

DROP POLICY projects_write ON public.projects;
--> statement-breakpoint
CREATE POLICY projects_insert ON public.projects FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'projects') AND app.project_team_side(sub_account_id));
--> statement-breakpoint
CREATE POLICY projects_update ON public.projects FOR UPDATE TO authenticated
  USING (app.has_module(sub_account_id, 'projects') AND app.project_team_side(sub_account_id))
  WITH CHECK (app.has_module(sub_account_id, 'projects') AND app.project_team_side(sub_account_id));
--> statement-breakpoint
CREATE POLICY projects_delete ON public.projects FOR DELETE TO authenticated
  USING (app.has_module(sub_account_id, 'projects') AND app.project_team_side(sub_account_id));
--> statement-breakpoint

DROP POLICY project_phases_write ON public.project_phases;
--> statement-breakpoint
CREATE POLICY project_phases_insert ON public.project_phases FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'projects') AND app.project_team_side(sub_account_id));
--> statement-breakpoint
CREATE POLICY project_phases_update ON public.project_phases FOR UPDATE TO authenticated
  USING (app.has_module(sub_account_id, 'projects') AND app.project_team_side(sub_account_id))
  WITH CHECK (app.has_module(sub_account_id, 'projects') AND app.project_team_side(sub_account_id));
--> statement-breakpoint
CREATE POLICY project_phases_delete ON public.project_phases FOR DELETE TO authenticated
  USING (app.has_module(sub_account_id, 'projects') AND app.project_team_side(sub_account_id));
--> statement-breakpoint

DROP POLICY project_tasks_write ON public.project_tasks;
--> statement-breakpoint
CREATE POLICY project_tasks_insert ON public.project_tasks FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'projects') AND app.project_team_side(sub_account_id));
--> statement-breakpoint
CREATE POLICY project_tasks_update ON public.project_tasks FOR UPDATE TO authenticated
  USING (app.has_module(sub_account_id, 'projects') AND app.project_team_side(sub_account_id))
  WITH CHECK (app.has_module(sub_account_id, 'projects') AND app.project_team_side(sub_account_id));
--> statement-breakpoint
CREATE POLICY project_tasks_delete ON public.project_tasks FOR DELETE TO authenticated
  USING (app.has_module(sub_account_id, 'projects') AND app.project_team_side(sub_account_id));
--> statement-breakpoint

DROP POLICY project_notes_all ON public.project_notes;
--> statement-breakpoint
CREATE POLICY project_notes_all ON public.project_notes FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'projects') AND app.project_team_side(sub_account_id))
  WITH CHECK (app.has_module(sub_account_id, 'projects') AND app.project_team_side(sub_account_id));
--> statement-breakpoint

-- The funnel type picks the project's template: the team's call too.
CREATE OR REPLACE FUNCTION app.set_funnel_type(p_sub_account_id uuid, p_type text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE s public.sub_accounts%ROWTYPE;
BEGIN
  IF NOT (app.has_module(p_sub_account_id, 'projects') AND app.can(p_sub_account_id, 'projects.edit') AND app.project_team_side(p_sub_account_id)) THEN
    RAISE EXCEPTION 'not allowed to set the funnel type' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO s FROM public.sub_accounts WHERE id = p_sub_account_id AND deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'client account not found' USING ERRCODE = 'P0002';
  END IF;
  IF p_type IS NOT NULL AND p_type IS DISTINCT FROM s.funnel_type AND NOT app.funnel_type_ok(s.agency_id, p_type) THEN
    RAISE EXCEPTION 'that isn''t one of the agency''s funnel types' USING ERRCODE = '22023';
  END IF;
  UPDATE public.sub_accounts SET funnel_type = p_type WHERE id = s.id;
END;
$$;
