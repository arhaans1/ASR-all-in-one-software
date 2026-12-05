-- Collective calendars (docs/CALENDARS.md "Collective calendars"): a meeting with the whole team. Everyone on the
-- calendar's team (calendar_members) attends every booking, so a time is open only when all of them are free, and a
-- booking makes each of them busy on their other team calendars too. Bookings keep assigned_user_id NULL; who
-- attends is the calendar's team.

ALTER TABLE public.calendars DROP CONSTRAINT calendars_kind_check;
--> statement-breakpoint
ALTER TABLE public.calendars ADD CONSTRAINT calendars_kind_check CHECK (kind IN ('single', 'round_robin', 'collective'));
--> statement-breakpoint

-- Whether a person has a booking overlapping [p_from, p_to): one that went to them (round robin, or a booking
-- assigned to them) or one on a collective calendar they're on. `p_except`: the booking being moved.
CREATE FUNCTION app.host_busy(p_user uuid, p_from timestamptz, p_to timestamptz, p_except uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.appointments a
    WHERE a.assigned_user_id = p_user AND a.status IN ('booked', 'pending_payment') AND a.id IS DISTINCT FROM p_except
      AND tstzrange(a.starts_at, a.ends_at) && tstzrange(p_from, p_to)
  ) OR EXISTS (
    SELECT 1 FROM public.calendar_members cm
    JOIN public.calendars cc ON cc.id = cm.calendar_id AND cc.kind = 'collective'
    JOIN public.appointments a ON a.calendar_id = cc.id
    WHERE cm.user_id = p_user AND a.status IN ('booked', 'pending_payment') AND a.id IS DISTINCT FROM p_except
      AND tstzrange(a.starts_at, a.ends_at) && tstzrange(p_from, p_to)
  );
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.host_busy(uuid, timestamptz, timestamptz, uuid) FROM public;
--> statement-breakpoint

