-- Appointment confirmations and reminders (email / WhatsApp) and the visitor's cancel / reschedule
-- link. All server-only (app_service): the app checks the signed manage link before calling these.

-- Booking messages that are due now. Turned off unless the calendar's notifications enable email
-- or WhatsApp. Confirmation: within a day of booking (or moving). Reminder of N minutes: from N
-- minutes before until N/4 minutes before, and only if it was booked before that point.
CREATE FUNCTION app.appointment_due_reminders(p_limit int)
RETURNS TABLE (appointment_id uuid, agency_id uuid, sub_account_id uuid, contact_id uuid, kind text, email text, phone text, first_name text,
  unsubscribed boolean, calendar_name text, starts_at timestamptz, ends_at timestamptz, timezone text, location text, origin text,
  notifications jsonb, business_name text, plan text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.id, a.agency_id, a.sub_account_id, a.contact_id, k.kind, ct.email, ct.phone, ct.first_name, ct.unsubscribed_at IS NOT NULL,
    c.name, a.starts_at, a.ends_at, c.timezone, c.location, a.origin, c.notifications, s.name, ag.plan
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
CREATE FUNCTION app.appointment_mark_reminder(p_appointment_id uuid, p_kind text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.appointments SET reminders_sent = array_append(reminders_sent, left(p_kind, 20))
  WHERE id = p_appointment_id AND NOT (p_kind = ANY (reminders_sent));
$$;
--> statement-breakpoint
-- Queues a booking message in the contact's thread, checking the plan's monthly limit.
CREATE FUNCTION app.appointment_queue_message(p_appointment_id uuid, p_channel text, p_subject text, p_body text, p_limit int)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  a record;
  v_conv uuid;
  v_msg uuid;
  v_meter text := CASE WHEN p_channel = 'email' THEN 'email' ELSE 'whatsapp' END;
BEGIN
  IF p_channel NOT IN ('email', 'whatsapp', 'whatsapp_qr') THEN RAISE EXCEPTION 'bad channel' USING ERRCODE = '22023'; END IF;
  SELECT * INTO a FROM public.appointments WHERE id = p_appointment_id AND contact_id IS NOT NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF p_limit IS NOT NULL AND (
    SELECT coalesce(sum(u.quantity), 0) FROM public.usage_events u
    WHERE u.agency_id = a.agency_id AND u.meter = v_meter AND u.occurred_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
  ) + 1 > p_limit THEN
    RAISE EXCEPTION 'plan limit reached' USING ERRCODE = 'P0004';
  END IF;
  INSERT INTO public.conversations (agency_id, sub_account_id, contact_id) VALUES (a.agency_id, a.sub_account_id, a.contact_id)
  ON CONFLICT (contact_id) DO UPDATE SET status = public.conversations.status
  RETURNING id INTO v_conv;
  INSERT INTO public.messages (agency_id, sub_account_id, conversation_id, direction, channel, subject, body, status)
  VALUES (a.agency_id, a.sub_account_id, v_conv, 'outbound', p_channel, left(p_subject, 200), left(p_body, 10000), 'queued')
  RETURNING id INTO v_msg;
  INSERT INTO public.usage_events (agency_id, sub_account_id, meter, quantity, metadata)
  VALUES (a.agency_id, a.sub_account_id, v_meter, 1, jsonb_build_object('message_id', v_msg, 'appointment_id', a.id));
  RETURN v_msg;
END; $$;
--> statement-breakpoint
-- Remembers the site a visitor booked on (for their manage link). Only set once.
CREATE FUNCTION app.appointment_set_origin(p_appointment_id uuid, p_origin text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.appointments SET origin = left(p_origin, 200)
  WHERE id = p_appointment_id AND origin IS NULL AND p_origin ~ '^https?://[^/\s]+$';
$$;
--> statement-breakpoint
-- What the visitor's manage page shows: the booking and its calendar's rules.
CREATE FUNCTION app.public_appointment(p_appointment_id uuid)
RETURNS TABLE (id uuid, status text, starts_at timestamptz, ends_at timestamptz, first_name text, calendar_id uuid, calendar_name text,
  calendar_status text, timezone text, location text, notifications jsonb, business_name text, branding jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.id, a.status, a.starts_at, a.ends_at, ct.first_name, c.id, c.name, c.status, c.timezone, c.location, c.notifications, s.name, ag.branding
  FROM public.appointments a
  JOIN public.calendars c ON c.id = a.calendar_id
  JOIN public.sub_accounts s ON s.id = a.sub_account_id
  JOIN public.agencies ag ON ag.id = a.agency_id
  LEFT JOIN public.contacts ct ON ct.id = a.contact_id
  WHERE a.id = p_appointment_id;
$$;
--> statement-breakpoint
-- The visitor cancels through their link. Returns 'ok', 'gone' (not booked any more), 'off'
-- (the calendar doesn't allow it) or 'late' (too close to the start).
CREATE FUNCTION app.cancel_appointment_public(p_appointment_id uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE a record; c record;
BEGIN
  SELECT * INTO a FROM public.appointments WHERE id = p_appointment_id FOR UPDATE;
  IF NOT FOUND OR a.status <> 'booked' OR a.starts_at <= now() THEN RETURN 'gone'; END IF;
  SELECT * INTO c FROM public.calendars WHERE id = a.calendar_id;
  IF c.notifications -> 'allowCancel' = 'false'::jsonb THEN RETURN 'off'; END IF;
  IF a.starts_at < now() + make_interval(hours => app.manage_cutoff_hours(c.notifications)) THEN RETURN 'late'; END IF;
  UPDATE public.appointments SET status = 'cancelled' WHERE id = a.id;
  IF a.contact_id IS NOT NULL THEN
    INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
    VALUES (a.agency_id, a.sub_account_id, a.contact_id,
      'Cancelled "' || c.name || '" for ' || to_char(a.starts_at AT TIME ZONE c.timezone, 'Dy DD Mon YYYY, HH12:MI AM') || ' (' || c.timezone || ') using their booking link.');
  END IF;
  RETURN 'ok';
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.manage_cutoff_hours(p_notifications jsonb) RETURNS int
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN coalesce(p_notifications ->> 'manageCutoffHours', '') ~ '^[0-9]{1,3}$' THEN least((p_notifications ->> 'manageCutoffHours')::int, 168) ELSE 2 END;
$$;
--> statement-breakpoint
-- The visitor moves their booking to another time through their link (the app has already checked
-- the time against opening hours). Returns 'ok', 'gone', 'off', 'late', 'window' (outside the
-- booking window) or 'taken'. Reminders start over for the new time.
CREATE FUNCTION app.reschedule_appointment_public(p_appointment_id uuid, p_starts_at timestamptz) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE a record; c record; v_ends timestamptz;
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
  IF EXISTS (
    SELECT 1 FROM public.appointments x
    WHERE x.calendar_id = c.id AND x.status = 'booked' AND x.id <> a.id
      AND tstzrange(x.starts_at - make_interval(mins => c.buffer_minutes), x.ends_at + make_interval(mins => c.buffer_minutes))
          && tstzrange(p_starts_at, v_ends)
  ) THEN
    RETURN 'taken';
  END IF;
  UPDATE public.appointments SET starts_at = p_starts_at, ends_at = v_ends, rescheduled_at = now(), reminders_sent = '{}'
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
REVOKE ALL ON FUNCTION app.appointment_due_reminders(int), app.appointment_mark_reminder(uuid, text),
  app.appointment_queue_message(uuid, text, text, text, int), app.appointment_set_origin(uuid, text), app.public_appointment(uuid),
  app.cancel_appointment_public(uuid), app.reschedule_appointment_public(uuid, timestamptz), app.manage_cutoff_hours(jsonb) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.appointment_due_reminders(int), app.appointment_mark_reminder(uuid, text),
  app.appointment_queue_message(uuid, text, text, text, int), app.appointment_set_origin(uuid, text), app.public_appointment(uuid),
  app.cancel_appointment_public(uuid), app.reschedule_appointment_public(uuid, timestamptz), app.manage_cutoff_hours(jsonb) TO app_service;
