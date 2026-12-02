-- Each person's own Google / Microsoft calendar, and Google Meet links for bookings.

-- Personal: each person sees and manages only their own connection, never the tokens.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.user_calendar_connections FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
ALTER TABLE public.user_calendar_connections ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY user_calendar_connections_own ON public.user_calendar_connections FOR ALL TO authenticated
  USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));
--> statement-breakpoint
REVOKE ALL ON public.user_calendar_connections FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT (id, user_id, provider, account_email, last_error, last_synced_at, created_at, updated_at),
  INSERT, UPDATE, DELETE ON public.user_calendar_connections TO authenticated;
--> statement-breakpoint

-- ── Server-only (app_service) ────────────────────────────────────────────────────────

CREATE FUNCTION app.get_user_calendar_connection(p_user_id uuid)
RETURNS TABLE (id uuid, provider text, account_email text, encrypted_refresh_token text, encrypted_access_token text, access_expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.id, c.provider, c.account_email, c.encrypted_refresh_token, c.encrypted_access_token, c.access_expires_at
  FROM public.user_calendar_connections c WHERE c.user_id = p_user_id;
$$;
--> statement-breakpoint
CREATE FUNCTION app.save_user_calendar_tokens(p_connection_id uuid, p_access text, p_expires timestamptz, p_error text)
RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.user_calendar_connections SET
    encrypted_access_token = coalesce(p_access, encrypted_access_token),
    access_expires_at = coalesce(p_expires, access_expires_at),
    last_error = left(p_error, 500),
    last_synced_at = CASE WHEN p_error IS NULL THEN now() ELSE last_synced_at END
  WHERE id = p_connection_id;
$$;
--> statement-breakpoint
-- The people whose own calendars count for a booking calendar: the owner of a one-person
-- calendar (member_id null), or each member of a round-robin team. Only those who connected one.
CREATE FUNCTION app.calendar_host_connections(p_calendar_id uuid)
RETURNS TABLE (member_id uuid, user_id uuid, id uuid, provider text, encrypted_refresh_token text, encrypted_access_token text, access_expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT NULL::uuid, u.user_id, u.id, u.provider, u.encrypted_refresh_token, u.encrypted_access_token, u.access_expires_at
  FROM public.calendars c JOIN public.user_calendar_connections u ON u.user_id = c.owner_user_id
  WHERE c.id = p_calendar_id AND c.kind = 'single'
  UNION ALL
  SELECT m.id, u.user_id, u.id, u.provider, u.encrypted_refresh_token, u.encrypted_access_token, u.access_expires_at
  FROM public.calendars c
  JOIN public.calendar_members m ON m.calendar_id = c.id
  JOIN public.user_calendar_connections u ON u.user_id = m.user_id
  WHERE c.id = p_calendar_id AND c.kind = 'round_robin';
$$;
--> statement-breakpoint
DROP FUNCTION app.get_appointment_for_sync(uuid);
--> statement-breakpoint
CREATE FUNCTION app.get_appointment_for_sync(p_appointment_id uuid)
RETURNS TABLE (id uuid, calendar_id uuid, status text, starts_at timestamptz, ends_at timestamptz, notes text, external_event_id text,
  calendar_name text, location text, contact_name text, contact_email text, contact_phone text,
  host_user_id uuid, meeting_link text, meeting_url text, external_owner_user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.id, a.calendar_id, a.status, a.starts_at, a.ends_at, a.notes, a.external_event_id, c.name, c.location,
    nullif(trim(concat_ws(' ', ct.first_name, ct.last_name)), ''), ct.email, ct.phone,
    CASE WHEN c.kind = 'round_robin' THEN a.assigned_user_id ELSE c.owner_user_id END, c.meeting_link, a.meeting_url, a.external_owner_user_id
  FROM public.appointments a
  JOIN public.calendars c ON c.id = a.calendar_id
  LEFT JOIN public.contacts ct ON ct.id = a.contact_id
  WHERE a.id = p_appointment_id;
$$;
--> statement-breakpoint
-- Records the external event, whose calendar holds it, and its meeting link.
CREATE FUNCTION app.set_appointment_sync(p_appointment_id uuid, p_event_id text, p_owner_user_id uuid, p_meeting_url text)
RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.appointments SET external_event_id = left(p_event_id, 300), external_owner_user_id = p_owner_user_id,
    meeting_url = CASE WHEN p_meeting_url ~ '^https://' THEN left(p_meeting_url, 500) ELSE NULL END
  WHERE id = p_appointment_id;
$$;
--> statement-breakpoint

-- Booking messages and the manage page also carry the meeting link and the host's name.
DROP FUNCTION app.appointment_due_reminders(int);
--> statement-breakpoint
CREATE FUNCTION app.appointment_due_reminders(p_limit int)
RETURNS TABLE (appointment_id uuid, agency_id uuid, sub_account_id uuid, contact_id uuid, kind text, email text, phone text, first_name text,
  unsubscribed boolean, calendar_name text, starts_at timestamptz, ends_at timestamptz, timezone text, location text, origin text,
  notifications jsonb, business_name text, plan text, meeting_url text, host_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.id, a.agency_id, a.sub_account_id, a.contact_id, k.kind, ct.email, ct.phone, ct.first_name, ct.unsubscribed_at IS NOT NULL,
    c.name, a.starts_at, a.ends_at, c.timezone, c.location, a.origin, c.notifications, s.name, ag.plan, a.meeting_url,
    (SELECT coalesce(nullif(p.full_name, ''), p.email) FROM public.profiles p
     WHERE p.id = CASE WHEN c.kind = 'round_robin' THEN a.assigned_user_id ELSE c.owner_user_id END)
  FROM public.appointments a
  JOIN public.calendars c ON c.id = a.calendar_id
  JOIN public.contacts ct ON ct.id = a.contact_id
  JOIN public.sub_accounts s ON s.id = a.sub_account_id
  JOIN public.agencies ag ON ag.id = a.agency_id
  CROSS JOIN LATERAL (
    SELECT 'confirmation'::text AS kind, NULL::int AS mins WHERE c.notifications -> 'confirmation' IS DISTINCT FROM 'false'::jsonb
    UNION ALL
    SELECT 'r:' || r.m, r.m::int
    FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(c.notifications -> 'reminders') = 'array' THEN c.notifications -> 'reminders' ELSE '[1440, 60]'::jsonb END) r(m)
    WHERE r.m ~ '^[0-9]{1,5}$' AND r.m::int BETWEEN 15 AND 20160
  ) k
  WHERE a.status = 'booked' AND a.starts_at > now()
    AND (c.notifications -> 'email' = 'true'::jsonb OR c.notifications ->> 'whatsapp' IN ('qr', 'api'))
    AND NOT (k.kind = ANY (a.reminders_sent))
    AND CASE WHEN k.mins IS NULL THEN coalesce(a.rescheduled_at, a.created_at) > now() - interval '1 day'
      ELSE now() BETWEEN a.starts_at - make_interval(mins => k.mins) AND a.starts_at - make_interval(mins => k.mins / 4)
        AND coalesce(a.rescheduled_at, a.created_at) < a.starts_at - make_interval(mins => k.mins) END
  ORDER BY a.starts_at
  LIMIT least(greatest(p_limit, 1), 200);
$$;
--> statement-breakpoint
DROP FUNCTION app.public_appointment(uuid);
--> statement-breakpoint
CREATE FUNCTION app.public_appointment(p_appointment_id uuid)
RETURNS TABLE (id uuid, status text, starts_at timestamptz, ends_at timestamptz, first_name text, calendar_id uuid, calendar_name text,
  calendar_status text, timezone text, location text, notifications jsonb, business_name text, branding jsonb, meeting_url text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.id, a.status, a.starts_at, a.ends_at, ct.first_name, c.id, c.name, c.status, c.timezone, c.location, c.notifications, s.name, ag.branding, a.meeting_url
  FROM public.appointments a
  JOIN public.calendars c ON c.id = a.calendar_id
  JOIN public.sub_accounts s ON s.id = a.sub_account_id
  JOIN public.agencies ag ON ag.id = a.agency_id
  LEFT JOIN public.contacts ct ON ct.id = a.contact_id
  WHERE a.id = p_appointment_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_user_calendar_connection(uuid), app.save_user_calendar_tokens(uuid, text, timestamptz, text),
  app.calendar_host_connections(uuid), app.get_appointment_for_sync(uuid), app.set_appointment_sync(uuid, text, uuid, text),
  app.appointment_due_reminders(int), app.public_appointment(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_user_calendar_connection(uuid), app.save_user_calendar_tokens(uuid, text, timestamptz, text),
  app.calendar_host_connections(uuid), app.get_appointment_for_sync(uuid), app.set_appointment_sync(uuid, text, uuid, text),
  app.appointment_due_reminders(int), app.public_appointment(uuid) TO app_service;
