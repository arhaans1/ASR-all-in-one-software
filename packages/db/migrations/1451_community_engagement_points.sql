-- Community Phase 4 (docs/COMMUNITY.md "Points", "Levels and badges", "Streaks", "Leaderboard"): the points engine.
--
-- Points are a stored ledger (community_points_ledger), one row per award or reversal, per portal. Triggers on posts,
-- comments, likes and finished lessons award the portal's rule (community_points_rules, else the defaults below) and
-- reverse it when the row goes away; the portal's functions award check-ins, RSVPs, live attendance and challenges.
-- An award is idempotent per source (a source's net is never above one award), and a rule's daily cap is the most a
-- member's net for that rule can reach on one day of the account's clock. A reversal counts on the day of what it
-- reverses. A trigger on the ledger keeps points per day and in total, the activity streak, and automatic badges.
--
-- Start fresh: the ledger starts empty in every portal (no backfill). What members had under the old live count is
-- kept in community_points_grandfather, used only so courses unlocked by level stay unlocked (app.member_unlock_level).
--
-- Same signatures, new source: app.community_points (now the ledger, in the portal in view), app.community_level
-- (now the portal's own levels when it has them, else the default nine), app.student_leaderboard ('7d' is now this
-- calendar week from Monday and '30d' this calendar month, on the account's clock; hidden names show as "Anonymous"),
-- app.student_level_unlocks, app.student_unlock_course and app.run_level_reached_triggers.

-- ── Rules ───────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE FUNCTION app.points_rule_defaults() RETURNS TABLE (rule_key text, label text, points int, daily_cap int, enabled boolean, sort int)
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  VALUES ('post', 'Write a post', 2, NULL::int, true, 1), ('comment', 'Write a comment', 1, NULL, true, 2),
    ('like_received', 'Get a like on your post or comment', 1, NULL, true, 3), ('lesson_completed', 'Finish a lesson', 1, NULL, true, 4),
    ('daily_check_in', 'Check in for the day', 1, NULL, true, 5), ('event_rsvp', 'RSVP to an event', 1, NULL, true, 6),
    ('event_attended', 'Join a live event', 5, NULL, true, 7), ('challenge_task_done', 'Finish a challenge task', 2, NULL, true, 8),
    ('challenge_completed', 'Complete a challenge', 10, NULL, true, 9);
$$;
--> statement-breakpoint
-- A portal's rules: its own rows over the defaults.
CREATE FUNCTION app.portal_points_rules(p_portal uuid) RETURNS TABLE (rule_key text, label text, points int, daily_cap int, enabled boolean, sort int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT d.rule_key, coalesce(r.label, d.label), coalesce(r.points, d.points), CASE WHEN r.id IS NULL THEN d.daily_cap ELSE r.daily_cap END,
    coalesce(r.enabled, d.enabled), d.sort
  FROM app.points_rule_defaults() d
  LEFT JOIN public.community_points_rules r ON r.portal_id = p_portal AND r.rule_key = d.rule_key
  ORDER BY d.sort;
$$;
--> statement-breakpoint
-- Today on the account's clock.
CREATE FUNCTION app.account_day(p_sub_account_id uuid, p_at timestamptz) RETURNS date
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT (p_at AT TIME ZONE coalesce((SELECT nullif(s.timezone, '') FROM public.sub_accounts s WHERE s.id = p_sub_account_id), 'Asia/Kolkata'))::date;
$$;
--> statement-breakpoint

-- ── Awarding and reversing ──────────────────────────────────────────────────────────────────────────────────────
-- Awards a rule to a member for one source; returns the points given (0: off, capped, or already given for it).
-- Internal: triggers and the portal's functions.
CREATE FUNCTION app.points_award(p_portal uuid, p_contact uuid, p_rule text, p_source_type text, p_source_id uuid, p_source_key text,
  p_at timestamptz DEFAULT now()) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; p record; v_day date; v_net int; v_today int; v_pts int;
BEGIN
  IF p_portal IS NULL OR p_contact IS NULL THEN RETURN 0; END IF;
  SELECT po.id, po.sub_account_id, s.agency_id INTO p FROM public.portals po JOIN public.sub_accounts s ON s.id = po.sub_account_id WHERE po.id = p_portal;
  IF NOT FOUND THEN RETURN 0; END IF;
  -- Team-only profiles never earn (they never rank).
  IF EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = p_contact AND c.team_user_id IS NOT NULL AND c.source IS NOT DISTINCT FROM 'team') THEN RETURN 0; END IF;
  SELECT * INTO r FROM app.portal_points_rules(p_portal) x WHERE x.rule_key = p_rule;
  IF NOT FOUND OR NOT r.enabled OR r.points <= 0 THEN RETURN 0; END IF;
  -- One member's awards one at a time (caps and idempotency hold under concurrent likes).
  PERFORM pg_advisory_xact_lock(hashtextextended('points:' || p_portal::text || ':' || p_contact::text, 0));
  SELECT coalesce(sum(l.points), 0) INTO v_net FROM public.community_points_ledger l
  WHERE l.source_type = p_source_type AND l.source_id IS NOT DISTINCT FROM p_source_id AND l.source_key IS NOT DISTINCT FROM p_source_key
    AND l.portal_id = p_portal AND l.contact_id = p_contact AND l.rule_key = p_rule;
  IF v_net > 0 THEN RETURN 0; END IF;
  v_day := app.account_day(p.sub_account_id, p_at);
  v_pts := r.points;
  IF r.daily_cap IS NOT NULL THEN
    SELECT coalesce(sum(l.points), 0) INTO v_today FROM public.community_points_ledger l
    WHERE l.portal_id = p_portal AND l.contact_id = p_contact AND l.rule_key = p_rule AND l.day = v_day;
    v_pts := least(v_pts, r.daily_cap - v_today);
  END IF;
  IF v_pts <= 0 THEN RETURN 0; END IF;
  INSERT INTO public.community_points_ledger (agency_id, sub_account_id, portal_id, contact_id, rule_key, points, source_type, source_id, source_key, day)
  VALUES (p.agency_id, p.sub_account_id, p_portal, p_contact, p_rule, v_pts, p_source_type, p_source_id, p_source_key, v_day);
  RETURN v_pts;
END; $$;
--> statement-breakpoint
-- Takes back what a source gave (every member and rule with a positive net for it), on the day it was given.
CREATE FUNCTION app.points_reverse(p_source_type text, p_source_id uuid, p_source_key text) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE g record; v_n int := 0;
BEGIN
  FOR g IN
    SELECT l.agency_id, l.sub_account_id, l.portal_id, l.contact_id, l.rule_key, sum(l.points)::int AS net, max(l.day) FILTER (WHERE l.points > 0) AS day
    FROM public.community_points_ledger l
    WHERE l.source_type = p_source_type AND l.source_id IS NOT DISTINCT FROM p_source_id AND l.source_key IS NOT DISTINCT FROM p_source_key
    GROUP BY 1, 2, 3, 4, 5 HAVING sum(l.points) > 0
  LOOP
    INSERT INTO public.community_points_ledger (agency_id, sub_account_id, portal_id, contact_id, rule_key, points, source_type, source_id, source_key, day)
    SELECT g.agency_id, g.sub_account_id, g.portal_id, g.contact_id, g.rule_key, -g.net, p_source_type, p_source_id, p_source_key, g.day
    -- Nothing to take back from a member, portal or account that is itself being deleted.
    WHERE EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = g.contact_id)
      AND EXISTS (SELECT 1 FROM public.portals po WHERE po.id = g.portal_id)
      AND EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = g.sub_account_id);
    v_n := v_n + g.net;
  END LOOP;
  RETURN v_n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.points_rule_defaults(), app.portal_points_rules(uuid), app.account_day(uuid, timestamptz),
  app.points_award(uuid, uuid, text, text, uuid, text, timestamptz), app.points_reverse(text, uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.points_rule_defaults() TO authenticated, app_service;
--> statement-breakpoint
-- A portal's rules bypass row-level security, so only the server's own steps read them this way (the team reads the table).
GRANT EXECUTE ON FUNCTION app.portal_points_rules(uuid) TO app_service;
--> statement-breakpoint

-- ── Levels ──────────────────────────────────────────────────────────────────────────────────────────────────────
-- The default nine (0150's steps).
CREATE FUNCTION app.default_level(p_points int) RETURNS int
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN p_points >= 33015 THEN 9 WHEN p_points >= 8015 THEN 8 WHEN p_points >= 2015 THEN 7 WHEN p_points >= 515 THEN 6
    WHEN p_points >= 155 THEN 5 WHEN p_points >= 65 THEN 4 WHEN p_points >= 20 THEN 3 WHEN p_points >= 5 THEN 2 ELSE 1 END;
$$;
--> statement-breakpoint
-- A portal's levels: its own rows, else the default nine (names "Level N").
CREATE FUNCTION app.portal_levels(p_portal uuid) RETURNS TABLE (level int, name text, icon text, min_points int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT l.level, l.name, l.icon, l.min_points FROM public.community_levels l WHERE l.portal_id = p_portal
  UNION ALL
  SELECT d.level, 'Level ' || d.level, NULL, d.min_points
  FROM unnest(ARRAY[0, 5, 20, 65, 155, 515, 2015, 8015, 33015]) WITH ORDINALITY AS d(min_points, level)
  WHERE NOT EXISTS (SELECT 1 FROM public.community_levels l WHERE l.portal_id = p_portal)
  ORDER BY 1;
$$;
--> statement-breakpoint
CREATE FUNCTION app.portal_level(p_portal uuid, p_points int) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((SELECT max(l.level) FROM public.community_levels l WHERE l.portal_id = p_portal AND l.min_points <= coalesce(p_points, 0)),
    app.default_level(coalesce(p_points, 0)));
$$;
--> statement-breakpoint
-- 0150's, same signature: the level of the portal in view (its own levels), else the default nine.
CREATE OR REPLACE FUNCTION app.community_level(p_points int) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN app.current_portal() IS NULL THEN app.default_level(coalesce(p_points, 0))
    ELSE app.portal_level(app.current_portal(), p_points) END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.default_level(int), app.portal_levels(uuid), app.portal_level(uuid, int) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.default_level(int) TO authenticated, app_service;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.portal_levels(uuid), app.portal_level(uuid, int) TO app_service;
--> statement-breakpoint

-- ── Badges ──────────────────────────────────────────────────────────────────────────────────────────────────────
-- Gives a member every automatic badge of the portal they now meet (never takes one away). Returns how many.
CREATE FUNCTION app.award_auto_badges(p_portal uuid, p_contact uuid) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE b record; v_ok boolean; v_n int := 0; v_total int; v_streak int;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.community_badges x WHERE x.portal_id = p_portal AND x.enabled AND x.criteria <> 'manual'
      AND NOT EXISTS (SELECT 1 FROM public.community_member_badges mb WHERE mb.badge_id = x.id AND mb.contact_id = p_contact)) THEN
    RETURN 0;
  END IF;
  SELECT coalesce((SELECT t.points FROM public.community_points_totals t WHERE t.portal_id = p_portal AND t.contact_id = p_contact), 0) INTO v_total;
  SELECT coalesce(max(s.longest), 0) INTO v_streak FROM public.community_member_streaks s WHERE s.portal_id = p_portal AND s.contact_id = p_contact;
  FOR b IN
    SELECT x.* FROM public.community_badges x WHERE x.portal_id = p_portal AND x.enabled AND x.criteria <> 'manual'
      AND NOT EXISTS (SELECT 1 FROM public.community_member_badges mb WHERE mb.badge_id = x.id AND mb.contact_id = p_contact)
  LOOP
    v_ok := CASE b.criteria
      WHEN 'points' THEN v_total >= b.threshold
      WHEN 'level' THEN app.portal_level(p_portal, v_total) >= b.threshold
      WHEN 'streak' THEN v_streak >= b.threshold
      WHEN 'posts' THEN (SELECT count(*) FROM public.community_posts po JOIN public.communities cm ON cm.id = po.community_id
                         WHERE po.author_contact_id = p_contact AND cm.portal_id = p_portal) >= b.threshold
      WHEN 'comments' THEN (SELECT count(*) FROM public.community_comments co JOIN public.community_posts po ON po.id = co.post_id
                            JOIN public.communities cm ON cm.id = po.community_id
                            WHERE co.author_contact_id = p_contact AND cm.portal_id = p_portal) >= b.threshold
      WHEN 'lessons' THEN (SELECT count(*) FROM public.lesson_progress lp JOIN public.course_enrollments e ON e.id = lp.enrollment_id
                           JOIN public.courses c ON c.id = e.course_id WHERE e.contact_id = p_contact AND c.portal_id = p_portal) >= b.threshold
      WHEN 'challenges' THEN (SELECT count(*) FROM public.community_challenge_members m JOIN public.community_challenges ch ON ch.id = m.challenge_id
                              WHERE m.contact_id = p_contact AND ch.portal_id = p_portal AND m.completed_at IS NOT NULL) >= b.threshold
      WHEN 'events' THEN (SELECT count(*) FROM public.community_event_attendance a JOIN public.community_events ev ON ev.id = a.event_id
                          JOIN public.communities cm ON cm.id = ev.community_id WHERE a.contact_id = p_contact AND cm.portal_id = p_portal) >= b.threshold
      ELSE false END;
    IF v_ok THEN
      INSERT INTO public.community_member_badges (agency_id, sub_account_id, badge_id, contact_id, portal_id, automatic)
      VALUES (b.agency_id, b.sub_account_id, b.id, p_contact, p_portal, true) ON CONFLICT DO NOTHING;
      v_n := v_n + 1;
    END IF;
  END LOOP;
  RETURN v_n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.award_auto_badges(uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
-- The built-in streak badges (7, 21 and 45 days), once per portal; the team can turn them off or delete them.
CREATE FUNCTION app.seed_engagement_defaults(p_portal uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE p record;
BEGIN
  SELECT po.id, po.sub_account_id, s.agency_id INTO p FROM public.portals po JOIN public.sub_accounts s ON s.id = po.sub_account_id WHERE po.id = p_portal;
  IF NOT FOUND THEN RETURN; END IF;
  INSERT INTO public.community_engagement_settings (agency_id, sub_account_id, portal_id) VALUES (p.agency_id, p.sub_account_id, p.id)
  ON CONFLICT (portal_id) DO NOTHING;
  IF (SELECT badges_seeded FROM public.community_engagement_settings WHERE portal_id = p.id) THEN RETURN; END IF;
  INSERT INTO public.community_badges (agency_id, sub_account_id, portal_id, name, description, icon, criteria, threshold, builtin_key, position)
  VALUES (p.agency_id, p.sub_account_id, p.id, '7-day streak', 'Active 7 days in a row', 'flame', 'streak', 7, 'streak_7', 1),
    (p.agency_id, p.sub_account_id, p.id, '21-day streak', 'Active 21 days in a row', 'zap', 'streak', 21, 'streak_21', 2),
    (p.agency_id, p.sub_account_id, p.id, '45-day streak', 'Active 45 days in a row', 'trophy', 'streak', 45, 'streak_45', 3)
  ON CONFLICT (portal_id, builtin_key) DO NOTHING;
  UPDATE public.community_engagement_settings SET badges_seeded = true WHERE portal_id = p.id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.seed_engagement_defaults(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
CREATE FUNCTION app.on_portal_engagement() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM app.seed_engagement_defaults(NEW.id);
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_portal_engagement() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER engagement_defaults AFTER INSERT ON public.portals FOR EACH ROW EXECUTE FUNCTION app.on_portal_engagement();
--> statement-breakpoint

-- ── What the ledger keeps up to date ─────────────────────────────────────────────────────────────────────────────
-- A streak counts days in a row; a later day continues it, a gap starts again at 1. Days before the last don't change it.
CREATE FUNCTION app.bump_streak(p_agency uuid, p_sub uuid, p_portal uuid, p_contact uuid, p_kind text, p_day date) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record; v_current int;
BEGIN
  SELECT * INTO s FROM public.community_member_streaks WHERE portal_id = p_portal AND contact_id = p_contact AND kind = p_kind FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.community_member_streaks (agency_id, sub_account_id, portal_id, contact_id, kind, current, longest, last_day)
    VALUES (p_agency, p_sub, p_portal, p_contact, p_kind, 1, 1, p_day) ON CONFLICT DO NOTHING;
    RETURN 1;
  END IF;
  IF s.last_day IS NOT NULL AND p_day <= s.last_day THEN RETURN s.current; END IF;
  v_current := CASE WHEN s.last_day = p_day - 1 THEN s.current + 1 ELSE 1 END;
  UPDATE public.community_member_streaks SET current = v_current, longest = greatest(longest, v_current), last_day = p_day
  WHERE portal_id = p_portal AND contact_id = p_contact AND kind = p_kind;
  RETURN v_current;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.bump_streak(uuid, uuid, uuid, uuid, text, date) FROM public, anon, authenticated;
--> statement-breakpoint
CREATE FUNCTION app.on_points_ledger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.community_points_daily AS d (agency_id, sub_account_id, portal_id, contact_id, day, points)
  VALUES (NEW.agency_id, NEW.sub_account_id, NEW.portal_id, NEW.contact_id, NEW.day, NEW.points)
  ON CONFLICT (portal_id, contact_id, day) DO UPDATE SET points = d.points + EXCLUDED.points;
  INSERT INTO public.community_points_totals AS t (agency_id, sub_account_id, portal_id, contact_id, points)
  VALUES (NEW.agency_id, NEW.sub_account_id, NEW.portal_id, NEW.contact_id, NEW.points)
  ON CONFLICT (portal_id, contact_id) DO UPDATE SET points = t.points + EXCLUDED.points;
  IF NEW.points > 0 THEN
    IF NEW.rule_key <> 'manual' THEN
      PERFORM app.bump_streak(NEW.agency_id, NEW.sub_account_id, NEW.portal_id, NEW.contact_id, 'activity', NEW.day);
    END IF;
    PERFORM app.award_auto_badges(NEW.portal_id, NEW.contact_id);
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_points_ledger() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER points_ledger_rollup AFTER INSERT ON public.community_points_ledger FOR EACH ROW EXECUTE FUNCTION app.on_points_ledger();
--> statement-breakpoint
-- The team's manual adjustments: the member's portal account and day are filled in.
CREATE FUNCTION app.points_manual_fill() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.portals p WHERE p.id = NEW.portal_id AND p.sub_account_id = NEW.sub_account_id) THEN
    RAISE EXCEPTION 'portal not in this account' USING ERRCODE = '23503';
  END IF;
  NEW.day := app.account_day(NEW.sub_account_id, now());
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.points_manual_fill() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER points_manual_fill BEFORE INSERT ON public.community_points_ledger FOR EACH ROW WHEN (NEW.rule_key = 'manual')
  EXECUTE FUNCTION app.points_manual_fill();
--> statement-breakpoint

-- ── Triggers on what earns points ────────────────────────────────────────────────────────────────────────────────
-- Posts and comments: their author (a member; the team's own never earn). Deleting one takes its points back (and,
-- through their own rows going, its likes'), as the old live count did.
CREATE FUNCTION app.points_on_post() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.author_contact_id IS NOT NULL THEN
      PERFORM app.points_award((SELECT cm.portal_id FROM public.communities cm WHERE cm.id = NEW.community_id), NEW.author_contact_id, 'post', 'post', NEW.id, NULL);
    END IF;
  ELSE
    PERFORM app.points_reverse('post', OLD.id, NULL);
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.points_on_comment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.author_contact_id IS NOT NULL THEN
      PERFORM app.points_award((SELECT cm.portal_id FROM public.community_posts po JOIN public.communities cm ON cm.id = po.community_id WHERE po.id = NEW.post_id),
        NEW.author_contact_id, 'comment', 'comment', NEW.id, NULL);
    END IF;
  ELSE
    PERFORM app.points_reverse('comment', OLD.id, NULL);
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
-- Likes: the author of what was liked, never for liking their own.
CREATE FUNCTION app.points_on_like() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_author uuid; v_portal uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF TG_TABLE_NAME = 'community_likes' THEN
      SELECT po.author_contact_id, cm.portal_id INTO v_author, v_portal FROM public.community_posts po
      JOIN public.communities cm ON cm.id = po.community_id WHERE po.id = NEW.post_id;
      IF v_author IS NOT NULL AND v_author <> NEW.contact_id THEN
        PERFORM app.points_award(v_portal, v_author, 'like_received', 'post_like', NEW.post_id, NEW.contact_id::text);
      END IF;
    ELSE
      SELECT co.author_contact_id, cm.portal_id INTO v_author, v_portal FROM public.community_comments co
      JOIN public.community_posts po ON po.id = co.post_id JOIN public.communities cm ON cm.id = po.community_id WHERE co.id = NEW.comment_id;
      IF v_author IS NOT NULL AND v_author <> NEW.contact_id THEN
        PERFORM app.points_award(v_portal, v_author, 'like_received', 'comment_like', NEW.comment_id, NEW.contact_id::text);
      END IF;
    END IF;
  ELSIF TG_TABLE_NAME = 'community_likes' THEN
    PERFORM app.points_reverse('post_like', OLD.post_id, OLD.contact_id::text);
  ELSE
    PERFORM app.points_reverse('comment_like', OLD.comment_id, OLD.contact_id::text);
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
-- A finished lesson: the enrolled member, in the course's portal. Un-ticking (or losing the enrolment) takes it back.
CREATE FUNCTION app.points_on_lesson() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_contact uuid; v_portal uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT e.contact_id, co.portal_id INTO v_contact, v_portal FROM public.course_enrollments e JOIN public.courses co ON co.id = e.course_id
    WHERE e.id = NEW.enrollment_id AND e.source <> 'team';
    PERFORM app.points_award(v_portal, v_contact, 'lesson_completed', 'lesson', NEW.enrollment_id, NEW.lesson_id::text, NEW.completed_at);
  ELSE
    PERFORM app.points_reverse('lesson', OLD.enrollment_id, OLD.lesson_id::text);
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.points_on_post(), app.points_on_comment(), app.points_on_like(), app.points_on_lesson() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER points_award AFTER INSERT OR DELETE ON public.community_posts FOR EACH ROW EXECUTE FUNCTION app.points_on_post();
--> statement-breakpoint
CREATE TRIGGER points_award AFTER INSERT OR DELETE ON public.community_comments FOR EACH ROW EXECUTE FUNCTION app.points_on_comment();
--> statement-breakpoint
CREATE TRIGGER points_award AFTER INSERT OR DELETE ON public.community_likes FOR EACH ROW EXECUTE FUNCTION app.points_on_like();
--> statement-breakpoint
CREATE TRIGGER points_award AFTER INSERT OR DELETE ON public.community_comment_likes FOR EACH ROW EXECUTE FUNCTION app.points_on_like();
--> statement-breakpoint
CREATE TRIGGER points_award AFTER INSERT OR DELETE ON public.lesson_progress FOR EACH ROW EXECUTE FUNCTION app.points_on_lesson();
--> statement-breakpoint

-- ── Old signatures, new source ──────────────────────────────────────────────────────────────────────────────────
-- 1418's: points since a time, in the portal in view (the whole account when none is named). All time reads the totals.
CREATE OR REPLACE FUNCTION app.community_points(p_sub_account_id uuid, p_since timestamptz) RETURNS TABLE (contact_id uuid, points int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT t.contact_id, sum(t.points)::int FROM public.community_points_totals t
  WHERE p_since = '-infinity'::timestamptz AND t.sub_account_id = p_sub_account_id AND app.in_portal(t.portal_id)
  GROUP BY t.contact_id
  UNION ALL
  SELECT l.contact_id, sum(l.points)::int FROM public.community_points_ledger l
  WHERE p_since > '-infinity'::timestamptz AND l.sub_account_id = p_sub_account_id AND l.created_at >= p_since AND app.in_portal(l.portal_id)
  GROUP BY l.contact_id;
$$;
--> statement-breakpoint
-- The level that unlocks courses: today's, or what the member had before the ledger started, whichever is higher.
CREATE FUNCTION app.member_unlock_level(p_sub_account_id uuid, p_contact_id uuid) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT greatest(app.community_level(app.student_points(p_sub_account_id, p_contact_id)),
    coalesce((SELECT max(g.level) FROM public.community_points_grandfather g
              WHERE g.sub_account_id = p_sub_account_id AND g.contact_id = p_contact_id AND app.in_portal(g.portal_id)), 1));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.member_unlock_level(uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.member_unlock_level(uuid, uuid) TO app_service;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.student_level_unlocks(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_points int;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN NULL; END IF;
  v_points := app.student_points(p_sub_account_id, p_contact_id);
  RETURN jsonb_build_object('points', v_points, 'level', app.member_unlock_level(p_sub_account_id, p_contact_id),
    'courses', coalesce((SELECT jsonb_object_agg(x.id, x.lvl) FROM (
      SELECT co.id, app.contact_unlock_level(p_contact_id, co.id) AS lvl FROM public.courses co
      WHERE co.sub_account_id = p_sub_account_id AND co.status = 'published'
        AND (co.unlock_level IS NOT NULL OR EXISTS (SELECT 1 FROM public.community_course_access a WHERE a.course_id = co.id AND a.mode = 'level'))
        AND NOT EXISTS (SELECT 1 FROM public.course_enrollments e WHERE e.course_id = co.id AND e.contact_id = p_contact_id)) x
      WHERE x.lvl IS NOT NULL), '{}'::jsonb));
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.student_unlock_course(p_sub_account_id uuid, p_contact_id uuid, p_course_id uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record; v_status text; v_level int;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN 'none'; END IF;
  SELECT id, agency_id INTO c FROM public.courses WHERE id = p_course_id AND sub_account_id = p_sub_account_id AND status = 'published';
  IF NOT FOUND THEN RETURN 'none'; END IF;
  v_level := app.contact_unlock_level(p_contact_id, c.id);
  IF v_level IS NULL THEN RETURN 'none'; END IF;
  SELECT status INTO v_status FROM public.course_enrollments WHERE course_id = c.id AND contact_id = p_contact_id;
  IF FOUND THEN RETURN CASE WHEN v_status = 'active' THEN 'unlocked' ELSE 'none' END; END IF;
  IF app.member_unlock_level(p_sub_account_id, p_contact_id) < v_level THEN RETURN 'level'; END IF;
  INSERT INTO public.course_enrollments (agency_id, sub_account_id, course_id, contact_id, source)
  VALUES (c.agency_id, p_sub_account_id, c.id, p_contact_id, 'level')
  ON CONFLICT (course_id, contact_id) DO NOTHING;
  RETURN 'unlocked';
END; $$;
--> statement-breakpoint
-- 0988's: "Reached a community level" now follows each portal's own levels and the ledger's totals. A member whose
-- level from before the ledger was already that high isn't enrolled again for reaching it afresh.
CREATE OR REPLACE FUNCTION app.run_level_reached_triggers() RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE w record; v_n int := 0; v_added int; v_level int;
BEGIN
  FOR w IN
    SELECT wf.id, wf.agency_id, wf.sub_account_id, wf.trigger, wf.updated_at FROM public.workflows wf
    WHERE wf.status = 'active' AND wf.trigger ->> 'type' = 'level_reached'
    FOR UPDATE OF wf SKIP LOCKED
  LOOP
    v_level := least(greatest(coalesce(nullif(w.trigger ->> 'level', '')::int, 2), 2), 20);
    WITH steps AS (
      SELECT p.id AS portal_id, (SELECT l.min_points FROM app.portal_levels(p.id) l WHERE l.level = v_level) AS at
      FROM public.portals p WHERE p.sub_account_id = w.sub_account_id
    ), due AS (
      SELECT DISTINCT t.contact_id FROM public.community_points_totals t
      JOIN steps st ON st.portal_id = t.portal_id AND st.at IS NOT NULL
      JOIN public.contacts c ON c.id = t.contact_id AND c.team_user_id IS NULL
      WHERE t.sub_account_id = w.sub_account_id AND t.points >= st.at
        AND t.points - coalesce((SELECT sum(l.points) FROM public.community_points_ledger l
                                 WHERE l.portal_id = t.portal_id AND l.contact_id = t.contact_id AND l.created_at >= w.updated_at), 0) < st.at
        AND t.contact_id IN (SELECT pm.contact_id FROM app.portal_members_of(w.sub_account_id, t.portal_id) pm)
        AND NOT EXISTS (SELECT 1 FROM public.community_points_grandfather g
                        WHERE g.portal_id = t.portal_id AND g.contact_id = t.contact_id AND g.level >= v_level)
        AND NOT EXISTS (
          SELECT 1 FROM public.workflow_enrollments e
          WHERE e.workflow_id = w.id AND e.contact_id = t.contact_id AND e.context ->> 'levelReached' = v_level::text)
        AND NOT EXISTS (SELECT 1 FROM public.workflow_enrollments e WHERE e.workflow_id = w.id AND e.contact_id = t.contact_id AND e.status = 'active')
      LIMIT 200
    ), ins AS (
      INSERT INTO public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id, context)
      SELECT w.agency_id, w.sub_account_id, w.id, d.contact_id, jsonb_build_object('levelReached', v_level::text)
      FROM due d
      ON CONFLICT (workflow_id, contact_id) WHERE status = 'active' DO NOTHING
      RETURNING id, contact_id
    ), ev AS (
      INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, kind, detail)
      SELECT w.agency_id, w.sub_account_id, w.id, ins.id, ins.contact_id, 'enrolled', 'level_reached' FROM ins
      RETURNING 1
    )
    SELECT count(*) INTO v_added FROM ev;
    v_n := v_n + v_added;
  END LOOP;
  RETURN v_n;
END; $$;
--> statement-breakpoint

-- ── Leaderboard ─────────────────────────────────────────────────────────────────────────────────────────────────
-- A period's first day on the account's clock: 'week' (from Monday), 'month', else none (all time).
CREATE FUNCTION app.board_since(p_sub_account_id uuid, p_period text) RETURNS date
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE p_period WHEN 'week' THEN date_trunc('week', app.account_day(p_sub_account_id, now())::timestamp)::date
    WHEN 'month' THEN date_trunc('month', app.account_day(p_sub_account_id, now())::timestamp)::date END;
$$;
--> statement-breakpoint
-- Points of a portal's members in a period: totals for all time, the days since the period began otherwise.
CREATE FUNCTION app.board_points(p_portal uuid, p_since date) RETURNS TABLE (contact_id uuid, points int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT t.contact_id, t.points FROM public.community_points_totals t WHERE p_since IS NULL AND t.portal_id = p_portal
  UNION ALL
  SELECT d.contact_id, sum(d.points)::int FROM public.community_points_daily d WHERE p_since IS NOT NULL AND d.portal_id = p_portal AND d.day >= p_since
  GROUP BY d.contact_id;
$$;
--> statement-breakpoint
-- The name others see: "Anonymous" for members who hid theirs.
CREATE FUNCTION app.board_name(p_portal uuid, p_contact uuid, p_viewer uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN p_contact <> p_viewer AND EXISTS (SELECT 1 FROM public.community_leaderboard_prefs b
      WHERE b.portal_id = p_portal AND b.contact_id = p_contact AND b.hide_name) THEN 'Anonymous' ELSE app.member_display_name(p_contact) END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.board_since(uuid, text), app.board_points(uuid, date), app.board_name(uuid, uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.board_since(uuid, text), app.board_points(uuid, date), app.board_name(uuid, uuid, uuid) TO app_service;
--> statement-breakpoint
-- 0926's, same shape: '7d' is this calendar week (from Monday), '30d' this calendar month, on the account's clock.
CREATE OR REPLACE FUNCTION app.student_leaderboard(p_sub_account_id uuid, p_contact_id uuid, p_period text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_portal uuid := app.portal_or_first(p_sub_account_id);
  v_since date := app.board_since(p_sub_account_id, CASE p_period WHEN '7d' THEN 'week' WHEN '30d' THEN 'month' END);
  v jsonb;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN NULL; END IF;
  WITH m AS (SELECT pm.contact_id FROM app.portal_members(p_sub_account_id) pm),
  alltime AS (SELECT m.contact_id, coalesce(p.points, 0) AS pts FROM m LEFT JOIN app.board_points(v_portal, NULL) p ON p.contact_id = m.contact_id),
  period AS (SELECT m.contact_id, coalesce(p.points, 0) AS pts FROM m LEFT JOIN app.board_points(v_portal, v_since) p ON p.contact_id = m.contact_id),
  ranked AS (SELECT r.contact_id, r.pts, a.pts AS total, rank() OVER (ORDER BY r.pts DESC) AS rk FROM period r JOIN alltime a ON a.contact_id = r.contact_id),
  mine AS (SELECT coalesce((SELECT t.points FROM public.community_points_totals t WHERE t.portal_id = v_portal AND t.contact_id = p_contact_id), 0) AS total,
                  coalesce((SELECT p.points FROM app.board_points(v_portal, v_since) p WHERE p.contact_id = p_contact_id), 0) AS pts)
  SELECT jsonb_build_object(
    'period', CASE WHEN p_period IN ('7d', '30d') THEN p_period ELSE 'all' END,
    'members', (SELECT count(*) FROM m),
    'top', coalesce((SELECT jsonb_agg(jsonb_build_object('contact_id', CASE WHEN t.hidden THEN NULL ELSE t.contact_id END,
        'name', app.board_name(v_portal, t.contact_id, p_contact_id), 'points', t.pts,
        'level', app.portal_level(v_portal, t.total), 'rank', t.rk, 'me', t.contact_id = p_contact_id) ORDER BY t.rk, t.contact_id)
      FROM (SELECT r.*, (r.contact_id <> p_contact_id AND EXISTS (SELECT 1 FROM public.community_leaderboard_prefs b
                WHERE b.portal_id = v_portal AND b.contact_id = r.contact_id AND b.hide_name)) AS hidden
            FROM ranked r WHERE r.pts > 0 ORDER BY r.pts DESC, r.contact_id LIMIT 20) t), '[]'::jsonb),
    'me', (SELECT jsonb_build_object('points', mine.total, 'level', app.portal_level(v_portal, mine.total), 'period_points', mine.pts,
        'rank', CASE WHEN r.pts > 0 THEN r.rk END) FROM mine LEFT JOIN ranked r ON r.contact_id = p_contact_id),
    'levels', (SELECT jsonb_agg(jsonb_build_object('level', l.level, 'members', (SELECT count(*) FROM alltime a WHERE app.portal_level(v_portal, a.pts) = l.level)) ORDER BY l.level)
      FROM app.portal_levels(v_portal) l)
  ) INTO v;
  RETURN v;
END; $$;
--> statement-breakpoint
-- The Leaderboard page: podium and ranked table for a period ('week', 'month', 'all'), optionally only the members of a
-- group, a tier, a badge or a team; my row; the portal's levels with how many members are at each. Team profiles never
-- rank (portal members only); hidden names show as "Anonymous" without a link to the profile.
CREATE FUNCTION app.student_board(p_sub_account_id uuid, p_contact_id uuid, p_period text, p_filter text, p_filter_id uuid, p_limit int)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_portal uuid := app.portal_or_first(p_sub_account_id);
  v_period text := CASE WHEN p_period IN ('week', 'month') THEN p_period ELSE 'all' END;
  v_since date := app.board_since(p_sub_account_id, v_period);
  v jsonb;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN NULL; END IF;
  WITH base AS (SELECT pm.contact_id FROM app.portal_members(p_sub_account_id) pm
                JOIN public.contacts c ON c.id = pm.contact_id AND c.team_user_id IS NULL),
  m AS (
    SELECT b.contact_id FROM base b
    WHERE CASE p_filter
      WHEN 'group' THEN app.community_is_member(p_sub_account_id, b.contact_id, p_filter_id)
      WHEN 'tier' THEN app.member_tier(v_portal, b.contact_id) = p_filter_id
      WHEN 'badge' THEN EXISTS (SELECT 1 FROM public.community_member_badges mb WHERE mb.badge_id = p_filter_id AND mb.contact_id = b.contact_id)
      WHEN 'team' THEN EXISTS (SELECT 1 FROM public.community_team_members tm WHERE tm.portal_id = v_portal AND tm.team_id = p_filter_id AND tm.contact_id = b.contact_id)
      ELSE true END
  ),
  pts AS (SELECT m.contact_id, coalesce(p.points, 0) AS pts FROM m LEFT JOIN app.board_points(v_portal, v_since) p ON p.contact_id = m.contact_id),
  ranked AS (SELECT p.contact_id, p.pts, rank() OVER (ORDER BY p.pts DESC) AS rk FROM pts p WHERE p.pts > 0),
  totals AS (SELECT t.contact_id, t.points FROM public.community_points_totals t WHERE t.portal_id = v_portal)
  SELECT jsonb_build_object(
    'period', v_period, 'since', v_since, 'filter', p_filter, 'filter_id', p_filter_id,
    'members', (SELECT count(*) FROM m),
    'ranked', (SELECT count(*) FROM ranked),
    'rows', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'contact_id', CASE WHEN x.hidden THEN NULL ELSE x.contact_id END, 'name', CASE WHEN x.hidden THEN 'Anonymous' ELSE app.member_display_name(x.contact_id) END,
        'hidden', x.hidden, 'points', x.pts, 'rank', x.rk, 'me', x.contact_id = p_contact_id,
        'level', app.portal_level(v_portal, coalesce((SELECT t.points FROM totals t WHERE t.contact_id = x.contact_id), 0)),
        'avatar_url', CASE WHEN x.hidden THEN NULL ELSE (SELECT mp.avatar_url FROM public.member_profiles mp WHERE mp.contact_id = x.contact_id) END)
        ORDER BY x.rk, x.contact_id)
      FROM (SELECT r.*, (r.contact_id <> p_contact_id AND EXISTS (SELECT 1 FROM public.community_leaderboard_prefs b
                WHERE b.portal_id = v_portal AND b.contact_id = r.contact_id AND b.hide_name)) AS hidden
            FROM ranked r ORDER BY r.rk, r.contact_id LIMIT least(greatest(coalesce(p_limit, 50), 3), 100)) x), '[]'::jsonb),
    'me', jsonb_build_object(
      'points', coalesce((SELECT p.pts FROM pts p WHERE p.contact_id = p_contact_id), (SELECT p.points FROM app.board_points(v_portal, v_since) p WHERE p.contact_id = p_contact_id), 0),
      'rank', (SELECT r.rk FROM ranked r WHERE r.contact_id = p_contact_id),
      'in_board', EXISTS (SELECT 1 FROM m WHERE m.contact_id = p_contact_id),
      'total', coalesce((SELECT t.points FROM totals t WHERE t.contact_id = p_contact_id), 0),
      'level', app.portal_level(v_portal, coalesce((SELECT t.points FROM totals t WHERE t.contact_id = p_contact_id), 0)),
      'hide_name', coalesce((SELECT b.hide_name FROM public.community_leaderboard_prefs b WHERE b.portal_id = v_portal AND b.contact_id = p_contact_id), false)),
    'levels', (SELECT jsonb_agg(jsonb_build_object('level', l.level, 'name', l.name, 'icon', l.icon, 'min_points', l.min_points,
        'members', (SELECT count(*) FROM m LEFT JOIN totals t ON t.contact_id = m.contact_id WHERE app.portal_level(v_portal, coalesce(t.points, 0)) = l.level))
        ORDER BY l.level) FROM app.portal_levels(v_portal) l),
    -- What the board can be narrowed to: the member's own groups, the portal's tiers, badges and teams.
    'filters', jsonb_build_object(
      'groups', coalesce((SELECT jsonb_agg(jsonb_build_object('id', cm.id, 'name', cm.name) ORDER BY cm.position, cm.created_at)
        FROM public.communities cm WHERE cm.portal_id = v_portal AND cm.kind = 'group' AND cm.status = 'published'
          AND app.community_is_member(p_sub_account_id, p_contact_id, cm.id)), '[]'::jsonb),
      'tiers', coalesce((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name) ORDER BY t.rank) FROM public.community_tiers t WHERE t.portal_id = v_portal), '[]'::jsonb),
      'badges', coalesce((SELECT jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name) ORDER BY b.position, b.created_at)
        FROM public.community_badges b WHERE b.portal_id = v_portal AND b.enabled), '[]'::jsonb),
      'teams', coalesce((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'color', t.color) ORDER BY t.name)
        FROM public.community_teams t WHERE t.portal_id = v_portal), '[]'::jsonb))
  ) INTO v;
  RETURN v;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_board(uuid, uuid, text, text, uuid, int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_board(uuid, uuid, text, text, uuid, int) TO app_service;
--> statement-breakpoint

-- ── The member's own engagement ──────────────────────────────────────────────────────────────────────────────────
-- How to earn, my points and level, streaks, today's check-in, badges, team and celebrations not shown yet.
CREATE FUNCTION app.student_engagement(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_portal uuid := app.portal_or_first(p_sub_account_id);
  v_today date := app.account_day(p_sub_account_id, now());
  v_total int; v_level int; v_seen int; st record;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN NULL; END IF;
  v_total := coalesce((SELECT t.points FROM public.community_points_totals t WHERE t.portal_id = v_portal AND t.contact_id = p_contact_id), 0);
  v_level := app.portal_level(v_portal, v_total);
  v_seen := coalesce((SELECT b.last_level_seen FROM public.community_leaderboard_prefs b WHERE b.portal_id = v_portal AND b.contact_id = p_contact_id), 1);
  SELECT coalesce(s.checkins_enabled, true) AS checkins INTO st FROM (SELECT 1) one
    LEFT JOIN public.community_engagement_settings s ON s.portal_id = v_portal;
  RETURN jsonb_build_object(
    'portal_id', v_portal, 'today', v_today,
    'timezone', coalesce((SELECT nullif(s.timezone, '') FROM public.sub_accounts s WHERE s.id = p_sub_account_id), 'Asia/Kolkata'),
    'points', v_total, 'level', v_level,
    'level_name', (SELECT l.name FROM app.portal_levels(v_portal) l WHERE l.level = v_level),
    'level_icon', (SELECT l.icon FROM app.portal_levels(v_portal) l WHERE l.level = v_level),
    'level_from', (SELECT l.min_points FROM app.portal_levels(v_portal) l WHERE l.level = v_level),
    'next_level', (SELECT jsonb_build_object('level', l.level, 'name', l.name, 'at', l.min_points) FROM app.portal_levels(v_portal) l
                   WHERE l.level > v_level ORDER BY l.level LIMIT 1),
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
    'badges', coalesce((SELECT jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'description', b.description, 'icon', b.icon,
        'color', b.color, 'image_url', b.image_url, 'awarded_at', mb.created_at) ORDER BY mb.created_at DESC)
      FROM public.community_member_badges mb JOIN public.community_badges b ON b.id = mb.badge_id
      WHERE mb.portal_id = v_portal AND mb.contact_id = p_contact_id), '[]'::jsonb),
    'team', (SELECT jsonb_build_object('id', t.id, 'name', t.name, 'color', t.color, 'icon', t.icon) FROM public.community_team_members tm
             JOIN public.community_teams t ON t.id = tm.team_id WHERE tm.portal_id = v_portal AND tm.contact_id = p_contact_id),
    'hide_name', coalesce((SELECT b.hide_name FROM public.community_leaderboard_prefs b WHERE b.portal_id = v_portal AND b.contact_id = p_contact_id), false),
    -- Shown once: a level above the last one congratulated, and badges not seen yet.
    'celebrate', jsonb_build_object(
      'level', CASE WHEN v_level > v_seen THEN jsonb_build_object('level', v_level,
          'name', (SELECT l.name FROM app.portal_levels(v_portal) l WHERE l.level = v_level),
          'icon', (SELECT l.icon FROM app.portal_levels(v_portal) l WHERE l.level = v_level)) END,
      'badges', coalesce((SELECT jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'description', b.description, 'icon', b.icon, 'color', b.color,
          'image_url', b.image_url) ORDER BY mb.created_at)
        FROM public.community_member_badges mb JOIN public.community_badges b ON b.id = mb.badge_id
        WHERE mb.portal_id = v_portal AND mb.contact_id = p_contact_id AND mb.seen_at IS NULL), '[]'::jsonb)));
