-- Community growth Track A (docs/COMMUNITY.md "Channel points", "Custom point actions", "New points rules",
-- "Attendance", "Hybrid levels", "Effort-only privacy mode"): pays out what 1490–1492 set up.
--
-- • The four new rules: intro_post (a member's very first post in the portal, once), module_completed and course_completed
--   (the last lesson of a module or course ticked; un-ticking takes it back), replay_watched (opening an event's replay
--   through the portal, once per event).
-- • Channel points: a post in a channel with an enabled rule earns that rule's points instead of the 'post' points.
-- • Custom point actions: the team gives one to a member (app.award_custom_action, as themselves).
-- • Attendance: a Join click on a meeting-link event, while it runs, counts as attending; the team's hand-marked rows
--   ('manual') too. Both earn event_attended once, like the live room.
-- • The portal's points panel shows the member's level with gated levels reached, and the effort-only notice.
--
-- Additive: new functions and triggers; app.points_on_post, app.points_on_lesson, app.student_event_join and
-- app.student_engagement are replaced with the same signatures and grants. With no channel rules, no custom actions
-- and no gated levels, existing members' points and levels don't change; the new rules start paying from now on.

-- ── Awarding a fixed amount ─────────────────────────────────────────────────────────────────────────────────────
-- app.points_award with the points and cap given (channel rules and custom actions aren't in the portal's rules).
-- Once per source (type, id, key) and rule; the cap counts the rule's points on the account's day. Internal.
CREATE FUNCTION app.points_award_fixed(p_portal uuid, p_contact uuid, p_rule text, p_points int, p_daily_cap int,
  p_source_type text, p_source_id uuid, p_source_key text, p_at timestamptz DEFAULT now(), p_note text DEFAULT NULL, p_by uuid DEFAULT NULL)
RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE p record; v_day date; v_net int; v_today int; v_pts int := p_points;
BEGIN
  IF p_portal IS NULL OR p_contact IS NULL OR coalesce(p_points, 0) <= 0 THEN RETURN 0; END IF;
  SELECT po.id, po.sub_account_id, s.agency_id INTO p FROM public.portals po JOIN public.sub_accounts s ON s.id = po.sub_account_id WHERE po.id = p_portal;
  IF NOT FOUND THEN RETURN 0; END IF;
  IF EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = p_contact AND c.team_user_id IS NOT NULL AND c.source IS NOT DISTINCT FROM 'team') THEN RETURN 0; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('points:' || p_portal::text || ':' || p_contact::text, 0));
  SELECT coalesce(sum(l.points), 0) INTO v_net FROM public.community_points_ledger l
  WHERE l.source_type = p_source_type AND l.source_id IS NOT DISTINCT FROM p_source_id AND l.source_key IS NOT DISTINCT FROM p_source_key
    AND l.portal_id = p_portal AND l.contact_id = p_contact AND l.rule_key = p_rule;
  IF v_net > 0 THEN RETURN 0; END IF;
  v_day := app.account_day(p.sub_account_id, p_at);
  IF p_daily_cap IS NOT NULL THEN
    SELECT coalesce(sum(l.points), 0) INTO v_today FROM public.community_points_ledger l
    WHERE l.portal_id = p_portal AND l.contact_id = p_contact AND l.rule_key = p_rule AND l.day = v_day;
    v_pts := least(v_pts, p_daily_cap - v_today);
  END IF;
  IF v_pts <= 0 THEN RETURN 0; END IF;
  INSERT INTO public.community_points_ledger (agency_id, sub_account_id, portal_id, contact_id, rule_key, points, source_type, source_id, source_key, day, note, created_by)
  VALUES (p.agency_id, p.sub_account_id, p_portal, p_contact, p_rule, v_pts, p_source_type, p_source_id, p_source_key, v_day, left(p_note, 200), p_by);
  RETURN v_pts;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.points_award_fixed(uuid, uuid, text, int, int, text, uuid, text, timestamptz, text, uuid) FROM public, anon, authenticated;
--> statement-breakpoint