-- Whether anyone on a collective calendar's team is busy then (with the calendar's buffer). Locks each member first
-- (in a fixed order, after the caller's calendar lock), so two bookings can't take the same person at once.
CREATE FUNCTION app.collective_busy(p_calendar_id uuid, p_starts_at timestamptz, p_ends_at timestamptz, p_except uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record; r record;
BEGIN
  SELECT * INTO c FROM public.calendars WHERE id = p_calendar_id;
  FOR r IN SELECT m.user_id FROM public.calendar_members m WHERE m.calendar_id = c.id ORDER BY m.user_id LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('host:' || r.user_id::text, 0));
  END LOOP;
  RETURN EXISTS (
    SELECT 1 FROM public.calendar_members m
    WHERE m.calendar_id = c.id
      AND app.host_busy(m.user_id, p_starts_at - make_interval(mins => c.buffer_minutes), p_ends_at + make_interval(mins => c.buffer_minutes), p_except)
  );
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.collective_busy(uuid, timestamptz, timestamptz, uuid) FROM public;
--> statement-breakpoint

-- Visitors book a collective calendar: every member must be free; then it's booked like a one-person calendar
-- (contact, questions, payment hold, note) by app.book_appointment.
CREATE FUNCTION app.book_collective_appointment(p_calendar_id uuid, p_starts_at timestamptz, p_contact jsonb, p_notes text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record;
BEGIN
  SELECT * INTO c FROM public.calendars WHERE id = p_calendar_id AND status = 'active' AND kind = 'collective';
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.calendar_members m WHERE m.calendar_id = c.id) THEN
    RAISE EXCEPTION 'calendar not available' USING ERRCODE = 'P0002';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(c.id::text, 0));
  IF app.collective_busy(c.id, p_starts_at, p_starts_at + make_interval(mins => c.duration_minutes), NULL) THEN
    RAISE EXCEPTION 'slot taken' USING ERRCODE = '23P01';
  END IF;
  RETURN app.book_appointment(p_calendar_id, p_starts_at, p_contact, p_notes);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.book_collective_appointment(uuid, timestamptz, jsonb, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.book_collective_appointment(uuid, timestamptz, jsonb, text) TO anon, authenticated;
--> statement-breakpoint

-- Each member's busy times now include collective bookings on calendars they're on (grants unchanged).
CREATE OR REPLACE FUNCTION app.calendar_team_busy(p_calendar_id uuid, p_from timestamptz, p_to timestamptz)
RETURNS TABLE (member_id uuid, starts_at timestamptz, ends_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT x.member_id, x.starts_at, x.ends_at FROM (
    SELECT m.id AS member_id, a.starts_at, a.ends_at
    FROM public.calendar_members m
    JOIN public.appointments a ON a.assigned_user_id = m.user_id AND a.status IN ('booked', 'pending_payment')
    WHERE m.calendar_id = p_calendar_id AND a.starts_at < p_to AND a.ends_at > p_from
    UNION ALL
    SELECT m.id, a.starts_at, a.ends_at
    FROM public.calendar_members m
    JOIN public.calendar_members cm ON cm.user_id = m.user_id
    JOIN public.calendars cc ON cc.id = cm.calendar_id AND cc.kind = 'collective'
    JOIN public.appointments a ON a.calendar_id = cc.id AND a.status IN ('booked', 'pending_payment')
    WHERE m.calendar_id = p_calendar_id AND a.starts_at < p_to AND a.ends_at > p_from
  ) x
  WHERE p_to - p_from <= interval '400 days'
  ORDER BY x.starts_at;
$$;
--> statement-breakpoint

-- Round robin skips members busy with a collective booking too (grants unchanged).
CREATE OR REPLACE FUNCTION app.pick_calendar_member(p_calendar_id uuid, p_starts_at timestamptz, p_ends_at timestamptz, p_member_ids uuid[], p_except uuid, p_prefer_user uuid)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record; v_user uuid; r record;
BEGIN
  SELECT * INTO c FROM public.calendars WHERE id = p_calendar_id;
  -- Lock the candidates (in a fixed order) so two bookings can't take the same person at once.
  FOR r IN SELECT m.user_id FROM public.calendar_members m WHERE m.calendar_id = c.id AND m.id = ANY (p_member_ids) ORDER BY m.user_id LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('host:' || r.user_id::text, 0));
  END LOOP;
  SELECT m.user_id INTO v_user
  FROM public.calendar_members m
  WHERE m.calendar_id = c.id AND m.id = ANY (p_member_ids)
    AND NOT app.host_busy(m.user_id, p_starts_at - make_interval(mins => c.buffer_minutes), p_ends_at + make_interval(mins => c.buffer_minutes), p_except)
  ORDER BY
    (m.user_id IS NOT DISTINCT FROM p_prefer_user) DESC,
    CASE WHEN c.distribution = 'equal' THEN (
      SELECT count(*) FROM public.appointments a
      WHERE a.calendar_id = c.id AND a.assigned_user_id = m.user_id AND a.status NOT IN ('cancelled', 'pending_payment') AND a.created_at > now() - interval '30 days') END ASC NULLS LAST,
    m.priority ASC,
    (SELECT max(a.created_at) FROM public.appointments a WHERE a.calendar_id = c.id AND a.assigned_user_id = m.user_id) ASC NULLS FIRST,
    m.id
  LIMIT 1;
  RETURN v_user;
END; $$;
--> statement-breakpoint

-- The booking page gets a collective calendar's team (hours only, opaque ids), like round robin (grants unchanged).
CREATE OR REPLACE FUNCTION app.get_public_calendar(p_calendar_id uuid)
 RETURNS TABLE(id uuid, sub_account_id uuid, name text, description text, duration_minutes integer, slot_interval_minutes integer, buffer_minutes integer, min_notice_minutes integer, max_days_ahead integer, timezone text, weekly_hours jsonb, blocked_dates text[], location text, confirmation_message text, status text, business_name text, branding jsonb, kind text, members jsonb, date_hours jsonb, booking_questions jsonb, seats_per_slot integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT c.id, c.sub_account_id, c.name, c.description, c.duration_minutes, c.slot_interval_minutes, c.buffer_minutes,
    c.min_notice_minutes, c.max_days_ahead, c.timezone, c.weekly_hours, c.blocked_dates, c.location,
    c.confirmation_message, c.status, s.name, a.branding, c.kind,
    CASE WHEN c.kind IN ('round_robin', 'collective') THEN coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', m.id, 'weeklyHours', coalesce(m.weekly_hours, c.weekly_hours)) ORDER BY m.priority, m.id)
      FROM public.calendar_members m WHERE m.calendar_id = c.id), '[]'::jsonb) ELSE '[]'::jsonb END,
    c.date_hours, c.booking_questions, c.seats_per_slot
  FROM public.calendars c
  JOIN public.sub_accounts s ON s.id = c.sub_account_id AND s.deleted_at IS NULL
  JOIN public.agencies a ON a.id = c.agency_id AND a.deleted_at IS NULL
  WHERE c.id = p_calendar_id;
