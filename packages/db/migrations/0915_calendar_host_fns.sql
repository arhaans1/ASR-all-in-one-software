-- The public booking page shows the host (docs/CALENDARS.md "Booking page"): the name and https photo set on the
-- calendar (calendars.host_name / host_photo_url), beside the meeting's description. Same grants as before.
DROP FUNCTION app.get_public_calendar(uuid);
--> statement-breakpoint
CREATE FUNCTION app.get_public_calendar(p_calendar_id uuid)
RETURNS TABLE (id uuid, sub_account_id uuid, name text, description text, duration_minutes int, slot_interval_minutes int,
  buffer_minutes int, min_notice_minutes int, max_days_ahead int, timezone text, weekly_hours jsonb, blocked_dates text[],
  location text, confirmation_message text, status text, business_name text, branding jsonb, kind text, members jsonb,
  date_hours jsonb, booking_questions jsonb, seats_per_slot int, redirect_url text,
  host_name text, host_photo_url text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.id, c.sub_account_id, c.name, c.description, c.duration_minutes, c.slot_interval_minutes, c.buffer_minutes,
    c.min_notice_minutes, c.max_days_ahead, c.timezone, c.weekly_hours, c.blocked_dates, c.location,
    c.confirmation_message, c.status, s.name,
    (coalesce(a.branding, '{}'::jsonb) - 'logoUrl' - 'logoUrlDark') || jsonb_strip_nulls(jsonb_build_object(
      'logoUrl', CASE WHEN btrim(tp.logo_url) ~* '^https://' THEN btrim(tp.logo_url) END,
      'primaryColor', CASE WHEN bk.colors[1] ~* '^#[0-9a-f]{6}$' THEN bk.colors[1] END)),
    c.kind,
    CASE WHEN c.kind IN ('round_robin', 'collective') THEN coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', m.id, 'weeklyHours', coalesce(m.weekly_hours, c.weekly_hours)) ORDER BY m.priority, m.id)
      FROM public.calendar_members m WHERE m.calendar_id = c.id), '[]'::jsonb) ELSE '[]'::jsonb END,
    c.date_hours, c.booking_questions, c.seats_per_slot, c.redirect_url,
    nullif(btrim(c.host_name), ''), CASE WHEN btrim(c.host_photo_url) ~* '^https://' THEN btrim(c.host_photo_url) END
  FROM public.calendars c
  JOIN public.sub_accounts s ON s.id = c.sub_account_id AND s.deleted_at IS NULL
  JOIN public.agencies a ON a.id = c.agency_id AND a.deleted_at IS NULL
  LEFT JOIN public.tax_profiles tp ON tp.sub_account_id = c.sub_account_id
  LEFT JOIN public.brand_kits bk ON bk.sub_account_id = c.sub_account_id
  WHERE c.id = p_calendar_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_public_calendar(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_public_calendar(uuid) TO anon, authenticated;
--> statement-breakpoint
-- Paid bookings on a funnel page (docs/CALENDARS.md "Booking calendar in a funnel"): the funnel's next step is kept on
-- the booking, on the site they booked on only (its origin, set first), and /pay/return sends them there once paid.
CREATE FUNCTION app.appointment_set_after_url(p_appointment_id uuid, p_url text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.appointments SET after_url = p_url
  WHERE id = p_appointment_id AND after_url IS NULL AND origin IS NOT NULL
    AND char_length(p_url) <= 1000 AND p_url !~ '\s' AND left(p_url, char_length(origin) + 1) = origin || '/';
$$;
--> statement-breakpoint
CREATE FUNCTION app.appointment_after(p_appointment_id uuid)
RETURNS TABLE (after_url text, starts_at timestamptz, ends_at timestamptz, calendar_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.after_url, a.starts_at, a.ends_at, c.name
  FROM public.appointments a JOIN public.calendars c ON c.id = a.calendar_id
  WHERE a.id = p_appointment_id AND a.after_url IS NOT NULL;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.appointment_set_after_url(uuid, text), app.appointment_after(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.appointment_set_after_url(uuid, text), app.appointment_after(uuid) TO app_service;