-- ── Posts: channel points and the introduction ──────────────────────────────────────────────────────────────────
-- 1451's, now: a channel with an enabled points rule pays its own points (rule 'channel:<channel id>', its daily cap)
-- instead of 'post'; a member's first post in the portal also earns intro_post, once. Deleting a post takes back what
-- it earned (the introduction stays).
CREATE OR REPLACE FUNCTION app.points_on_post() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_portal uuid; r record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.author_contact_id IS NOT NULL THEN
      v_portal := (SELECT cm.portal_id FROM public.communities cm WHERE cm.id = NEW.community_id);
      SELECT cr.points, cr.daily_cap INTO r FROM public.community_channel_points_rules cr
      WHERE cr.channel_id = NEW.channel_id AND cr.portal_id = v_portal AND cr.enabled;
      IF FOUND THEN
        PERFORM app.points_award_fixed(v_portal, NEW.author_contact_id, 'channel:' || NEW.channel_id::text, r.points, r.daily_cap,
          'post', NEW.id, NULL, NEW.created_at);
      ELSE
        PERFORM app.points_award(v_portal, NEW.author_contact_id, 'post', 'post', NEW.id, NULL);
      END IF;
      -- Their first post in the portal: members who posted before never get it.
      IF NOT EXISTS (SELECT 1 FROM public.community_posts p JOIN public.communities cm ON cm.id = p.community_id
                     WHERE p.author_contact_id = NEW.author_contact_id AND p.id <> NEW.id AND cm.portal_id = v_portal) THEN
        PERFORM app.points_award(v_portal, NEW.author_contact_id, 'intro_post', 'intro', NEW.author_contact_id, NULL, NEW.created_at);
      END IF;
    END IF;
  ELSE
    PERFORM app.points_reverse('post', OLD.id, NULL);
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint

-- ── Lessons: finishing a module or a course ─────────────────────────────────────────────────────────────────────
-- 1451's, now also: the lesson that completes its module pays module_completed, the one that completes the course
-- course_completed (once per enrolment each). Un-ticking a lesson takes back the lesson, module and course points.
CREATE OR REPLACE FUNCTION app.points_on_lesson() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_contact uuid; v_portal uuid; v_course uuid; v_module uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT e.contact_id, co.portal_id, co.id INTO v_contact, v_portal, v_course FROM public.course_enrollments e JOIN public.courses co ON co.id = e.course_id
    WHERE e.id = NEW.enrollment_id AND e.source <> 'team';
    IF NOT FOUND THEN RETURN NULL; END IF;
    PERFORM app.points_award(v_portal, v_contact, 'lesson_completed', 'lesson', NEW.enrollment_id, NEW.lesson_id::text, NEW.completed_at);
    v_module := (SELECT l.module_id FROM public.course_lessons l WHERE l.id = NEW.lesson_id);
    IF v_module IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.course_lessons l WHERE l.module_id = v_module
          AND NOT EXISTS (SELECT 1 FROM public.lesson_progress lp WHERE lp.enrollment_id = NEW.enrollment_id AND lp.lesson_id = l.id)) THEN
      PERFORM app.points_award(v_portal, v_contact, 'module_completed', 'module', NEW.enrollment_id, v_module::text, NEW.completed_at);
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM public.course_lessons l WHERE l.course_id = v_course
          AND NOT EXISTS (SELECT 1 FROM public.lesson_progress lp WHERE lp.enrollment_id = NEW.enrollment_id AND lp.lesson_id = l.id)) THEN
      PERFORM app.points_award(v_portal, v_contact, 'course_completed', 'course', NEW.enrollment_id, v_course::text, NEW.completed_at);
    END IF;
  ELSE
    PERFORM app.points_reverse('lesson', OLD.enrollment_id, OLD.lesson_id::text);
    SELECT l.module_id, l.course_id INTO v_module, v_course FROM public.course_lessons l WHERE l.id = OLD.lesson_id;
    IF FOUND THEN
      PERFORM app.points_reverse('module', OLD.enrollment_id, v_module::text);
      PERFORM app.points_reverse('course', OLD.enrollment_id, v_course::text);
    END IF;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint

-- ── Custom point actions ────────────────────────────────────────────────────────────────────────────────────────
-- The team gives a member one of the portal's enabled custom actions (rule 'custom:<key>', its points and daily cap),
-- as themselves: Community and managing the account or "Moderate the community". Returns the points given (0: capped).
CREATE FUNCTION app.award_custom_action(p_sub_account_id uuid, p_portal uuid, p_contact uuid, p_action_key text, p_note text DEFAULT NULL)
RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE a record; v_pts int;
BEGIN
  IF NOT (app.has_module(p_sub_account_id, 'community')
          AND (app.can_manage_sub_account(p_sub_account_id) OR app.can(p_sub_account_id, 'community.moderate'))) THEN
    RAISE EXCEPTION 'permission denied: community.moderate' USING ERRCODE = '42501';
  END IF;
  SELECT x.points, x.daily_cap, x.enabled INTO a FROM public.community_custom_point_actions x
  WHERE x.sub_account_id = p_sub_account_id AND x.portal_id = p_portal AND x.action_key = p_action_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'custom action not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT a.enabled THEN RAISE EXCEPTION 'custom action is off' USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = p_contact AND c.sub_account_id = p_sub_account_id AND c.team_user_id IS NULL) THEN
    RAISE EXCEPTION 'member not in this account' USING ERRCODE = '23503';
  END IF;
  v_pts := app.points_award_fixed(p_portal, p_contact, 'custom:' || p_action_key, a.points, a.daily_cap, 'custom', gen_random_uuid(), NULL,
    now(), nullif(btrim(coalesce(p_note, '')), ''), (SELECT auth.uid()));
  IF v_pts > 0 THEN PERFORM app.award_auto_badges(p_portal, p_contact); END IF;
  RETURN v_pts;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.award_custom_action(uuid, uuid, uuid, text, text) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.award_custom_action(uuid, uuid, uuid, text, text) TO authenticated;
