-- Redirect after booking (docs/CALENDARS.md "After booking"): a free booking can send the visitor to a page of the
-- account's own (e.g. a funnel's thank-you page) instead of showing the confirmation. Paid bookings still go to the
-- payment page, and from there to the product's own redirect.
ALTER TABLE "calendars" ADD COLUMN "redirect_url" text;
--> statement-breakpoint
ALTER TABLE public.calendars ADD CONSTRAINT calendars_redirect_url_https CHECK (redirect_url IS NULL OR (redirect_url ~ '^https://' AND length(redirect_url) <= 500));
--> statement-breakpoint

-- The booking page gets the redirect (grants unchanged).
DROP FUNCTION app.get_public_calendar(uuid);
--> statement-breakpoint
CREATE FUNCTION app.get_public_calendar(p_calendar_id uuid)
RETURNS TABLE (id uuid, sub_account_id uuid, name text, description text, duration_minutes int, slot_interval_minutes int,
  buffer_minutes int, min_notice_minutes int, max_days_ahead int, timezone text, weekly_hours jsonb, blocked_dates text[],
  location text, confirmation_message text, status text, business_name text, branding jsonb, kind text, members jsonb,
  date_hours jsonb, booking_questions jsonb, seats_per_slot int, redirect_url text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.id, c.sub_account_id, c.name, c.description, c.duration_minutes, c.slot_interval_minutes, c.buffer_minutes,
    c.min_notice_minutes, c.max_days_ahead, c.timezone, c.weekly_hours, c.blocked_dates, c.location,
    c.confirmation_message, c.status, s.name, a.branding, c.kind,
    CASE WHEN c.kind IN ('round_robin', 'collective') THEN coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', m.id, 'weeklyHours', coalesce(m.weekly_hours, c.weekly_hours)) ORDER BY m.priority, m.id)
      FROM public.calendar_members m WHERE m.calendar_id = c.id), '[]'::jsonb) ELSE '[]'::jsonb END,
    c.date_hours, c.booking_questions, c.seats_per_slot, c.redirect_url
  FROM public.calendars c
  JOIN public.sub_accounts s ON s.id = c.sub_account_id AND s.deleted_at IS NULL
  JOIN public.agencies a ON a.id = c.agency_id AND a.deleted_at IS NULL
  WHERE c.id = p_calendar_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_public_calendar(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_public_calendar(uuid) TO anon, authenticated;
