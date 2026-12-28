-- Speed for big accounts (about 17,000 contacts, 91,000 course enrollments and 91,000 community memberships). No access
-- changes: who can read or change what stays exactly as it was.
-- 1. app.module_accounts: row-level security worked out its answer again for every row. Policies now ask once per query for
--    the accounts that are open to the person, and only rows of other accounts go through the old check.
-- 2. courses, course_modules, course_lessons and communities: the FOR ALL write policies ran on reads too. They are now
--    insert, update and delete policies, and what they allowed on reads is kept in the select policy.
-- 3. app.community_audience read the whole portal again for every contact, and app.community_event_reminders_due did that
--    every minute, for every event. Both now work on sets, and an event everyone was reminded of is left alone for a while.
CREATE TABLE "community_event_reminder_checks" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"occurs_at" timestamp with time zone NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_event_reminder_checks_event_id_kind_pk" PRIMARY KEY("event_id","kind"),
	CONSTRAINT "community_event_reminder_checks_kind_check" CHECK ("community_event_reminder_checks"."kind" in ('1d', '1h'))
);
--> statement-breakpoint
ALTER TABLE "community_event_reminder_checks" ADD CONSTRAINT "community_event_reminder_checks_event_id_community_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."community_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_event_reminder_checks" ADD CONSTRAINT "community_event_reminder_checks_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "community_event_reminder_checks_sub_account_idx" ON "community_event_reminder_checks" USING btree ("sub_account_id");
--> statement-breakpoint
ALTER TABLE public.community_event_reminder_checks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.community_event_reminder_checks FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT ON public.community_event_reminder_checks TO authenticated;
--> statement-breakpoint
CREATE POLICY community_event_reminder_checks_select ON public.community_event_reminder_checks FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
-- An event that moved, or whose reminders were cleared, reminds again straight away.
CREATE FUNCTION app.community_event_reminders_cleared() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM public.community_event_reminder_checks k USING (SELECT DISTINCT o.event_id FROM gone o) g WHERE k.event_id = g.event_id;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_event_reminders_cleared() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER reminders_cleared AFTER DELETE ON public.community_event_reminders
  REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION app.community_event_reminders_cleared();
--> statement-breakpoint
-- The accounts where a module is open to the signed-in person, of those a query is likely about: the account whose page
-- they're on (app.page_account, set by the server with the claims) and up to 3 they belong to directly. With
-- p_all_records, only those where they see every record (data scope "all", or platform access through a support grant).
--
-- Policies read it as (SELECT app.module_accounts(...)): it names no column, so Postgres works it out once per query.
-- (SELECT app.data_scope(sub_account_id)) would run again for every row, because it depends on the row.
--
-- It is only a shortcut: each account passes the same helpers as before, so app.page_account can't open anything, and a row
-- of an account that isn't in the list goes through the policy's old check.
CREATE FUNCTION app.module_accounts(p_module text, p_all_records boolean DEFAULT false) RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_hint text := current_setting('app.page_account', true);
  v_page uuid;
BEGIN
  -- Apart from the query below: there, Postgres may cast the empty value before it looks at the condition.
  IF v_hint ~ '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$' THEN v_page := v_hint::uuid; END IF;
  RETURN coalesce((
    SELECT array_agg(a.id) FROM (
      (SELECT m.sub_account_id AS id FROM public.memberships m
       WHERE m.user_id = auth.uid() AND m.status = 'active' AND m.sub_account_id IS NOT NULL LIMIT 3)
      UNION
      SELECT v_page WHERE v_page IS NOT NULL) a
    WHERE app.has_module(a.id, p_module)
      AND CASE WHEN p_all_records THEN app.data_scope(a.id) = 'all' OR app.platform_sub_access(a.id) ELSE true END), '{}');
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.module_accounts(text, boolean) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.module_accounts(text, boolean) TO authenticated;
--> statement-breakpoint
-- Records with a data scope: the old check is only skipped where the person sees every record. CASE, not OR: Postgres may run
-- both sides of an OR.
ALTER POLICY contacts_all ON public.contacts USING (
  CASE WHEN sub_account_id = ANY ((SELECT app.module_accounts('contacts', true))::uuid[]) THEN true
    ELSE app.has_module(sub_account_id, 'contacts') AND app.contact_in_scope(sub_account_id, id) END);
