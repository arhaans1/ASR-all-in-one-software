-- Google Calendar through Composio (until ASR's own Google OAuth app is verified): hosts of a booking calendar
-- whose Google Calendar is connected that way. A direct connection (user_calendar_connections) wins, so hosts
-- with one aren't listed here. Server-only (app_service); returns Composio's ids, never tokens.
CREATE FUNCTION app.calendar_google_composio_hosts(p_calendar_id uuid)
RETURNS TABLE (member_id uuid, user_id uuid, id uuid, external_account_id text, external_user_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT NULL::uuid, g.user_id, g.id, g.external_account_id, g.external_user_id
  FROM public.calendars c JOIN public.user_meeting_connections g ON g.user_id = c.owner_user_id
  WHERE c.id = p_calendar_id AND c.kind = 'single' AND g.provider = 'google_calendar' AND g.status = 'active'
    AND NOT EXISTS (SELECT 1 FROM public.user_calendar_connections u WHERE u.user_id = g.user_id)
  UNION ALL
  SELECT m.id, g.user_id, g.id, g.external_account_id, g.external_user_id
  FROM public.calendars c
  JOIN public.calendar_members m ON m.calendar_id = c.id
  JOIN public.user_meeting_connections g ON g.user_id = m.user_id
  WHERE c.id = p_calendar_id AND c.kind IN ('round_robin', 'collective') AND g.provider = 'google_calendar' AND g.status = 'active'
    AND NOT EXISTS (SELECT 1 FROM public.user_calendar_connections u WHERE u.user_id = g.user_id);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.calendar_google_composio_hosts(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.calendar_google_composio_hosts(uuid) TO app_service;
