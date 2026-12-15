ALTER TABLE "community_event_reminders" ADD COLUMN "occurs_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "community_events" ADD COLUMN "repeat" text;--> statement-breakpoint
ALTER TABLE "community_events" ADD COLUMN "repeat_until" date;--> statement-breakpoint
ALTER TABLE "community_events" ADD COLUMN "skipped_dates" date[] DEFAULT '{}'::date[] NOT NULL;--> statement-breakpoint
ALTER TABLE "community_events" ADD CONSTRAINT "community_events_repeat_check" CHECK ("community_events"."repeat" is null or "community_events"."repeat" in ('daily', 'weekdays', 'weekly', 'biweekly', 'monthly'));--> statement-breakpoint
ALTER TABLE "community_events" ADD CONSTRAINT "community_events_repeat_until_check" CHECK ("community_events"."repeat_until" is null or "community_events"."repeat" is not null);--> statement-breakpoint
ALTER TABLE "community_events" ADD CONSTRAINT "community_events_skipped_check" CHECK (cardinality("community_events"."skipped_dates") <= 100);--> statement-breakpoint

-- Repeating community events (docs/COMMUNITY.md "Repeating events"): an event can repeat every day, every weekday
-- (Monday to Friday), every week, every 2 weeks or every month (the same date), on the account's clock, until a day or
-- for good, skipping chosen days. Nothing is stored per date: the dates are worked out from the rule.
--
-- Additive: three columns on community_events (with checks), one on community_event_reminders, a new function
-- app.event_occurrences and a 4-argument app.community_event_mark_reminder; app.student_events,
-- app.community_event_reminders_due and app.portal_about are replaced with the same signatures and grants.

-- The starts of an event that are still running at p_from or start before p_to, soonest first. Wall-clock times on
-- the account's clock, so a 7 pm call stays at 7 pm across daylight-saving changes. At most 1,000 a call.
CREATE FUNCTION app.event_occurrences(p_starts_at timestamptz, p_duration_minutes int, p_repeat text, p_until date,
  p_skipped date[], p_tz text, p_from timestamptz, p_to timestamptz)