END; $$;
--> statement-breakpoint
-- My points log, newest first (25 a page, before an id).
CREATE FUNCTION app.student_points_log(p_sub_account_id uuid, p_contact_id uuid, p_before bigint, p_limit int) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_portal uuid := app.portal_or_first(p_sub_account_id);
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN NULL; END IF;
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id', l.id, 'rule', l.rule_key, 'points', l.points, 'source', l.source_type,
      'source_id', l.source_id, 'day', l.day, 'at', l.created_at, 'note', CASE WHEN l.rule_key = 'manual' THEN l.note END,
      'label', coalesce((SELECT r.label FROM app.portal_points_rules(v_portal) r WHERE r.rule_key = l.rule_key), 'From the team')) ORDER BY l.id DESC)
    FROM (SELECT * FROM public.community_points_ledger l WHERE l.portal_id = v_portal AND l.contact_id = p_contact_id
            AND (p_before IS NULL OR l.id < p_before) ORDER BY l.id DESC LIMIT least(greatest(coalesce(p_limit, 25), 1), 100)) l), '[]'::jsonb);
END; $$;
--> statement-breakpoint
-- Today's check-in: once a day on the account's clock; keeps the check-in streak and gives the rule's points.
CREATE FUNCTION app.student_checkin(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_portal uuid := app.portal_or_first(p_sub_account_id);
  v_today date := app.account_day(p_sub_account_id, now());
  v_agency uuid; v_n int; v_streak int; v_pts int := 0;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM public.community_engagement_settings s WHERE s.portal_id = v_portal AND NOT s.checkins_enabled) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'off');
  END IF;
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account_id;
  INSERT INTO public.community_checkins (agency_id, sub_account_id, portal_id, contact_id, day)
  VALUES (v_agency, p_sub_account_id, v_portal, p_contact_id, v_today) ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n > 0 THEN
    v_streak := app.bump_streak(v_agency, p_sub_account_id, v_portal, p_contact_id, 'checkin', v_today);
    v_pts := app.points_award(v_portal, p_contact_id, 'daily_check_in', 'checkin', NULL, v_today::text);
    PERFORM app.award_auto_badges(v_portal, p_contact_id);
  ELSE
    v_streak := coalesce((SELECT s.current FROM public.community_member_streaks s WHERE s.portal_id = v_portal AND s.contact_id = p_contact_id AND s.kind = 'checkin'), 1);
  END IF;
  RETURN jsonb_build_object('ok', true, 'new', v_n > 0, 'points', v_pts, 'streak', v_streak);