--> statement-breakpoint
ALTER POLICY conversations_rw ON public.conversations USING (
  CASE WHEN sub_account_id = ANY ((SELECT app.module_accounts('conversations', true))::uuid[]) THEN true
    ELSE app.has_module(sub_account_id, 'conversations') AND app.record_in_scope(sub_account_id, assigned_user_id, contact_id) END);
--> statement-breakpoint
ALTER POLICY opportunities_all ON public.opportunities USING (
  CASE WHEN sub_account_id = ANY ((SELECT app.module_accounts('opportunities', true))::uuid[]) THEN true
    ELSE app.has_module(sub_account_id, 'opportunities') AND app.record_in_scope(sub_account_id, owner_user_id, contact_id) END);
--> statement-breakpoint
ALTER POLICY appointments_all ON public.appointments USING (
  CASE WHEN sub_account_id = ANY ((SELECT app.module_accounts('calendars', true))::uuid[]) THEN true
    ELSE app.has_module(sub_account_id, 'calendars') AND app.record_in_scope(sub_account_id, assigned_user_id, contact_id) END);
--> statement-breakpoint
ALTER POLICY messages_select ON public.messages USING (
  CASE WHEN sub_account_id = ANY ((SELECT app.module_accounts('conversations', true))::uuid[]) THEN true
    ELSE app.has_module(sub_account_id, 'conversations') AND app.conversation_in_scope(conversation_id) END);
--> statement-breakpoint
-- Reads no longer run the write check, except where the module is off for a manager (it let them read before, so it still does).
DROP POLICY courses_write ON public.courses;
--> statement-breakpoint
ALTER POLICY courses_select ON public.courses USING (
  CASE WHEN sub_account_id = ANY ((SELECT app.module_accounts('courses'))::uuid[]) THEN true
    WHEN app.has_module(sub_account_id, 'courses') THEN true
    ELSE app.can_manage_sub_account(sub_account_id) END);
