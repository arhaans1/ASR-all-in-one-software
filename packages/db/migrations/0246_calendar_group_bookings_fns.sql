-- Group bookings (docs/CALENDARS.md "Group bookings"): a one-person calendar can take several bookings at the same
-- time (calendars.seats_per_slot, e.g. a class of 10). Bookings at exactly the same start and end share the time;
-- any other overlap still takes it. The trigger below keeps every new or moved booking within the seats, whoever makes it.

-- Bookings on a group calendar are marked shared_slot, and the no-overlap rules (one booking per time) skip them.
ALTER TABLE public.appointments DROP CONSTRAINT appointments_no_overlap;
--> statement-breakpoint
ALTER TABLE public.appointments ADD CONSTRAINT appointments_no_overlap
  EXCLUDE USING gist (calendar_id WITH =, (coalesce(assigned_user_id, '00000000-0000-0000-0000-000000000000'::uuid)) WITH =, tstzrange(starts_at, ends_at) WITH &&)
  WHERE (status = 'booked' AND NOT shared_slot);
--> statement-breakpoint
ALTER TABLE public.appointments DROP CONSTRAINT appointments_no_overlap_held;
--> statement-breakpoint
ALTER TABLE public.appointments ADD CONSTRAINT appointments_no_overlap_held
  EXCLUDE USING gist (calendar_id WITH =, (coalesce(assigned_user_id, '00000000-0000-0000-0000-000000000000'::uuid)) WITH =, tstzrange(starts_at, ends_at) WITH &&)
  WHERE (status IN ('booked', 'pending_payment') AND NOT shared_slot);
--> statement-breakpoint

-- Sets shared_slot when a booking is made (or moved to another calendar), and on one-person calendars checks a new
-- or moved booking against the others for the same person (the no-overlap rules' keys): another time that overlaps,
-- or a full time, is refused like an overlap (23P01).
-- Changes that don't add a booking or move it (a status set again, reminders, a paid hold becoming booked) aren't checked.
CREATE FUNCTION app.appointment_seats() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_seats int; v_kind text;
BEGIN
  SELECT c.seats_per_slot, c.kind INTO v_seats, v_kind FROM public.calendars c WHERE c.id = NEW.calendar_id;
  IF TG_OP = 'INSERT' OR NEW.calendar_id IS DISTINCT FROM OLD.calendar_id THEN
    NEW.shared_slot := coalesce(v_seats, 1) > 1;
  END IF;
  IF v_kind IS DISTINCT FROM 'single' OR NEW.status NOT IN ('booked', 'pending_payment') THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.status IN ('booked', 'pending_payment') AND NEW.calendar_id = OLD.calendar_id
     AND NEW.starts_at = OLD.starts_at AND NEW.ends_at = OLD.ends_at THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.calendar_id::text, 0));
  IF EXISTS (
    SELECT 1 FROM public.appointments x
    WHERE x.calendar_id = NEW.calendar_id AND x.id <> NEW.id AND x.status IN ('booked', 'pending_payment')
      AND x.assigned_user_id IS NOT DISTINCT FROM NEW.assigned_user_id
      AND tstzrange(x.starts_at, x.ends_at) && tstzrange(NEW.starts_at, NEW.ends_at)
      AND (x.starts_at <> NEW.starts_at OR x.ends_at <> NEW.ends_at)
  ) OR (
    SELECT count(*) FROM public.appointments x
    WHERE x.calendar_id = NEW.calendar_id AND x.id <> NEW.id AND x.status IN ('booked', 'pending_payment')
      AND x.assigned_user_id IS NOT DISTINCT FROM NEW.assigned_user_id AND x.starts_at = NEW.starts_at AND x.ends_at = NEW.ends_at
  ) >= greatest(coalesce(v_seats, 1), 1) THEN
    RAISE EXCEPTION 'slot taken' USING ERRCODE = '23P01';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.appointment_seats() FROM public;
--> statement-breakpoint
CREATE TRIGGER appointment_seats BEFORE INSERT OR UPDATE OF calendar_id, starts_at, ends_at, status ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION app.appointment_seats();
--> statement-breakpoint

