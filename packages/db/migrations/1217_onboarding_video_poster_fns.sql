-- Onboarding video poster (docs/ONBOARDING-REVAMP.md "Onboarding video"): the still a video file shows before it
-- plays. Like the video's address, the client's people get it only through this function: the account must be one of
-- the agency's managed client accounts and they must have Client onboarding there (same rule as app.onboarding_video).

CREATE FUNCTION app.onboarding_video_poster(p_sub uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT d.onboarding_video_poster_url
  FROM public.sub_accounts s
  JOIN public.agency_delivery d ON d.agency_id = s.agency_id
  WHERE s.id = p_sub AND s.kind = 'client' AND s.management = 'managed' AND s.deleted_at IS NULL
    AND app.has_module(p_sub, 'onboarding');
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.onboarding_video_poster(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.onboarding_video_poster(uuid) TO authenticated;
--> statement-breakpoint
-- The agency's managers set it (agency_delivery's update policy: client_delivery.manage).
GRANT UPDATE (onboarding_video_poster_url) ON public.agency_delivery TO authenticated;
