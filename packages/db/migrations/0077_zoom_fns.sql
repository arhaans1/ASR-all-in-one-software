-- Zoom meetings for bookings, through each host's own Zoom account connected via Composio.

-- Personal: each person sees and manages only their own Zoom connection (no tokens are stored here).
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.user_meeting_connections FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
ALTER TABLE public.user_meeting_connections ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY user_meeting_connections_own ON public.user_meeting_connections FOR ALL TO authenticated
  USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));
--> statement-breakpoint
REVOKE ALL ON public.user_meeting_connections FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_meeting_connections TO authenticated;
--> statement-breakpoint

-- ── Server-only (app_service) ────────────────────────────────────────────────────────

CREATE FUNCTION app.get_user_meeting_connection(p_user_id uuid, p_provider text)
RETURNS TABLE (id uuid, external_account_id text, external_user_id text, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.id, c.external_account_id, c.external_user_id, c.status
  FROM public.user_meeting_connections c WHERE c.user_id = p_user_id AND c.provider = p_provider;
$$;
--> statement-breakpoint
CREATE FUNCTION app.set_meeting_connection_error(p_connection_id uuid, p_error text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.user_meeting_connections SET last_error = left(p_error, 500) WHERE id = p_connection_id;
$$;
--> statement-breakpoint
-- Hosts of a booking calendar (owner, or each round-robin member) with an active Zoom connection.
CREATE FUNCTION app.calendar_zoom_hosts(p_calendar_id uuid)
RETURNS TABLE (user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT z.user_id FROM public.calendars c JOIN public.user_meeting_connections z ON z.user_id = c.owner_user_id
  WHERE c.id = p_calendar_id AND c.kind = 'single' AND z.provider = 'zoom' AND z.status = 'active'
  UNION
  SELECT z.user_id FROM public.calendar_members m JOIN public.user_meeting_connections z ON z.user_id = m.user_id
  WHERE m.calendar_id = p_calendar_id AND z.provider = 'zoom' AND z.status = 'active';
$$;
--> statement-breakpoint
-- Records (or clears, with nulls) the video meeting made for a booking.
CREATE FUNCTION app.set_appointment_meeting(p_appointment_id uuid, p_provider text, p_external_id text, p_url text, p_host_user_id uuid)
RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.appointments SET
    meeting_provider = p_provider,
    meeting_external_id = left(p_external_id, 100),
    meeting_url = CASE WHEN p_url ~ '^https://' THEN left(p_url, 500) ELSE NULL END,
    meeting_host_user_id = p_host_user_id
  WHERE id = p_appointment_id;
$$;
--> statement-breakpoint
DROP FUNCTION app.get_appointment_for_sync(uuid);
--> statement-breakpoint
CREATE FUNCTION app.get_appointment_for_sync(p_appointment_id uuid)
RETURNS TABLE (id uuid, calendar_id uuid, status text, starts_at timestamptz, ends_at timestamptz, notes text, external_event_id text,
  calendar_name text, location text, contact_name text, contact_email text, contact_phone text,
  host_user_id uuid, meeting_link text, meeting_url text, external_owner_user_id uuid,
  meeting_provider text, meeting_external_id text, meeting_host_user_id uuid, timezone text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.id, a.calendar_id, a.status, a.starts_at, a.ends_at, a.notes, a.external_event_id, c.name, c.location,
    nullif(trim(concat_ws(' ', ct.first_name, ct.last_name)), ''), ct.email, ct.phone,
    CASE WHEN c.kind = 'round_robin' THEN a.assigned_user_id ELSE c.owner_user_id END, c.meeting_link, a.meeting_url, a.external_owner_user_id,
    a.meeting_provider, a.meeting_external_id, a.meeting_host_user_id, c.timezone
  FROM public.appointments a
  JOIN public.calendars c ON c.id = a.calendar_id
  LEFT JOIN public.contacts ct ON ct.id = a.contact_id
  WHERE a.id = p_appointment_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_user_meeting_connection(uuid, text), app.set_meeting_connection_error(uuid, text), app.calendar_zoom_hosts(uuid),
  app.set_appointment_meeting(uuid, text, text, text, uuid), app.get_appointment_for_sync(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_user_meeting_connection(uuid, text), app.set_meeting_connection_error(uuid, text), app.calendar_zoom_hosts(uuid),
  app.set_appointment_meeting(uuid, text, text, text, uuid), app.get_appointment_for_sync(uuid) TO app_service;