-- The booking page gets the seats (grants unchanged).
DROP FUNCTION app.get_public_calendar(uuid);
--> statement-breakpoint
CREATE FUNCTION app.get_public_calendar(p_calendar_id uuid)
RETURNS TABLE (id uuid, sub_account_id uuid, name text, description text, duration_minutes int, slot_interval_minutes int,
  buffer_minutes int, min_notice_minutes int, max_days_ahead int, timezone text, weekly_hours jsonb, blocked_dates text[],
  location text, confirmation_message text, status text, business_name text, branding jsonb, kind text, members jsonb,
  date_hours jsonb, booking_questions jsonb, seats_per_slot int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.id, c.sub_account_id, c.name, c.description, c.duration_minutes, c.slot_interval_minutes, c.buffer_minutes,
    c.min_notice_minutes, c.max_days_ahead, c.timezone, c.weekly_hours, c.blocked_dates, c.location,
    c.confirmation_message, c.status, s.name, a.branding, c.kind,
    CASE WHEN c.kind = 'round_robin' THEN coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', m.id, 'weeklyHours', coalesce(m.weekly_hours, c.weekly_hours)) ORDER BY m.priority, m.id)
      FROM public.calendar_members m WHERE m.calendar_id = c.id), '[]'::jsonb) ELSE '[]'::jsonb END,
    c.date_hours, c.booking_questions, c.seats_per_slot
  FROM public.calendars c
  JOIN public.sub_accounts s ON s.id = c.sub_account_id
  JOIN public.agencies a ON a.id = c.agency_id
  WHERE c.id = p_calendar_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_public_calendar(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_public_calendar(uuid) TO anon, authenticated;
--> statement-breakpoint

-- Visitors book a seat; the same person can't take two seats at one time (P0006).
CREATE OR REPLACE FUNCTION app.book_appointment(p_calendar_id uuid, p_starts_at timestamptz, p_contact jsonb, p_notes text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c record;
  v_ends timestamptz;
  v_contact uuid;
  v_id uuid;
  v_paid boolean;
  v_email text := nullif(lower(trim(p_contact ->> 'email')), '');
  v_phone text := nullif(trim(p_contact ->> 'phone'), '');
  v_answers jsonb := CASE WHEN jsonb_typeof(p_contact -> 'answers') = 'array' THEN p_contact -> 'answers' ELSE '[]'::jsonb END;
  v_answer_text text;
BEGIN
  -- Answers to the booking questions (checked by the server): [{id, label, value}], kept small.
  IF jsonb_array_length(v_answers) > 10 OR length(v_answers::text) > 12000 THEN
    RAISE EXCEPTION 'too many answers' USING ERRCODE = '22023';
  END IF;
  SELECT string_agg(left(x ->> 'label', 200) || ': ' || left(x ->> 'value', 2000), E'\n') INTO v_answer_text
  FROM jsonb_array_elements(v_answers) x WHERE coalesce(x ->> 'value', '') <> '';
  SELECT * INTO c FROM public.calendars WHERE id = p_calendar_id AND status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION 'calendar not available' USING ERRCODE = 'P0002'; END IF;
  v_paid := c.product_id IS NOT NULL;
  IF v_paid AND app.calendar_payable_product(c.id) IS NULL THEN RAISE EXCEPTION 'payment not available' USING ERRCODE = 'P0004'; END IF;
  IF p_starts_at < now() + make_interval(mins => c.min_notice_minutes) - interval '1 minute'
     OR p_starts_at > now() + make_interval(days => c.max_days_ahead + 1) THEN
    RAISE EXCEPTION 'outside booking window' USING ERRCODE = '22023';
  END IF;
  IF v_email IS NULL AND v_phone IS NULL THEN
    RAISE EXCEPTION 'email or phone required' USING ERRCODE = '22023';
  END IF;
  IF v_paid AND v_email IS NULL THEN
    RAISE EXCEPTION 'email required for payment' USING ERRCODE = 'P0005';
  END IF;
  IF cardinality(c.blocked_tags) > 0 AND EXISTS (
    SELECT 1 FROM public.contacts ct
    WHERE ct.sub_account_id = c.sub_account_id AND ct.tags && c.blocked_tags
      AND ((v_email IS NOT NULL AND lower(ct.email) = v_email) OR (v_phone IS NOT NULL AND ct.phone = v_phone))
  ) THEN
    RAISE EXCEPTION 'not eligible to book' USING ERRCODE = 'P0003';
  END IF;
  v_ends := p_starts_at + make_interval(mins => c.duration_minutes);

  PERFORM pg_advisory_xact_lock(hashtextextended(p_calendar_id::text, 0));
  PERFORM app.release_booking_holds(c.id);
  -- A group calendar's bookings at exactly this time share it (up to the seats); any other overlap takes the slot.
  IF EXISTS (
    SELECT 1 FROM public.appointments a
    WHERE a.calendar_id = c.id AND a.status IN ('booked', 'pending_payment')
      AND tstzrange(a.starts_at - make_interval(mins => c.buffer_minutes), a.ends_at + make_interval(mins => c.buffer_minutes))
          && tstzrange(p_starts_at, v_ends)
      AND (c.seats_per_slot = 1 OR a.starts_at <> p_starts_at OR a.ends_at <> v_ends)
  ) OR (c.seats_per_slot > 1 AND (
    SELECT count(*) FROM public.appointments a
    WHERE a.calendar_id = c.id AND a.status IN ('booked', 'pending_payment') AND a.starts_at = p_starts_at AND a.ends_at = v_ends
  ) >= c.seats_per_slot) THEN
    RAISE EXCEPTION 'slot taken' USING ERRCODE = '23P01';
  END IF;

  v_contact := app.upsert_public_contact(c.agency_id, c.sub_account_id, p_contact, c.tags, 'Booking: ' || c.name);
  IF c.seats_per_slot > 1 AND EXISTS (
    SELECT 1 FROM public.appointments a
    WHERE a.calendar_id = c.id AND a.contact_id = v_contact AND a.status IN ('booked', 'pending_payment') AND a.starts_at = p_starts_at
  ) THEN
    RAISE EXCEPTION 'already booked' USING ERRCODE = 'P0006';
  END IF;
  INSERT INTO public.appointments (agency_id, sub_account_id, calendar_id, contact_id, starts_at, ends_at, notes, source, status, answers)
  VALUES (c.agency_id, c.sub_account_id, c.id, v_contact, p_starts_at, v_ends, left(nullif(trim(p_notes), ''), 2000), 'booking page',
    CASE WHEN v_paid THEN 'pending_payment' ELSE 'booked' END, v_answers)
  RETURNING id INTO v_id;
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
  VALUES (c.agency_id, c.sub_account_id, v_contact,
    left('Booked "' || c.name || '" for ' || to_char(p_starts_at AT TIME ZONE c.timezone, 'Dy DD Mon YYYY, HH12:MI AM') || ' (' || c.timezone || ')'
      || CASE WHEN v_paid THEN ', awaiting payment' ELSE '' END
      || coalesce(E'\n\n' || v_answer_text, '')
      || coalesce(E'\n\n' || nullif(trim(p_notes), ''), ''), 4000));
  RETURN v_id;
END;
$$;
--> statement-breakpoint

-- The visitor's own reschedule link: a group time with a free seat can be chosen (grants unchanged).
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
