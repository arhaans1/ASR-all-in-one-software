-- Booking emails (docs/CALENDARS.md "Booking messages"): besides the confirmation and reminders, a "rescheduled" notice
-- with the new time after a move and a "cancelled" notice (email only) after a cancellation, each sent right after the
-- visitor's request as well as by the jobs tick. These replace app.appointment_due_reminders / appointment_mark_reminder
-- for the app (left in place for the deploy before this one).

-- Due booking messages, all bookings (the tick) or one (right after the visitor books, moves or cancels).
--  - "confirmation" for a new booking, "rescheduled" once it was moved (a move clears reminders_sent): one of the two per
--    booking or move, within a day;
--  - "cancelled" within an hour of a cancellation, only for a booking that had its confirmation (not unpaid holds), still
--    in the future;
--  - "r:<minutes>" reminders, as before.
CREATE FUNCTION app.appointment_messages_due(p_limit int, p_appointment_id uuid DEFAULT NULL)
RETURNS TABLE (appointment_id uuid, agency_id uuid, sub_account_id uuid, contact_id uuid, kind text, email text, phone text, first_name text,
  unsubscribed boolean, calendar_name text, starts_at timestamptz, ends_at timestamptz, timezone text, location text, origin text,
  notifications jsonb, business_name text, plan text, meeting_url text, host_name text, host_user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.id, a.agency_id, a.sub_account_id, a.contact_id, k.kind, ct.email, ct.phone, ct.first_name, ct.unsubscribed_at IS NOT NULL,
    c.name, a.starts_at, a.ends_at, c.timezone, c.location, a.origin, c.notifications, s.name, ag.plan, a.meeting_url,
    (SELECT coalesce(nullif(p.full_name, ''), p.email) FROM public.profiles p
     WHERE p.id = CASE WHEN c.kind = 'round_robin' THEN a.assigned_user_id ELSE c.owner_user_id END),
    CASE WHEN c.kind = 'round_robin' THEN a.assigned_user_id ELSE coalesce(a.assigned_user_id, c.owner_user_id) END
  FROM public.appointments a
  JOIN public.calendars c ON c.id = a.calendar_id
  JOIN public.contacts ct ON ct.id = a.contact_id
  JOIN public.sub_accounts s ON s.id = a.sub_account_id
  JOIN public.agencies ag ON ag.id = a.agency_id
  CROSS JOIN LATERAL (
    SELECT CASE WHEN a.rescheduled_at IS NULL THEN 'confirmation' ELSE 'rescheduled' END AS kind, NULL::int AS mins
    WHERE a.status = 'booked' AND c.notifications -> 'confirmation' IS DISTINCT FROM 'false'::jsonb
    UNION ALL
    SELECT 'cancelled', NULL WHERE a.status = 'cancelled'
    UNION ALL
    SELECT 'r:' || r.m, r.m::int
    FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(c.notifications -> 'reminders') = 'array' THEN c.notifications -> 'reminders' ELSE '[1440, 60]'::jsonb END) r(m)
    WHERE a.status = 'booked' AND r.m ~ '^[0-9]{1,5}$' AND r.m::int BETWEEN 15 AND 20160
  ) k
  WHERE a.status IN ('booked', 'cancelled') AND a.starts_at > now()
    AND (p_appointment_id IS NULL OR a.id = p_appointment_id)
    AND (c.notifications -> 'email' = 'true'::jsonb OR c.notifications ->> 'whatsapp' IN ('qr', 'api'))
    AND NOT (k.kind = ANY (a.reminders_sent))
    AND CASE
      WHEN k.kind IN ('confirmation', 'rescheduled') THEN NOT (a.reminders_sent && ARRAY['confirmation', 'rescheduled'])
        AND coalesce(a.rescheduled_at, a.created_at) > now() - interval '1 day'
      WHEN k.kind = 'cancelled' THEN a.reminders_sent && ARRAY['confirmation', 'rescheduled'] AND a.updated_at > now() - interval '1 hour'
      ELSE now() BETWEEN a.starts_at - make_interval(mins => k.mins) AND a.starts_at - make_interval(mins => k.mins / 4)
        AND coalesce(a.rescheduled_at, a.created_at) < a.starts_at - make_interval(mins => k.mins) END
  ORDER BY a.starts_at
  LIMIT least(greatest(p_limit, 1), 200);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.appointment_messages_due(int, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.appointment_messages_due(int, uuid) TO app_service;
--> statement-breakpoint

-- Claims one booking message before it's sent: true only for the caller that marked it, so the tick and the visitor's
-- request never both send it.
CREATE FUNCTION app.appointment_claim_message(p_appointment_id uuid, p_kind text) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  WITH claimed AS (
    UPDATE public.appointments SET reminders_sent = array_append(reminders_sent, left(p_kind, 20))
    WHERE id = p_appointment_id AND NOT (left(p_kind, 20) = ANY (reminders_sent))
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM claimed);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.appointment_claim_message(uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.appointment_claim_message(uuid, text) TO app_service;