RETURNS SETOF timestamptz
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH z AS (
    SELECT coalesce(nullif(p_tz, ''), 'Asia/Kolkata') AS tz, make_interval(mins => p_duration_minutes) AS len
  ), b AS (
    SELECT z.tz, z.len, p_starts_at AT TIME ZONE z.tz AS local,
      CASE p_repeat WHEN 'daily' THEN 1 WHEN 'weekdays' THEN 1 WHEN 'weekly' THEN 7 WHEN 'biweekly' THEN 14 END AS step_days,
      (p_from - z.len) AT TIME ZONE z.tz AS from_local, p_to AT TIME ZONE z.tz AS to_local
    FROM z
  ), r AS (
    -- The first and last step to look at: one before the window, one after (wall-clock steps aren't all 24 hours).
    SELECT b.*,
      CASE WHEN p_repeat IS NULL THEN 0
           WHEN p_repeat = 'monthly' THEN greatest(0, ((extract(year FROM b.from_local) - extract(year FROM b.local)) * 12
             + extract(month FROM b.from_local) - extract(month FROM b.local))::int - 1)
           ELSE greatest(0, floor(extract(epoch FROM (b.from_local - b.local)) / (b.step_days * 86400))::int - 1) END AS k0,
      CASE WHEN p_repeat IS NULL THEN 0
           WHEN p_repeat = 'monthly' THEN least(999, greatest(0, ((extract(year FROM b.to_local) - extract(year FROM b.from_local)) * 12
             + extract(month FROM b.to_local) - extract(month FROM b.from_local))::int + 2))
           ELSE least(999, greatest(0, ceil(extract(epoch FROM (b.to_local - b.from_local)) / (b.step_days * 86400))::int + 2)) END AS n
    FROM b
    WHERE p_to > p_from
  ), o AS (
    SELECT r.tz, r.len, CASE WHEN p_repeat = 'monthly' THEN r.local + make_interval(months => k)
                             ELSE r.local + make_interval(days => k * coalesce(r.step_days, 0)) END AS at_local
    FROM r CROSS JOIN LATERAL generate_series(r.k0, r.k0 + r.n) AS k
  )
  SELECT DISTINCT o.at_local AT TIME ZONE o.tz AS at FROM o
  WHERE (p_repeat IS DISTINCT FROM 'weekdays' OR extract(isodow FROM o.at_local) < 6)
    AND (p_until IS NULL OR p_repeat IS NULL OR o.at_local::date <= p_until)
    AND (p_repeat IS NULL OR NOT o.at_local::date = ANY (coalesce(p_skipped, '{}')))
    AND o.at_local >= (SELECT local FROM b)
    AND o.at_local AT TIME ZONE o.tz + o.len > p_from AND o.at_local AT TIME ZONE o.tz < p_to
  ORDER BY 1;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.event_occurrences(timestamptz, int, text, date, date[], text, timestamptz, timestamptz) FROM PUBLIC, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.event_occurrences(timestamptz, int, text, date, date[], text, timestamptz, timestamptz) TO authenticated, app_service;
--> statement-breakpoint

-- The portal's Calendar: every start of the next 90 days (up to 100), a repeating event once per date.
CREATE OR REPLACE FUNCTION app.student_events(p_sub_account_id uuid, p_contact_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT jsonb_build_object('timezone', (SELECT s.timezone FROM public.sub_accounts s WHERE s.id = p_sub_account_id),
    'events', coalesce(jsonb_agg(x.j ORDER BY x.at, x.id), '[]'::jsonb)) FROM (
    SELECT o.at, ev.id, jsonb_build_object('id', ev.id, 'community_id', cm.id, 'community_name', cm.name, 'kind', cm.kind,
      'title', ev.title, 'description', ev.description, 'starts_at', o.at, 'duration_minutes', ev.duration_minutes,
      'location', ev.location, 'repeat', ev.repeat, 'repeat_until', ev.repeat_until, 'skipped_dates', to_jsonb(ev.skipped_dates),
      'series_starts_at', ev.starts_at) AS j
    FROM public.community_events ev
    JOIN public.communities cm ON cm.id = ev.community_id AND cm.status = 'published'
    JOIN public.sub_accounts s ON s.id = ev.sub_account_id
    CROSS JOIN LATERAL app.event_occurrences(ev.starts_at, ev.duration_minutes, ev.repeat, ev.repeat_until, ev.skipped_dates,
      s.timezone, now(), now() + interval '90 days') AS o(at)
    WHERE ev.sub_account_id = p_sub_account_id
      AND ev.starts_at < now() + interval '90 days'
      AND (ev.repeat IS NOT NULL OR ev.starts_at + make_interval(mins => ev.duration_minutes) > now())
      AND app.community_is_member(p_sub_account_id, p_contact_id, cm.id)
    ORDER BY o.at, ev.id LIMIT 100) x;
$function$;
--> statement-breakpoint

-- Reminders: each start of a repeating event is reminded once per member and kind. The row keeps the start it was
-- sent for; a later start is due again.
CREATE OR REPLACE FUNCTION app.community_event_reminders_due(p_limit integer)
 RETURNS TABLE(event_id uuid, sub_account_id uuid, contact_id uuid, email text, first_name text, kind text, title text, starts_at timestamp with time zone, duration_minutes integer, location text, origin text, community_name text, business_name text, timezone text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT ev.id, ev.sub_account_id, a.contact_id, a.email, c.first_name, k.kind, ev.title, o.at, ev.duration_minutes,
    ev.location, ev.origin, cm.name, s.name, coalesce(nullif(s.timezone, ''), 'Asia/Kolkata')
  FROM public.community_events ev
  JOIN public.communities cm ON cm.id = ev.community_id AND cm.status = 'published'
  JOIN public.sub_accounts s ON s.id = ev.sub_account_id
  -- The next start within a day (a daily event has at most one more than now).
  CROSS JOIN LATERAL (SELECT min(x.at) AS at FROM app.event_occurrences(ev.starts_at, ev.duration_minutes, ev.repeat,
      ev.repeat_until, ev.skipped_dates, s.timezone, now(), now() + interval '24 hours') AS x(at) WHERE x.at > now()) o
  CROSS JOIN LATERAL unnest(ev.reminders) AS k(kind)
  CROSS JOIN LATERAL app.community_audience(cm.id) a
  JOIN public.contacts c ON c.id = a.contact_id
  WHERE o.at IS NOT NULL AND ev.starts_at <= now() + interval '24 hours'
    AND CASE k.kind WHEN '1d' THEN o.at > now() + interval '3 hours' ELSE o.at <= now() + interval '1 hour' END
    -- A course's group opens with the course.
    AND (cm.course_id IS NULL OR EXISTS (SELECT 1 FROM public.courses gc WHERE gc.id = cm.course_id AND gc.status = 'published'))
    AND app.feature_state(ev.sub_account_id, 'community') = 'enabled'
    AND NOT EXISTS (SELECT 1 FROM public.community_event_reminders r WHERE r.event_id = ev.id AND r.contact_id = a.contact_id
      AND r.kind = k.kind AND coalesce(r.occurs_at, ev.starts_at) >= o.at)
  ORDER BY o.at, ev.id, a.contact_id
  LIMIT greatest(1, least(p_limit, 500));
$function$;
--> statement-breakpoint

-- Records a reminder for one start; false when it was already sent for that start (or a later one).
CREATE FUNCTION app.community_event_mark_reminder(p_event_id uuid, p_contact_id uuid, p_kind text, p_occurs_at timestamptz)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE n int;
BEGIN
  INSERT INTO public.community_event_reminders AS r (agency_id, sub_account_id, event_id, contact_id, kind, occurs_at)
  SELECT ev.agency_id, ev.sub_account_id, ev.id, p_contact_id, p_kind, p_occurs_at FROM public.community_events ev WHERE ev.id = p_event_id
  ON CONFLICT (event_id, contact_id, kind) DO UPDATE SET occurs_at = EXCLUDED.occurs_at, sent_at = now()
    WHERE r.occurs_at IS NULL OR r.occurs_at < EXCLUDED.occurs_at;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
END; $function$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_event_mark_reminder(uuid, uuid, text, timestamptz) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.community_event_mark_reminder(uuid, uuid, text, timestamptz) TO app_service;
--> statement-breakpoint

-- The About page's upcoming events: a repeating event at its next start.
CREATE OR REPLACE FUNCTION app.portal_about(p_sub_account_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE ps public.portal_settings; g public.communities;
BEGIN
  SELECT * INTO ps FROM public.portal_settings WHERE sub_account_id = p_sub_account_id;
  IF NOT FOUND OR NOT ps.about_page OR NOT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = p_sub_account_id AND s.deleted_at IS NULL) THEN
    RETURN NULL;
  END IF;
  SELECT * INTO g FROM public.communities WHERE sub_account_id = p_sub_account_id AND kind = 'general';
  RETURN jsonb_build_object(
    'text', nullif(btrim(ps.about_text), ''),
    'members', (SELECT count(*) FROM app.portal_members(p_sub_account_id) pm
                JOIN public.contacts c ON c.id = pm.contact_id AND c.team_user_id IS NULL),
    'join_mode', CASE WHEN g.status = 'published' THEN g.join_mode ELSE 'closed' END,
    'questions', CASE WHEN g.status = 'published' AND g.join_mode = 'request' THEN to_jsonb(g.join_questions) ELSE '[]'::jsonb END,
    'courses', coalesce((SELECT jsonb_agg(jsonb_build_object('id', co.id, 'title', co.title, 'description', left(co.description, 300),
        'cover_url', co.cover_image_url, 'lessons', (SELECT count(*) FROM public.course_lessons l WHERE l.course_id = co.id),
        'offers', app.access_offers(p_sub_account_id, co.id, NULL)) ORDER BY co.created_at)
      FROM public.courses co WHERE co.sub_account_id = p_sub_account_id AND co.status = 'published'), '[]'::jsonb),
    'groups', coalesce((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'description', left(x.description, 300),
        'icon_url', x.icon_url, 'cover_url', x.cover_image_url) ORDER BY x.position, x.created_at)
      FROM public.communities x WHERE x.sub_account_id = p_sub_account_id AND x.kind = 'group' AND x.status = 'published'
        AND (x.course_id IS NULL OR EXISTS (SELECT 1 FROM public.courses gc WHERE gc.id = x.course_id AND gc.status = 'published'))), '[]'::jsonb),
    -- The next 5 events, a repeating one once, at its next start.
    'events', coalesce((SELECT jsonb_agg(jsonb_build_object('title', e.title, 'starts_at', e.next_at, 'duration_minutes', e.duration_minutes,
        'repeat', e.repeat) ORDER BY e.next_at)
      FROM (SELECT e.*, n.at AS next_at FROM public.community_events e
            JOIN public.communities x ON x.id = e.community_id AND x.status = 'published'
            JOIN public.sub_accounts s ON s.id = e.sub_account_id
            CROSS JOIN LATERAL (SELECT min(o.at) AS at FROM app.event_occurrences(e.starts_at, e.duration_minutes, e.repeat,
              e.repeat_until, e.skipped_dates, s.timezone, now(), greatest(now(), e.starts_at) + interval '400 days') AS o(at) WHERE o.at > now()) n
            WHERE e.sub_account_id = p_sub_account_id AND n.at IS NOT NULL ORDER BY n.at LIMIT 5) e), '[]'::jsonb));
END;
$function$;
