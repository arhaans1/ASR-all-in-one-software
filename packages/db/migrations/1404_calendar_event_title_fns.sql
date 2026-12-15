-- The calendar's event title (docs/CALENDARS.md "Event title") for the server's calendar and Zoom sync: the same
-- booking as before, plus the calendar's event_title and the contact's first and last name for its fields.
DROP FUNCTION app.get_appointment_for_sync(uuid);
--> statement-breakpoint
CREATE FUNCTION app.get_appointment_for_sync(p_appointment_id uuid)
RETURNS TABLE (id uuid, calendar_id uuid, status text, starts_at timestamptz, ends_at timestamptz, notes text, external_event_id text,
  calendar_name text, location text, contact_name text, contact_email text, contact_phone text,
  host_user_id uuid, meeting_link text, meeting_url text, external_owner_user_id uuid,
  meeting_provider text, meeting_external_id text, meeting_host_user_id uuid, timezone text,
  event_title text, contact_first_name text, contact_last_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.id, a.calendar_id, a.status, a.starts_at, a.ends_at, a.notes, a.external_event_id, c.name, c.location,
    nullif(trim(concat_ws(' ', ct.first_name, ct.last_name)), ''), ct.email, ct.phone,
    CASE WHEN c.kind = 'round_robin' THEN a.assigned_user_id ELSE c.owner_user_id END, c.meeting_link, a.meeting_url, a.external_owner_user_id,
    a.meeting_provider, a.meeting_external_id, a.meeting_host_user_id, c.timezone,
    c.event_title, nullif(trim(ct.first_name), ''), nullif(trim(ct.last_name), '')
  FROM public.appointments a
  JOIN public.calendars c ON c.id = a.calendar_id
  LEFT JOIN public.contacts ct ON ct.id = a.contact_id
  WHERE a.id = p_appointment_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_appointment_for_sync(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_appointment_for_sync(uuid) TO app_service;
