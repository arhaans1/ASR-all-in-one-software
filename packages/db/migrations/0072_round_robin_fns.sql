-- Round-robin team calendars: bookings are shared out among the calendar's members, each with
-- their own availability. A member is busy whenever they have a booked appointment assigned to
-- them on any calendar.

-- Booked appointments may not overlap on one calendar for the same person (round robin lets two
-- members be booked at the same time; a one-person calendar keeps the old rule, its bookings
-- having no assigned member).
ALTER TABLE public.appointments DROP CONSTRAINT appointments_no_overlap;
--> statement-breakpoint
ALTER TABLE public.appointments ADD CONSTRAINT appointments_no_overlap
  EXCLUDE USING gist (calendar_id WITH =, (coalesce(assigned_user_id, '00000000-0000-0000-0000-000000000000'::uuid)) WITH =, tstzrange(starts_at, ends_at) WITH &&)
  WHERE (status = 'booked');
--> statement-breakpoint

-- Who can be on a client's round-robin calendar: the client account's team or the agency's team.
CREATE FUNCTION app.can_host_for(p_sub_account_id uuid, p_user_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.sub_account_members m WHERE m.sub_account_id = p_sub_account_id AND m.user_id = p_user_id)
      OR EXISTS (SELECT 1 FROM public.agency_members m JOIN public.sub_accounts s ON s.agency_id = m.agency_id
                 WHERE s.id = p_sub_account_id AND m.user_id = p_user_id);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.can_host_for(uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.can_host_for(uuid, uuid) TO authenticated;
--> statement-breakpoint

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.calendar_members FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.calendar_members FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.calendar_members ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY calendar_members_select ON public.calendar_members FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'calendars'));
--> statement-breakpoint
CREATE POLICY calendar_members_write ON public.calendar_members FOR ALL TO authenticated
  USING (app.can_manage_sub_account(sub_account_id))
  WITH CHECK (app.can_manage_sub_account(sub_account_id) AND app.can_host_for(sub_account_id, user_id));
--> statement-breakpoint

-- The public calendar now says whether it's a team calendar, and each member's hours (by an opaque
-- member id; no names or user ids reach visitors).
DROP FUNCTION app.get_public_calendar(uuid);
--> statement-breakpoint
CREATE FUNCTION app.get_public_calendar(p_calendar_id uuid)
RETURNS TABLE (id uuid, sub_account_id uuid, name text, description text, duration_minutes int, slot_interval_minutes int,
  buffer_minutes int, min_notice_minutes int, max_days_ahead int, timezone text, weekly_hours jsonb, blocked_dates text[],
  location text, confirmation_message text, status text, business_name text, branding jsonb, kind text, members jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.id, c.sub_account_id, c.name, c.description, c.duration_minutes, c.slot_interval_minutes, c.buffer_minutes,
    c.min_notice_minutes, c.max_days_ahead, c.timezone, c.weekly_hours, c.blocked_dates, c.location,
    c.confirmation_message, c.status, s.name, a.branding, c.kind,
    CASE WHEN c.kind = 'round_robin' THEN coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', m.id, 'weeklyHours', coalesce(m.weekly_hours, c.weekly_hours)) ORDER BY m.priority, m.id)
      FROM public.calendar_members m WHERE m.calendar_id = c.id), '[]'::jsonb) ELSE '[]'::jsonb END
  FROM public.calendars c
  JOIN public.sub_accounts s ON s.id = c.sub_account_id
  JOIN public.agencies a ON a.id = c.agency_id
  WHERE c.id = p_calendar_id;
$$;
--> statement-breakpoint

