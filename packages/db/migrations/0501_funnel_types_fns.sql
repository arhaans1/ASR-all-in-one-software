-- Onboarding revamp (docs/ONBOARDING-REVAMP.md), part 2: setting a client account's funnel type, and moving existing
-- data onto the new model.

-- The agency picks (and can change) the client's funnel type. People who can edit projects in the account only; it
-- doesn't widen who can update sub_accounts. NULL clears it ("decide later").
CREATE FUNCTION app.set_funnel_type(p_sub_account_id uuid, p_type text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT (app.has_module(p_sub_account_id, 'projects') AND app.can(p_sub_account_id, 'projects.edit')) THEN
    RAISE EXCEPTION 'not allowed to set the funnel type' USING ERRCODE = '42501';
  END IF;
  UPDATE public.sub_accounts SET funnel_type = p_type WHERE id = p_sub_account_id AND deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'client account not found' USING ERRCODE = 'P0002';
  END IF;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.set_funnel_type(uuid, text) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.set_funnel_type(uuid, text) TO authenticated;
--> statement-breakpoint

-- Accounts that already have a project take the funnel type of their newest one.
UPDATE public.sub_accounts s SET funnel_type = p.funnel_type
FROM (SELECT DISTINCT ON (sub_account_id) sub_account_id, funnel_type FROM public.projects
      WHERE funnel_type IS NOT NULL ORDER BY sub_account_id, created_at DESC) p
WHERE p.sub_account_id = s.id AND s.funnel_type IS NULL;
--> statement-breakpoint

-- The welcome / worksheet-guide video steps no longer gate onboarding (the intake covers everything). They stay on the
-- board as ordinary client tasks, so nothing is lost.
UPDATE public.project_tasks SET is_onboarding = false
WHERE task_key IN ('watch_welcome', 'watch_video') AND is_onboarding;
--> statement-breakpoint

-- The client links (Drive folder, assets folder, Start here video, worksheet) are no longer shown. Their values stay in
-- the projects table and are copied into the team's "Important links" so they're still at hand.
INSERT INTO public.project_notes (project_id, agency_id, sub_account_id, links)
SELECT p.id, p.agency_id, p.sub_account_id, ''
FROM public.projects p
WHERE NOT EXISTS (SELECT 1 FROM public.project_notes n WHERE n.project_id = p.id)
  AND coalesce(p.drive_folder_url, p.assets_folder_url, p.start_video_url, p.worksheet_url) IS NOT NULL;
--> statement-breakpoint
UPDATE public.project_notes n
SET links = left(concat_ws(E'\n', nullif(n.links, ''), l.urls), 5000)
FROM (
  SELECT id, concat_ws(E'\n', drive_folder_url, assets_folder_url, start_video_url, worksheet_url) AS urls
  FROM public.projects
  WHERE coalesce(drive_folder_url, assets_folder_url, start_video_url, worksheet_url) IS NOT NULL
) l
WHERE l.id = n.project_id;
