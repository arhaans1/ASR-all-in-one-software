-- "Look busy" (docs/CALENDARS.md): the public calendar also returns the share of open times the booking page hides.
-- A new column in the result, so the function is dropped and made again with the same grants.
DROP FUNCTION app.get_public_calendar(uuid);
--> statement-breakpoint
CREATE FUNCTION app.get_public_calendar(p_calendar_id uuid)
RETURNS TABLE (id uuid, sub_account_id uuid, name text, description text, duration_minutes int, slot_interval_minutes int,
  buffer_minutes int, min_notice_minutes int, max_days_ahead int, timezone text, weekly_hours jsonb, blocked_dates text[],
  location text, confirmation_message text, status text, business_name text, branding jsonb, kind text, members jsonb,
  date_hours jsonb, booking_questions jsonb, seats_per_slot int, redirect_url text,
  host_name text, host_photo_url text, duration_options int[], look_busy_percent int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.id, c.sub_account_id, c.name, c.description, c.duration_minutes, c.slot_interval_minutes, c.buffer_minutes,
    c.min_notice_minutes, c.max_days_ahead, c.timezone, c.weekly_hours, c.blocked_dates, c.location,
    c.confirmation_message, c.status, s.name,
    (coalesce(a.branding, '{}'::jsonb) - 'logoUrl' - 'logoUrlDark') || jsonb_strip_nulls(jsonb_build_object(
      'logoUrl', CASE WHEN btrim(tp.logo_url) ~* '^https://' THEN btrim(tp.logo_url) END,
      'primaryColor', CASE WHEN bk.colors[1] ~* '^#[0-9a-f]{6}$' THEN bk.colors[1] END)),
    c.kind,
    CASE WHEN c.kind IN ('round_robin', 'collective') THEN coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', m.id, 'weeklyHours', coalesce(m.weekly_hours, c.weekly_hours))
          -- Round robin with "Visitors pick who they meet": each member's name (never their email), so the visitor can choose.
          || CASE WHEN c.kind = 'round_robin' AND c.visitor_picks_host
               THEN jsonb_build_object('name', coalesce(nullif(btrim(p.full_name), ''), 'Team member')) ELSE '{}'::jsonb END
        ORDER BY m.priority, m.id)
      FROM public.calendar_members m LEFT JOIN public.profiles p ON p.id = m.user_id
      WHERE m.calendar_id = c.id), '[]'::jsonb) ELSE '[]'::jsonb END,
    c.date_hours, c.booking_questions, c.seats_per_slot, c.redirect_url,
    nullif(btrim(c.host_name), ''), CASE WHEN btrim(c.host_photo_url) ~* '^https://' THEN btrim(c.host_photo_url) END,
    CASE WHEN c.seats_per_slot = 1 THEN c.duration_options END,
    -- "Look busy": the share of open times the booking page hides (display only; group calendars never hide seats).
    CASE WHEN c.seats_per_slot = 1 THEN c.look_busy_percent ELSE 0 END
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