END; $$;
--> statement-breakpoint
-- Celebrations shown: the level congratulated and the badges seen.
CREATE FUNCTION app.student_celebrated(p_sub_account_id uuid, p_contact_id uuid, p_level int, p_badges uuid[]) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_portal uuid := app.portal_or_first(p_sub_account_id); v_agency uuid;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN; END IF;
  IF p_level IS NOT NULL THEN
    SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account_id;
    INSERT INTO public.community_leaderboard_prefs AS b (agency_id, sub_account_id, portal_id, contact_id, last_level_seen)
    VALUES (v_agency, p_sub_account_id, v_portal, p_contact_id, least(greatest(p_level, 1), 20))
    ON CONFLICT (portal_id, contact_id) DO UPDATE SET last_level_seen = greatest(b.last_level_seen, EXCLUDED.last_level_seen);
  END IF;
  IF p_badges IS NOT NULL THEN
    UPDATE public.community_member_badges SET seen_at = now()
    WHERE portal_id = v_portal AND contact_id = p_contact_id AND badge_id = ANY (p_badges) AND seen_at IS NULL;
  END IF;
END; $$;
--> statement-breakpoint
-- "Hide my name on the leaderboard".
CREATE FUNCTION app.student_set_board_prefs(p_sub_account_id uuid, p_contact_id uuid, p_hide_name boolean) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_portal uuid := app.portal_or_first(p_sub_account_id); v_agency uuid;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN false; END IF;
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account_id;
  INSERT INTO public.community_leaderboard_prefs AS b (agency_id, sub_account_id, portal_id, contact_id, hide_name)
  VALUES (v_agency, p_sub_account_id, v_portal, p_contact_id, coalesce(p_hide_name, false))
  ON CONFLICT (portal_id, contact_id) DO UPDATE SET hide_name = EXCLUDED.hide_name;
  RETURN true;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_engagement(uuid, uuid), app.student_points_log(uuid, uuid, bigint, int), app.student_checkin(uuid, uuid),
  app.student_celebrated(uuid, uuid, int, uuid[]), app.student_set_board_prefs(uuid, uuid, boolean) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_engagement(uuid, uuid), app.student_points_log(uuid, uuid, bigint, int), app.student_checkin(uuid, uuid),
  app.student_celebrated(uuid, uuid, int, uuid[]), app.student_set_board_prefs(uuid, uuid, boolean) TO app_service;