--> statement-breakpoint
CREATE POLICY courses_insert ON public.courses FOR INSERT TO authenticated WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY courses_update ON public.courses FOR UPDATE TO authenticated
  USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY courses_delete ON public.courses FOR DELETE TO authenticated USING (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
DROP POLICY course_modules_write ON public.course_modules;
--> statement-breakpoint
ALTER POLICY course_modules_select ON public.course_modules USING (
  CASE WHEN sub_account_id = ANY ((SELECT app.module_accounts('courses'))::uuid[]) THEN true
    WHEN app.has_module(sub_account_id, 'courses') THEN true
    ELSE app.can_manage_sub_account(sub_account_id) END);
--> statement-breakpoint
CREATE POLICY course_modules_insert ON public.course_modules FOR INSERT TO authenticated WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY course_modules_update ON public.course_modules FOR UPDATE TO authenticated
  USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY course_modules_delete ON public.course_modules FOR DELETE TO authenticated USING (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
DROP POLICY course_lessons_write ON public.course_lessons;
--> statement-breakpoint
ALTER POLICY course_lessons_select ON public.course_lessons USING (
  CASE WHEN sub_account_id = ANY ((SELECT app.module_accounts('courses'))::uuid[]) THEN true
    WHEN app.has_module(sub_account_id, 'courses') THEN true
    ELSE app.can_manage_sub_account(sub_account_id) END);
--> statement-breakpoint
CREATE POLICY course_lessons_insert ON public.course_lessons FOR INSERT TO authenticated WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY course_lessons_update ON public.course_lessons FOR UPDATE TO authenticated
  USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY course_lessons_delete ON public.course_lessons FOR DELETE TO authenticated USING (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
DROP POLICY communities_write ON public.communities;
--> statement-breakpoint
ALTER POLICY communities_select ON public.communities USING (
  CASE WHEN sub_account_id = ANY ((SELECT app.module_accounts('community'))::uuid[]) THEN true
    WHEN app.has_module(sub_account_id, 'community') THEN true
    ELSE app.can_manage_sub_account(sub_account_id) END);
--> statement-breakpoint
CREATE POLICY communities_insert ON public.communities FOR INSERT TO authenticated WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY communities_update ON public.communities FOR UPDATE TO authenticated
  USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY communities_delete ON public.communities FOR DELETE TO authenticated USING (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
-- Tables whose rule is only "the module is open".
ALTER POLICY course_enrollments_select ON public.course_enrollments USING (
  CASE WHEN sub_account_id = ANY ((SELECT app.module_accounts('courses'))::uuid[]) THEN true ELSE app.has_module(sub_account_id, 'courses') END);
--> statement-breakpoint
ALTER POLICY course_enrollments_write ON public.course_enrollments USING (
  CASE WHEN sub_account_id = ANY ((SELECT app.module_accounts('courses'))::uuid[]) THEN true ELSE app.has_module(sub_account_id, 'courses') END);
--> statement-breakpoint
ALTER POLICY lesson_progress_select ON public.lesson_progress USING (
  CASE WHEN sub_account_id = ANY ((SELECT app.module_accounts('courses'))::uuid[]) THEN true ELSE app.has_module(sub_account_id, 'courses') END);
--> statement-breakpoint
ALTER POLICY lesson_watch_stats_select ON public.lesson_watch_stats USING (
  CASE WHEN sub_account_id = ANY ((SELECT app.module_accounts('courses'))::uuid[]) THEN true ELSE app.has_module(sub_account_id, 'courses') END);
--> statement-breakpoint
ALTER POLICY community_members_all ON public.community_members USING (
  CASE WHEN sub_account_id = ANY ((SELECT app.module_accounts('community'))::uuid[]) THEN true ELSE app.has_module(sub_account_id, 'community') END);
--> statement-breakpoint
ALTER POLICY community_posts_select ON public.community_posts USING (
  CASE WHEN sub_account_id = ANY ((SELECT app.module_accounts('community'))::uuid[]) THEN true ELSE app.has_module(sub_account_id, 'community') END);
--> statement-breakpoint
ALTER POLICY community_comments_select ON public.community_comments USING (
  CASE WHEN sub_account_id = ANY ((SELECT app.module_accounts('community'))::uuid[]) THEN true ELSE app.has_module(sub_account_id, 'community') END);
--> statement-breakpoint
ALTER POLICY community_reactions_select ON public.community_reactions USING (
  CASE WHEN sub_account_id = ANY ((SELECT app.module_accounts('community'))::uuid[]) THEN true ELSE app.has_module(sub_account_id, 'community') END);
--> statement-breakpoint
ALTER POLICY community_points_totals_select ON public.community_points_totals USING (
  CASE WHEN sub_account_id = ANY ((SELECT app.module_accounts('community'))::uuid[]) THEN true ELSE app.has_module(sub_account_id, 'community') END);
--> statement-breakpoint
ALTER POLICY orders_select ON public.orders USING (
  CASE WHEN sub_account_id = ANY ((SELECT app.module_accounts('payments'))::uuid[]) THEN true ELSE app.has_module(sub_account_id, 'payments') END);
--> statement-breakpoint
ALTER POLICY portal_visits_select ON public.portal_visits USING (
  CASE WHEN sub_account_id = ANY ((SELECT app.module_accounts('courses'))::uuid[]) THEN true
    WHEN sub_account_id = ANY ((SELECT app.module_accounts('community'))::uuid[]) THEN true
    ELSE app.has_module(sub_account_id, 'courses') OR app.has_module(sub_account_id, 'community') END);
--> statement-breakpoint
-- Same people as before (1418). It asked "is this contact one of the portal's members" by reading all the portal's members again for
-- every contact; now the members are read once, and a group reads only its own.
CREATE OR REPLACE FUNCTION app.community_audience(p_community_id uuid) RETURNS TABLE (contact_id uuid, email text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  cm public.communities;
BEGIN
  SELECT x.* INTO cm FROM public.communities x WHERE x.id = p_community_id AND x.status = 'published';
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF cm.kind = 'general' THEN
    RETURN QUERY
    SELECT c.id, lower(c.email) FROM app.portal_members_of(cm.sub_account_id, cm.portal_id) pm
    JOIN public.contacts c ON c.id = pm.contact_id AND c.sub_account_id = cm.sub_account_id
    WHERE c.email IS NOT NULL AND c.unsubscribed_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.member_profiles mp WHERE mp.contact_id = c.id AND NOT mp.notify_announcements)
      AND CASE WHEN c.team_user_id IS NULL THEN true ELSE app.portal_member_access(cm.sub_account_id, c.id, cm.portal_id) END;
  ELSE
    RETURN QUERY
    SELECT c.id, lower(c.email) FROM (
      -- own: not only through the team's access.
      SELECT u.contact_id, bool_or(u.own) AS own FROM (
        SELECT m.contact_id, m.source <> 'team' AS own FROM public.community_members m WHERE m.community_id = cm.id AND m.status = 'active'
        UNION ALL
        SELECT e.contact_id, true FROM public.course_enrollments e JOIN public.courses co ON co.id = e.course_id
        WHERE e.course_id = cm.course_id AND e.status = 'active' AND e.source <> 'team' AND co.status = 'published') u
      GROUP BY u.contact_id) pm
    JOIN public.contacts c ON c.id = pm.contact_id AND c.sub_account_id = cm.sub_account_id
    WHERE c.email IS NOT NULL AND c.unsubscribed_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.member_profiles mp WHERE mp.contact_id = c.id AND NOT mp.notify_announcements)
      AND CASE WHEN c.team_user_id IS NULL THEN true ELSE pm.own AND app.portal_member_access(cm.sub_account_id, c.id, cm.portal_id) END;
  END IF;
END; $$;
--> statement-breakpoint
-- Same reminders as before (1452), in the same order. First the events with a reminder due now (nothing else is read when
-- there are none), then each one's audience, once, until p_limit people are found. An event with nobody left to remind is noted in
-- community_event_reminder_checks and looked at again after 10 minutes, for people who joined meanwhile. Only one call works
-- at a time: another one (a slow tick still going) gets nothing instead of waiting.
CREATE OR REPLACE FUNCTION app.community_event_reminders_due(p_limit int)
RETURNS TABLE (event_id uuid, sub_account_id uuid, contact_id uuid, email text, first_name text, kind text, title text,
  starts_at timestamptz, duration_minutes int, location text, origin text, community_name text, business_name text, timezone text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_left int := greatest(1, least(p_limit, 500));
  v_found int;
  d record;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('app.community_event_reminders_due', 0)) THEN
    RETURN;
  END IF;
  FOR d IN
    SELECT ev.*, o.at, k.kind, cm.name AS community_name, s.name AS business_name, coalesce(nullif(s.timezone, ''), 'Asia/Kolkata') AS tz
    FROM public.community_events ev
    JOIN public.communities cm ON cm.id = ev.community_id AND cm.status = 'published'
    JOIN public.sub_accounts s ON s.id = ev.sub_account_id
    -- The next start within a day (a daily event has at most one more than now).
    CROSS JOIN LATERAL (SELECT min(x.at) AS at FROM app.event_occurrences(ev.starts_at, ev.duration_minutes, ev.repeat,
        ev.repeat_until, ev.skipped_dates, s.timezone, now(), now() + interval '24 hours') AS x(at) WHERE x.at > now()) o
    CROSS JOIN LATERAL unnest(ev.reminders) AS k(kind)
    WHERE ev.reminders <> '{}' AND ev.starts_at <= now() + interval '24 hours'
      AND (ev.repeat IS NOT NULL OR ev.starts_at > now())
      AND o.at IS NOT NULL
      AND CASE k.kind WHEN '1d' THEN o.at > now() + interval '3 hours' ELSE o.at <= now() + interval '1 hour' END
      -- A course's group opens with the course.
      AND (cm.course_id IS NULL OR EXISTS (SELECT 1 FROM public.courses gc WHERE gc.id = cm.course_id AND gc.status = 'published'))
      AND NOT EXISTS (SELECT 1 FROM public.community_event_reminder_checks q WHERE q.event_id = ev.id AND q.kind = k.kind
        AND q.occurs_at = o.at AND q.checked_at > now() - interval '10 minutes')
      AND app.feature_state(ev.sub_account_id, 'community') = 'enabled'
    ORDER BY o.at, ev.id
  LOOP
    RETURN QUERY
    SELECT d.id, d.sub_account_id, a.contact_id, a.email, c.first_name, d.kind, d.title, d.at, d.duration_minutes,
      d.location, d.origin, d.community_name, d.business_name, d.tz
    FROM app.community_audience(d.community_id) a
    JOIN public.contacts c ON c.id = a.contact_id
    -- RSVPs on: only the members who RSVP'd to this start.
    WHERE (NOT d.rsvp_enabled OR EXISTS (SELECT 1 FROM public.community_event_rsvps r WHERE r.event_id = d.id AND r.contact_id = a.contact_id AND r.occurs_at = d.at))
      AND NOT EXISTS (SELECT 1 FROM public.community_event_reminders r WHERE r.event_id = d.id AND r.contact_id = a.contact_id
        AND r.kind = d.kind AND coalesce(r.occurs_at, d.starts_at) >= d.at)
    ORDER BY a.contact_id
    LIMIT v_left;
    GET DIAGNOSTICS v_found = ROW_COUNT;
    IF v_found = 0 THEN
      INSERT INTO public.community_event_reminder_checks AS q (agency_id, sub_account_id, event_id, kind, occurs_at)
      VALUES (d.agency_id, d.sub_account_id, d.id, d.kind, d.at)
      ON CONFLICT ON CONSTRAINT community_event_reminder_checks_event_id_kind_pk DO UPDATE SET occurs_at = EXCLUDED.occurs_at, checked_at = now();
    END IF;
    v_left := v_left - v_found;
    EXIT WHEN v_left <= 0;
  END LOOP;
END; $$;
--> statement-breakpoint
-- Same counts as before: who was active this week is worked out once, as a set, instead of five lookups per person.
CREATE OR REPLACE FUNCTION app.team_portal_counts(p_sub_account_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_since timestamptz := now() - interval '7 days';
  v jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT (app.can(p_sub_account_id, 'courses.view') OR app.can(p_sub_account_id, 'community.view')) THEN
    RETURN NULL;
  END IF;
  WITH active AS (
    SELECT mp.contact_id FROM public.member_profiles mp WHERE mp.sub_account_id = p_sub_account_id AND mp.last_active_at > v_since
    UNION SELECT pv.contact_id FROM public.portal_visits pv WHERE pv.sub_account_id = p_sub_account_id AND pv.last_at > v_since
    UNION SELECT e.contact_id FROM public.course_enrollments e WHERE e.sub_account_id = p_sub_account_id AND e.last_seen_at > v_since
    UNION SELECT p.author_contact_id FROM public.community_posts p WHERE p.sub_account_id = p_sub_account_id AND p.author_contact_id IS NOT NULL AND p.created_at > v_since
    UNION SELECT c.author_contact_id FROM public.community_comments c WHERE c.sub_account_id = p_sub_account_id AND c.author_contact_id IS NOT NULL AND c.created_at > v_since)
  SELECT jsonb_build_object('members', count(*), 'team', count(*) FILTER (WHERE pp.team), 'active', count(a.contact_id))
  INTO v FROM app.portal_people(p_sub_account_id) pp LEFT JOIN active a ON a.contact_id = pp.contact_id;
  RETURN v;
END; $$;
--> statement-breakpoint
-- Same people as before (1160): each person's courses and groups are grouped first, so a contact is looked up once.
CREATE OR REPLACE FUNCTION app.portal_people_of(p_sub_account_id uuid, p_portal uuid) RETURNS TABLE (contact_id uuid, team boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT g.contact_id, g.team OR c.team_user_id IS NOT NULL AS team
  FROM (
    SELECT u.contact_id, bool_or(u.team) AS team FROM (
      SELECT e.contact_id, e.source = 'team' AS team FROM public.course_enrollments e JOIN public.courses co ON co.id = e.course_id
      WHERE e.sub_account_id = p_sub_account_id AND e.status = 'active' AND co.status = 'published'
        AND (p_portal IS NULL OR co.portal_id = p_portal)
      UNION ALL
      SELECT m.contact_id, m.source = 'team' FROM public.community_members m JOIN public.communities x ON x.id = m.community_id
      WHERE m.sub_account_id = p_sub_account_id AND m.status = 'active' AND x.status = 'published'
        AND (p_portal IS NULL OR x.portal_id = p_portal)
        AND (x.course_id IS NULL OR EXISTS (SELECT 1 FROM public.courses gc WHERE gc.id = x.course_id AND gc.status = 'published'))
    ) u GROUP BY u.contact_id
  ) g JOIN public.contacts c ON c.id = g.contact_id;
$$;