$function$;
--> statement-breakpoint

-- The visitor's reschedule link on a collective calendar: everyone must be free at the new time (grants unchanged).
CREATE OR REPLACE FUNCTION app.reschedule_appointment_public(p_appointment_id uuid, p_starts_at timestamptz, p_member_ids uuid[] DEFAULT NULL) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE a record; c record; v_ends timestamptz; v_user uuid;
BEGIN
  SELECT * INTO a FROM public.appointments WHERE id = p_appointment_id;
  IF NOT FOUND OR a.status <> 'booked' OR a.starts_at <= now() THEN RETURN 'gone'; END IF;
  SELECT * INTO c FROM public.calendars WHERE id = a.calendar_id;
  IF c.status <> 'active' OR c.notifications -> 'allowReschedule' = 'false'::jsonb THEN RETURN 'off'; END IF;
  IF a.starts_at < now() + make_interval(hours => app.manage_cutoff_hours(c.notifications)) THEN RETURN 'late'; END IF;
  IF p_starts_at < now() + make_interval(mins => c.min_notice_minutes) - interval '1 minute'
     OR p_starts_at > now() + make_interval(days => c.max_days_ahead + 1) THEN
    RETURN 'window';
  END IF;
  v_ends := p_starts_at + make_interval(mins => c.duration_minutes);
  PERFORM pg_advisory_xact_lock(hashtextextended(c.id::text, 0));
  -- Collective: everyone on the team attends, so each must be free (their bookings on any calendar).
  IF c.kind = 'collective' AND app.collective_busy(c.id, p_starts_at, v_ends, a.id) THEN RETURN 'taken'; END IF;
  IF c.kind = 'round_robin' THEN
    v_user := app.pick_calendar_member(c.id, p_starts_at, v_ends, coalesce(p_member_ids, '{}'), a.id, a.assigned_user_id);
    IF v_user IS NULL THEN RETURN 'taken'; END IF;
  ELSIF EXISTS (
    SELECT 1 FROM public.appointments x
    WHERE x.calendar_id = c.id AND x.status IN ('booked', 'pending_payment') AND x.id <> a.id
      AND tstzrange(x.starts_at - make_interval(mins => c.buffer_minutes), x.ends_at + make_interval(mins => c.buffer_minutes))
          && tstzrange(p_starts_at, v_ends)
      AND (c.seats_per_slot = 1 OR x.starts_at <> p_starts_at OR x.ends_at <> v_ends)
  ) OR (c.seats_per_slot > 1 AND (
    SELECT count(*) FROM public.appointments x
    WHERE x.calendar_id = c.id AND x.status IN ('booked', 'pending_payment') AND x.id <> a.id AND x.starts_at = p_starts_at AND x.ends_at = v_ends
  ) >= c.seats_per_slot) THEN
    RETURN 'taken';
  END IF;
  UPDATE public.appointments SET starts_at = p_starts_at, ends_at = v_ends, rescheduled_at = now(), reminders_sent = '{}',
    assigned_user_id = CASE WHEN c.kind = 'round_robin' THEN v_user ELSE assigned_user_id END
  WHERE id = a.id AND status = 'booked';
  IF a.contact_id IS NOT NULL THEN
    INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
    VALUES (a.agency_id, a.sub_account_id, a.contact_id,
      'Moved "' || c.name || '" from ' || to_char(a.starts_at AT TIME ZONE c.timezone, 'Dy DD Mon YYYY, HH12:MI AM')
        || ' to ' || to_char(p_starts_at AT TIME ZONE c.timezone, 'Dy DD Mon YYYY, HH12:MI AM') || ' (' || c.timezone || ') using their booking link.');
  END IF;
  RETURN 'ok';
END; $$;
--> statement-breakpoint
-- Members' own connected calendars (Account → Your calendar) block a collective calendar's times too, as for round robin.
CREATE OR REPLACE FUNCTION app.calendar_host_connections(p_calendar_id uuid)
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
  WHERE c.id = p_calendar_id AND c.kind IN ('round_robin', 'collective');
$$;