--> statement-breakpoint

-- ── Start fresh, keep unlocks ───────────────────────────────────────────────────────────────────────────────────
-- What each member had under the old live count (0150 / 1418), per portal: kept only for courses unlocked by level.
INSERT INTO public.community_points_grandfather (agency_id, sub_account_id, portal_id, contact_id, points, level)
SELECT c.agency_id, c.sub_account_id, a.portal_id, a.contact_id, sum(a.pts)::int, app.default_level(sum(a.pts)::int)
FROM (
  SELECT x.portal_id, p.author_contact_id, 2 FROM public.community_posts p JOIN public.communities x ON x.id = p.community_id
  WHERE p.author_contact_id IS NOT NULL
  UNION ALL
  SELECT x.portal_id, c.author_contact_id, 1 FROM public.community_comments c
  JOIN public.community_posts p ON p.id = c.post_id JOIN public.communities x ON x.id = p.community_id
  WHERE c.author_contact_id IS NOT NULL
  UNION ALL
  SELECT x.portal_id, p.author_contact_id, 1 FROM public.community_likes l JOIN public.community_posts p ON p.id = l.post_id
  JOIN public.communities x ON x.id = p.community_id
  WHERE p.author_contact_id IS NOT NULL AND p.author_contact_id <> l.contact_id
  UNION ALL
  SELECT x.portal_id, c.author_contact_id, 1 FROM public.community_comment_likes l JOIN public.community_comments c ON c.id = l.comment_id
  JOIN public.community_posts p ON p.id = c.post_id JOIN public.communities x ON x.id = p.community_id
  WHERE c.author_contact_id IS NOT NULL AND c.author_contact_id <> l.contact_id
  UNION ALL
  SELECT co.portal_id, e.contact_id, 1 FROM public.lesson_progress lp JOIN public.course_enrollments e ON e.id = lp.enrollment_id
  JOIN public.courses co ON co.id = e.course_id
) a(portal_id, contact_id, pts)
JOIN public.contacts c ON c.id = a.contact_id
JOIN public.portals po ON po.id = a.portal_id AND po.sub_account_id = c.sub_account_id
GROUP BY c.agency_id, c.sub_account_id, a.portal_id, a.contact_id
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- The built-in streak badges for every portal there is today (new portals get them from the trigger above).
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT p.id FROM public.portals p JOIN public.sub_accounts s ON s.id = p.sub_account_id WHERE s.deleted_at IS NULL LOOP
    PERFORM app.seed_engagement_defaults(r.id);
  END LOOP;
END $$;
