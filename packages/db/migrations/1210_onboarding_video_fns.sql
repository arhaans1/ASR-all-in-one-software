-- Onboarding video (docs/ONBOARDING-REVAMP.md "Onboarding video"): the agency's explainer video, shown over the app the
-- first time a client of a locked account signs in. agency_delivery is the agency's own (its members read it), so the
-- client's people get only the address, through this function: the account must be one of the agency's managed client
-- accounts and they must have Client onboarding there.

CREATE FUNCTION app.onboarding_video(p_sub uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT d.onboarding_video_url
  FROM public.sub_accounts s
  JOIN public.agency_delivery d ON d.agency_id = s.agency_id
  WHERE s.id = p_sub AND s.kind = 'client' AND s.management = 'managed' AND s.deleted_at IS NULL
    AND app.has_module(p_sub, 'onboarding');
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.onboarding_video(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.onboarding_video(uuid) TO authenticated;
--> statement-breakpoint
-- The agency's managers set it (agency_delivery's update policy: client_delivery.manage).
GRANT UPDATE (onboarding_video_url) ON public.agency_delivery TO authenticated;