-- Busy times of each member of a team calendar (their booked appointments on any calendar).
CREATE FUNCTION app.calendar_team_busy(p_calendar_id uuid, p_from timestamptz, p_to timestamptz)
RETURNS TABLE (member_id uuid, starts_at timestamptz, ends_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.id, a.starts_at, a.ends_at
  FROM public.calendar_members m
  JOIN public.appointments a ON a.assigned_user_id = m.user_id AND a.status = 'booked'
  WHERE m.calendar_id = p_calendar_id AND a.starts_at < p_to AND a.ends_at > p_from AND p_to - p_from <= interval '400 days'
  ORDER BY a.starts_at;
$$;
--> statement-breakpoint

-- Picks the member for a booking among `p_member_ids` (members whose hours include the time; the
-- app checks hours), skipping anyone already booked then (with the calendar's buffer).
-- "availability": priority, then whoever was booked least recently. "equal": fewest bookings on
-- this calendar in the last 30 days, then the same.
CREATE FUNCTION app.pick_calendar_member(p_calendar_id uuid, p_starts_at timestamptz, p_ends_at timestamptz, p_member_ids uuid[], p_except uuid, p_prefer_user uuid)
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
    AND NOT EXISTS (
      SELECT 1 FROM public.appointments a
      WHERE a.assigned_user_id = m.user_id AND a.status = 'booked' AND a.id IS DISTINCT FROM p_except
        AND tstzrange(a.starts_at - make_interval(mins => c.buffer_minutes), a.ends_at + make_interval(mins => c.buffer_minutes))
            && tstzrange(p_starts_at, p_ends_at))
  ORDER BY
    (m.user_id IS NOT DISTINCT FROM p_prefer_user) DESC,
    CASE WHEN c.distribution = 'equal' THEN (
      SELECT count(*) FROM public.appointments a
      WHERE a.calendar_id = c.id AND a.assigned_user_id = m.user_id AND a.status <> 'cancelled' AND a.created_at > now() - interval '30 days') END ASC NULLS LAST,
    m.priority ASC,
    (SELECT max(a.created_at) FROM public.appointments a WHERE a.calendar_id = c.id AND a.assigned_user_id = m.user_id) ASC NULLS FIRST,
    m.id
  LIMIT 1;
  RETURN v_user;
END; $$;
--> statement-breakpoint

-- A visitor books a team calendar: same rules as app.book_appointment, plus choosing the member.
CREATE FUNCTION app.book_team_appointment(p_calendar_id uuid, p_starts_at timestamptz, p_contact jsonb, p_notes text, p_member_ids uuid[])
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c record;
  v_ends timestamptz;
  v_contact uuid;
  v_user uuid;
  v_id uuid;
  v_email text := nullif(lower(trim(p_contact ->> 'email')), '');
  v_phone text := nullif(trim(p_contact ->> 'phone'), '');
BEGIN
  SELECT * INTO c FROM public.calendars WHERE id = p_calendar_id AND status = 'active' AND kind = 'round_robin';
  IF NOT FOUND THEN RAISE EXCEPTION 'calendar not available' USING ERRCODE = 'P0002'; END IF;
  IF p_starts_at < now() + make_interval(mins => c.min_notice_minutes) - interval '1 minute'
     OR p_starts_at > now() + make_interval(days => c.max_days_ahead + 1) THEN
    RAISE EXCEPTION 'outside booking window' USING ERRCODE = '22023';
  END IF;
  IF v_email IS NULL AND v_phone IS NULL THEN
    RAISE EXCEPTION 'email or phone required' USING ERRCODE = '22023';
  END IF;
  IF cardinality(c.blocked_tags) > 0 AND EXISTS (
    SELECT 1 FROM public.contacts ct
    WHERE ct.sub_account_id = c.sub_account_id AND ct.tags && c.blocked_tags
      AND ((v_email IS NOT NULL AND lower(ct.email) = v_email) OR (v_phone IS NOT NULL AND ct.phone = v_phone))
  ) THEN
    RAISE EXCEPTION 'not eligible to book' USING ERRCODE = 'P0003';
  END IF;
  v_ends := p_starts_at + make_interval(mins => c.duration_minutes);
  v_user := app.pick_calendar_member(c.id, p_starts_at, v_ends, coalesce(p_member_ids, '{}'), NULL, NULL);
  IF v_user IS NULL THEN RAISE EXCEPTION 'slot taken' USING ERRCODE = '23P01'; END IF;

  v_contact := app.upsert_public_contact(c.agency_id, c.sub_account_id, p_contact, c.tags, 'Booking: ' || c.name);
  INSERT INTO public.appointments (agency_id, sub_account_id, calendar_id, contact_id, starts_at, ends_at, notes, source, assigned_user_id)
  VALUES (c.agency_id, c.sub_account_id, c.id, v_contact, p_starts_at, v_ends, left(nullif(trim(p_notes), ''), 2000), 'booking page', v_user)
  RETURNING id INTO v_id;
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
  VALUES (c.agency_id, c.sub_account_id, v_contact,
    left('Booked "' || c.name || '" for ' || to_char(p_starts_at AT TIME ZONE c.timezone, 'Dy DD Mon YYYY, HH12:MI AM') || ' (' || c.timezone || ')'
      || ' with ' || coalesce((SELECT nullif(p.full_name, '') FROM public.profiles p WHERE p.id = v_user), (SELECT p.email FROM public.profiles p WHERE p.id = v_user), 'the team')
      || coalesce(E'\n\n' || nullif(trim(p_notes), ''), ''), 4000));
  RETURN v_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_public_calendar(uuid), app.calendar_team_busy(uuid, timestamptz, timestamptz),
  app.book_team_appointment(uuid, timestamptz, jsonb, text, uuid[]), app.pick_calendar_member(uuid, timestamptz, timestamptz, uuid[], uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_public_calendar(uuid), app.calendar_team_busy(uuid, timestamptz, timestamptz),
  app.book_team_appointment(uuid, timestamptz, jsonb, text, uuid[]) TO anon, authenticated;
--> statement-breakpoint

-- Moving a booking (visitor's link). On a team calendar the same person keeps it when they're free
-- at the new time; otherwise another free member (from `p_member_ids`) takes it.
DROP FUNCTION app.reschedule_appointment_public(uuid, timestamptz);
--> statement-breakpoint
CREATE FUNCTION app.reschedule_appointment_public(p_appointment_id uuid, p_starts_at timestamptz, p_member_ids uuid[] DEFAULT NULL) RETURNS text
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
  IF c.kind = 'round_robin' THEN
    v_user := app.pick_calendar_member(c.id, p_starts_at, v_ends, coalesce(p_member_ids, '{}'), a.id, a.assigned_user_id);
    IF v_user IS NULL THEN RETURN 'taken'; END IF;
  ELSIF EXISTS (
    SELECT 1 FROM public.appointments x
    WHERE x.calendar_id = c.id AND x.status = 'booked' AND x.id <> a.id
      AND tstzrange(x.starts_at - make_interval(mins => c.buffer_minutes), x.ends_at + make_interval(mins => c.buffer_minutes))
          && tstzrange(p_starts_at, v_ends)
  ) THEN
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
REVOKE ALL ON FUNCTION app.reschedule_appointment_public(uuid, timestamptz, uuid[]) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.reschedule_appointment_public(uuid, timestamptz, uuid[]) TO app_service;