--> statement-breakpoint

-- ── Attendance: Join clicks ─────────────────────────────────────────────────────────────────────────────────────
-- 0994's, now also: a member's Join click on a meeting-link event from 15 minutes before a date's start until an hour
-- after it ends records them as attending that date ('join_click') and pays event_attended once (as the live room).
CREATE OR REPLACE FUNCTION app.student_event_join(p_sub_account_id uuid, p_contact_id uuid, p_event_id uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_link text; c record; ev record; v_at timestamptz;
BEGIN
  SELECT e.location, e.id, e.agency_id, e.sub_account_id, e.join_type, e.starts_at, e.duration_minutes, e.repeat, e.repeat_until, e.skipped_dates,
    cm.portal_id, s.timezone INTO ev
  FROM public.community_events e
  JOIN public.communities cm ON cm.id = e.community_id AND cm.status = 'published'
  JOIN public.sub_accounts s ON s.id = e.sub_account_id
  WHERE e.id = p_event_id AND e.sub_account_id = p_sub_account_id AND e.location ~ '^https?://'
    AND app.community_is_member(p_sub_account_id, p_contact_id, e.community_id);
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  v_link := ev.location;
  SELECT agency_id INTO c FROM public.contacts WHERE id = p_contact_id AND sub_account_id = p_sub_account_id AND team_user_id IS NULL;
  IF FOUND THEN
    INSERT INTO public.member_profiles AS mp (agency_id, sub_account_id, contact_id, first_live_call_at)
    VALUES (c.agency_id, p_sub_account_id, p_contact_id, now())
    ON CONFLICT (contact_id) DO UPDATE SET first_live_call_at = coalesce(mp.first_live_call_at, now())
    WHERE mp.first_live_call_at IS NULL;
    IF ev.join_type = 'link' THEN
      SELECT o.at INTO v_at
      FROM app.event_occurrences(ev.starts_at, ev.duration_minutes, ev.repeat, ev.repeat_until, ev.skipped_dates, ev.timezone,
        now() - interval '1 hour', now() + interval '15 minutes') AS o(at)
      WHERE now() >= o.at - interval '15 minutes' AND now() < o.at + make_interval(mins => ev.duration_minutes) + interval '1 hour'
      ORDER BY o.at DESC LIMIT 1;
      IF v_at IS NOT NULL THEN
        INSERT INTO public.community_event_attendance (agency_id, sub_account_id, event_id, contact_id, occurs_at, source)
        VALUES (ev.agency_id, ev.sub_account_id, ev.id, p_contact_id, v_at, 'join_click') ON CONFLICT DO NOTHING;
        PERFORM app.points_award(ev.portal_id, p_contact_id, 'event_attended', 'event', ev.id,
          p_contact_id::text || ':attended:' || to_char(v_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI'));
        PERFORM app.award_auto_badges(ev.portal_id, p_contact_id);
      END IF;
    END IF;
  END IF;
  RETURN v_link;
END;
$$;
--> statement-breakpoint

-- ── Attendance: marked by the team ──────────────────────────────────────────────────────────────────────────────
-- A hand-marked row ('manual', 1492's policies) is for a date the event really had, already started, and a member of
-- its group (not the team's own profiles).
CREATE FUNCTION app.attendance_manual_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_community uuid;
BEGIN
  SELECT e.community_id INTO v_community FROM public.community_events e WHERE e.id = NEW.event_id AND e.sub_account_id = NEW.sub_account_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'event not in this account' USING ERRCODE = '23503'; END IF;
  IF app.event_start(NEW.event_id, NEW.occurs_at) IS DISTINCT FROM NEW.occurs_at THEN
    RAISE EXCEPTION 'not a date of this event' USING ERRCODE = '22023';
  END IF;
  IF NEW.occurs_at > now() THEN RAISE EXCEPTION 'this date has not started yet' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = NEW.contact_id AND c.team_user_id IS NOT NULL)
     OR NOT app.community_is_member(NEW.sub_account_id, NEW.contact_id, v_community) THEN
    RAISE EXCEPTION 'not a member of this event''s group' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
-- A hand-marked row pays event_attended once (as the live room and Join clicks); removing it takes the points back.
CREATE FUNCTION app.attendance_manual_points() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_portal uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_portal := (SELECT cm.portal_id FROM public.community_events e JOIN public.communities cm ON cm.id = e.community_id WHERE e.id = NEW.event_id);
    PERFORM app.points_award(v_portal, NEW.contact_id, 'event_attended', 'event', NEW.event_id,
      NEW.contact_id::text || ':attended:' || to_char(NEW.occurs_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI'));
    PERFORM app.award_auto_badges(v_portal, NEW.contact_id);
  ELSE
    PERFORM app.points_reverse('event', OLD.event_id,
      OLD.contact_id::text || ':attended:' || to_char(OLD.occurs_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI'));
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.attendance_manual_check(), app.attendance_manual_points() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER attendance_manual_check BEFORE INSERT OR UPDATE ON public.community_event_attendance FOR EACH ROW
  WHEN (NEW.source = 'manual') EXECUTE FUNCTION app.attendance_manual_check();
--> statement-breakpoint
CREATE TRIGGER attendance_manual_points AFTER INSERT ON public.community_event_attendance FOR EACH ROW
  WHEN (NEW.source = 'manual') EXECUTE FUNCTION app.attendance_manual_points();
--> statement-breakpoint
CREATE TRIGGER attendance_manual_unpoints AFTER DELETE ON public.community_event_attendance FOR EACH ROW
  WHEN (OLD.source = 'manual') EXECUTE FUNCTION app.attendance_manual_points();
--> statement-breakpoint

-- ── Replays ─────────────────────────────────────────────────────────────────────────────────────────────────────
-- A member opens a past event's replay through the portal: the watch is recorded and replay_watched paid once per
-- event. Returns the replay link, or null when the event isn't the member's to see or has no replay.
CREATE FUNCTION app.student_replay_open(p_sub_account_id uuid, p_contact_id uuid, p_event_id uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE ev record;
BEGIN
  SELECT e.id, e.agency_id, e.sub_account_id, e.replay_url, cm.portal_id INTO ev
  FROM public.community_events e JOIN public.communities cm ON cm.id = e.community_id AND cm.status = 'published'
  WHERE e.id = p_event_id AND e.sub_account_id = p_sub_account_id AND e.replay_url ~ '^https?://' AND e.starts_at <= now()
    AND app.community_is_member(p_sub_account_id, p_contact_id, e.community_id);
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = p_contact_id AND c.sub_account_id = p_sub_account_id AND c.team_user_id IS NULL) THEN
    INSERT INTO public.community_event_replay_watches AS w (agency_id, sub_account_id, event_id, contact_id)
    VALUES (ev.agency_id, ev.sub_account_id, ev.id, p_contact_id)
    ON CONFLICT (event_id, contact_id) DO UPDATE SET last_watched_at = now();
    IF app.points_award(ev.portal_id, p_contact_id, 'replay_watched', 'replay', ev.id, p_contact_id::text) > 0 THEN
      PERFORM app.award_auto_badges(ev.portal_id, p_contact_id);
    END IF;
  END IF;
  RETURN ev.replay_url;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_replay_open(uuid, uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_replay_open(uuid, uuid, uuid) TO app_service;
--> statement-breakpoint

-- ── The member's points panel ───────────────────────────────────────────────────────────────────────────────────
-- 1464's, now: the level counts gated levels the member reached (app.member_level), the next level is the next one
-- points alone reach, and the portal's effort-only mode and notice are included.
CREATE OR REPLACE FUNCTION app.student_engagement(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_portal uuid := app.portal_or_first(p_sub_account_id);
  v_today date := app.account_day(p_sub_account_id, now());
  v_total int; v_level int; v_seen int; st record;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN NULL; END IF;
  v_total := coalesce((SELECT t.points FROM public.community_points_totals t WHERE t.portal_id = v_portal AND t.contact_id = p_contact_id), 0);
  v_level := app.member_level(v_portal, p_contact_id);
  v_seen := coalesce((SELECT b.last_level_seen FROM public.community_leaderboard_prefs b WHERE b.portal_id = v_portal AND b.contact_id = p_contact_id), 1);
  SELECT coalesce(s.checkins_enabled, true) AS checkins, coalesce(s.effort_only_mode, false) AS effort_only, s.effort_only_notice AS notice INTO st
  FROM (SELECT 1) one LEFT JOIN public.community_engagement_settings s ON s.portal_id = v_portal;
  RETURN jsonb_build_object(
    'portal_id', v_portal, 'today', v_today,
    'timezone', coalesce((SELECT nullif(s.timezone, '') FROM public.sub_accounts s WHERE s.id = p_sub_account_id), 'Asia/Kolkata'),
    'points', v_total, 'level', v_level,
    'earns', NOT EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = p_contact_id AND c.team_user_id IS NOT NULL AND c.source IS NOT DISTINCT FROM 'team'),
    'level_name', (SELECT l.name FROM app.portal_levels(v_portal) l WHERE l.level = v_level),
    'level_icon', (SELECT l.icon FROM app.portal_levels(v_portal) l WHERE l.level = v_level),
    'level_from', (SELECT l.min_points FROM app.portal_levels(v_portal) l WHERE l.level = v_level),
    'next_level', (SELECT jsonb_build_object('level', l.level, 'name', l.name, 'at', l.min_points) FROM app.portal_levels(v_portal) l
                   WHERE l.level > v_level AND l.min_points > v_total
                     AND NOT EXISTS (SELECT 1 FROM public.community_levels cl WHERE cl.portal_id = v_portal AND cl.level = l.level
                                     AND (cl.unlock_mode <> 'points' OR cl.required_tier_id IS NOT NULL))
                   ORDER BY l.level LIMIT 1),
    'this_week', coalesce((SELECT sum(d.points) FROM public.community_points_daily d WHERE d.portal_id = v_portal AND d.contact_id = p_contact_id
                           AND d.day >= app.board_since(p_sub_account_id, 'week')), 0),
    'rules', coalesce((SELECT jsonb_agg(jsonb_build_object('key', r.rule_key, 'label', r.label, 'points', r.points, 'daily_cap', r.daily_cap) ORDER BY r.sort)
      FROM app.portal_points_rules(v_portal) r WHERE r.enabled AND r.points > 0
        AND (r.rule_key <> 'daily_check_in' OR st.checkins)), '[]'::jsonb),
    'streaks', coalesce((SELECT jsonb_object_agg(s.kind, jsonb_build_object(
        'current', CASE WHEN s.last_day >= v_today - 1 THEN s.current ELSE 0 END, 'longest', s.longest, 'last_day', s.last_day))
      FROM public.community_member_streaks s WHERE s.portal_id = v_portal AND s.contact_id = p_contact_id), '{}'::jsonb),
    'checkins_enabled', st.checkins,
    'checked_in_today', EXISTS (SELECT 1 FROM public.community_checkins c WHERE c.portal_id = v_portal AND c.contact_id = p_contact_id AND c.day = v_today),
    'effort_only', st.effort_only,
    'effort_only_notice', CASE WHEN st.effort_only THEN st.notice END,
    'badges', coalesce((SELECT jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'description', b.description, 'icon', b.icon,
        'color', b.color, 'image_url', b.image_url, 'awarded_at', mb.created_at) ORDER BY mb.created_at DESC)
      FROM public.community_member_badges mb JOIN public.community_badges b ON b.id = mb.badge_id
      WHERE mb.portal_id = v_portal AND mb.contact_id = p_contact_id), '[]'::jsonb),
    'team', (SELECT jsonb_build_object('id', t.id, 'name', t.name, 'color', t.color, 'icon', t.icon) FROM public.community_team_members tm
             JOIN public.community_teams t ON t.id = tm.team_id WHERE tm.portal_id = v_portal AND tm.contact_id = p_contact_id),
    'hide_name', coalesce((SELECT b.hide_name FROM public.community_leaderboard_prefs b WHERE b.portal_id = v_portal AND b.contact_id = p_contact_id), false),
    'celebrate', jsonb_build_object(
      'level', CASE WHEN v_level > v_seen THEN jsonb_build_object('level', v_level,
          'name', (SELECT l.name FROM app.portal_levels(v_portal) l WHERE l.level = v_level),
          'icon', (SELECT l.icon FROM app.portal_levels(v_portal) l WHERE l.level = v_level)) END,
      'badges', coalesce((SELECT jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'description', b.description, 'icon', b.icon, 'color', b.color,
          'image_url', b.image_url) ORDER BY mb.created_at)
        FROM public.community_member_badges mb JOIN public.community_badges b ON b.id = mb.badge_id
        WHERE mb.portal_id = v_portal AND mb.contact_id = p_contact_id AND mb.seen_at IS NULL), '[]'::jsonb)));
END; $$;
