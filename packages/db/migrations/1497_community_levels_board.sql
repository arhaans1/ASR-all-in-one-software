-- Community leaderboard, levels and right rail (docs/COMMUNITY.md "Levels page", "Right rail").
--
-- • community_levels: a badge (a ready-made one by key, or the team's own image), a short description and a reward.
-- • Real levels everywhere: app.student_board, app.student_leaderboard, app.member_directory, app.student_members and
--   app.student_profile show each member's app.member_level (steps and paid-programme levels too), not points alone.
--   app.portal_member_levels works them out for many members at once, set by set, so big communities stay fast.
-- • app.student_engagement's next level is the very next one, however it unlocks (points, steps, both, a paid tier),
--   with its steps, what's done, and where to go.
-- • app.student_level_board (every level, its rule and reward, the first five members on it), app.student_board_page
--   (everyone, searched and a page at a time, with the member's own place), app.student_member_levels (the badge beside
--   names) and app.portal_level_looks (level names and badges, and the feed's right rail setting).
--
-- Additive: new nullable columns and new functions; replaced functions keep their signatures and grants, and what they
-- return only gains fields. Members' points, levels and progress aren't touched.

ALTER TABLE "community_levels" ADD COLUMN "badge" text;--> statement-breakpoint
ALTER TABLE "community_levels" ADD COLUMN "badge_image_url" text;--> statement-breakpoint
ALTER TABLE "community_levels" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "community_levels" ADD COLUMN "reward" text;--> statement-breakpoint
ALTER TABLE "community_levels" ADD CONSTRAINT "community_levels_badge_check" CHECK ("community_levels"."badge" is null or "community_levels"."badge" ~ '^[a-z0-9_]{1,30}$');--> statement-breakpoint
ALTER TABLE "community_levels" ADD CONSTRAINT "community_levels_badge_image_check" CHECK ("community_levels"."badge_image_url" is null or ("community_levels"."badge_image_url" ~ '^https://[^[:space:]"<>]+$' and length("community_levels"."badge_image_url") <= 1000));--> statement-breakpoint
ALTER TABLE "community_levels" ADD CONSTRAINT "community_levels_description_check" CHECK ("community_levels"."description" is null or char_length("community_levels"."description") <= 200);--> statement-breakpoint
ALTER TABLE "community_levels" ADD CONSTRAINT "community_levels_reward_check" CHECK ("community_levels"."reward" is null or char_length("community_levels"."reward") <= 120);--> statement-breakpoint

-- ── Levels ──────────────────────────────────────────────────────────────────────────────────────────────────────
-- A portal's levels with everything they show: its own rows, or the default nine.
CREATE FUNCTION app.portal_level_info(p_portal uuid)
RETURNS TABLE(id uuid, level int, name text, icon text, min_points int, unlock_mode text, required_tier_id uuid,
  badge text, badge_image_url text, description text, reward text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT l.id, l.level, l.name, l.icon, l.min_points, l.unlock_mode, l.required_tier_id, l.badge, l.badge_image_url, l.description, l.reward
  FROM public.community_levels l WHERE l.portal_id = p_portal
  UNION ALL
  SELECT NULL, d.level, d.name, d.icon, d.min_points, 'points', NULL, NULL, NULL, NULL, NULL
  FROM app.portal_levels(p_portal) d WHERE NOT EXISTS (SELECT 1 FROM public.community_levels l WHERE l.portal_id = p_portal)
  ORDER BY 2;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.portal_level_info(uuid) FROM public, anon, authenticated;--> statement-breakpoint

-- Which of these contacts have done a level step: app.level_requirement_met (one member) for many at once. The two must
-- agree (packages/db/test/community-levels.test.ts checks every kind).
CREATE FUNCTION app.level_step_members(p_portal uuid, p_kind text, p_config jsonb, p_contacts uuid[])
RETURNS TABLE(contact_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE v_count int := coalesce(nullif(p_config ->> 'count', '')::int, 1); v_total int;
BEGIN
  IF app.step_config_problem(p_portal, p_kind, p_config) IS NOT NULL THEN RETURN; END IF;
  IF p_kind = 'lesson_completed' THEN
    RETURN QUERY SELECT DISTINCT e.contact_id FROM public.lesson_progress lp JOIN public.course_enrollments e ON e.id = lp.enrollment_id
      WHERE lp.lesson_id = (p_config ->> 'lesson_id')::uuid AND e.contact_id IN (SELECT unnest(p_contacts));
  ELSIF p_kind IN ('module_completed', 'course_completed') THEN
    SELECT count(*) INTO v_total FROM public.course_lessons l
    WHERE CASE WHEN p_kind = 'module_completed' THEN l.module_id = (p_config ->> 'module_id')::uuid ELSE l.course_id = (p_config ->> 'course_id')::uuid END;
    IF v_total = 0 THEN RETURN; END IF;
    RETURN QUERY SELECT e.contact_id FROM public.course_lessons l
      JOIN public.lesson_progress lp ON lp.lesson_id = l.id JOIN public.course_enrollments e ON e.id = lp.enrollment_id
      WHERE CASE WHEN p_kind = 'module_completed' THEN l.module_id = (p_config ->> 'module_id')::uuid ELSE l.course_id = (p_config ->> 'course_id')::uuid END
        AND e.contact_id IN (SELECT unnest(p_contacts))
      GROUP BY e.contact_id HAVING count(DISTINCT l.id) = v_total;
  ELSIF p_kind = 'channel_post_count' THEN
    RETURN QUERY SELECT p.author_contact_id FROM public.community_posts p
      WHERE p.channel_id = (p_config ->> 'channel_id')::uuid AND p.author_contact_id IN (SELECT unnest(p_contacts))
      GROUP BY p.author_contact_id HAVING count(*) >= v_count;
  ELSIF p_kind IN ('checkin_streak', 'activity_streak') THEN
    RETURN QUERY SELECT s.contact_id FROM public.community_member_streaks s
      WHERE s.portal_id = p_portal AND s.kind = CASE WHEN p_kind = 'checkin_streak' THEN 'checkin' ELSE 'activity' END
        AND s.longest >= (p_config ->> 'days')::int AND s.contact_id IN (SELECT unnest(p_contacts));
  ELSIF p_kind = 'events_attended' THEN
    RETURN QUERY SELECT a.contact_id FROM public.community_event_attendance a
      JOIN public.community_events ev ON ev.id = a.event_id JOIN public.communities cm ON cm.id = ev.community_id
      WHERE cm.portal_id = p_portal AND (a.seconds >= 120 OR a.source <> 'youtube_live') AND a.contact_id IN (SELECT unnest(p_contacts))
      GROUP BY a.contact_id HAVING count(*) >= v_count;
  ELSIF p_kind = 'challenge_completed' THEN
    RETURN QUERY SELECT m.contact_id FROM public.community_challenge_members m JOIN public.community_challenges ch ON ch.id = m.challenge_id
      WHERE m.completed_at IS NOT NULL AND ch.portal_id = p_portal
        AND (NOT p_config ? 'challenge_id' OR ch.id = (p_config ->> 'challenge_id')::uuid) AND m.contact_id IN (SELECT unnest(p_contacts))
      GROUP BY m.contact_id HAVING count(*) >= v_count;
  ELSIF p_kind = 'custom_action' THEN
    RETURN QUERY SELECT l.contact_id FROM public.community_points_ledger l
      WHERE l.portal_id = p_portal AND l.rule_key = 'custom:' || (p_config ->> 'action_key') AND l.points > 0 AND l.contact_id IN (SELECT unnest(p_contacts))
      GROUP BY l.contact_id HAVING count(*) >= v_count;
  ELSIF p_kind = 'app_event' THEN
    RETURN QUERY SELECT e.contact_id FROM public.community_app_events e JOIN public.community_apps a ON a.id = e.app_id
      WHERE a.portal_id = p_portal AND e.event_key = p_config ->> 'event_key' AND (NOT p_config ? 'app_id' OR a.id = (p_config ->> 'app_id')::uuid)
        AND e.contact_id IN (SELECT unnest(p_contacts))
      GROUP BY e.contact_id HAVING count(*) >= v_count;
  END IF;
END; $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.level_step_members(uuid, text, jsonb, uuid[]) FROM public, anon, authenticated;--> statement-breakpoint

-- app.member_level for many members at once: points against the plain levels, then the gated levels (steps, a paid tier).
CREATE FUNCTION app.portal_member_levels(p_portal uuid, p_contacts uuid[])
RETURNS TABLE(contact_id uuid, level int, points int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE v_gated boolean := EXISTS (SELECT 1 FROM public.community_levels l WHERE l.portal_id = p_portal AND (l.unlock_mode <> 'points' OR l.required_tier_id IS NOT NULL));
BEGIN
  RETURN QUERY
  WITH people AS (SELECT DISTINCT u.id FROM unnest(p_contacts) u(id) WHERE u.id IS NOT NULL),
  pts AS MATERIALIZED (SELECT p.id, coalesce(t.points, 0) AS points FROM people p
    LEFT JOIN public.community_points_totals t ON t.portal_id = p_portal AND t.contact_id = p.id),
  info AS MATERIALIZED (SELECT * FROM app.portal_level_info(p_portal)),
  gated AS MATERIALIZED (SELECT i.* FROM info i WHERE v_gated AND (i.unlock_mode <> 'points' OR i.required_tier_id IS NOT NULL)),
  need AS (SELECT r.level_id, count(*) AS n FROM public.community_level_requirements r WHERE r.level_id IN (SELECT g.id FROM gated g) GROUP BY r.level_id),
  done AS MATERIALIZED (SELECT r.level_id, s.contact_id, count(*) AS n
    FROM public.community_level_requirements r
    CROSS JOIN LATERAL app.level_step_members(p_portal, r.kind, r.config, p_contacts) s
    WHERE r.level_id IN (SELECT g.id FROM gated g WHERE g.unlock_mode <> 'points') GROUP BY r.level_id, s.contact_id),
  tiers AS MATERIALIZED (SELECT m.contact_id, max(t.rank) AS rank
    FROM public.community_member_tiers m JOIN public.community_tiers t ON t.id = m.tier_id
    LEFT JOIN public.subscriptions s ON s.id = m.subscription_id
    WHERE v_gated AND m.portal_id = p_portal AND m.status = 'active' AND s.access_paused_at IS NULL GROUP BY m.contact_id),
  reached AS (SELECT p.id, max(g.level) AS level
    FROM gated g CROSS JOIN pts p
    LEFT JOIN need ON need.level_id = g.id
    LEFT JOIN done ON done.level_id = g.id AND done.contact_id = p.id
    LEFT JOIN public.community_tiers want ON want.id = g.required_tier_id AND want.portal_id = p_portal
    LEFT JOIN tiers ON tiers.contact_id = p.id
    WHERE (g.unlock_mode = 'steps' OR p.points >= g.min_points)
      AND (g.unlock_mode = 'points' OR done.n = need.n)
      AND (g.required_tier_id IS NULL OR tiers.rank >= want.rank)
    GROUP BY p.id)
  SELECT p.id, greatest(
      coalesce((SELECT max(i.level) FROM info i WHERE i.unlock_mode = 'points' AND i.required_tier_id IS NULL AND i.min_points <= p.points), app.default_level(p.points)),
      reached.level), p.points
  FROM pts p LEFT JOIN reached ON reached.id = p.id;
END; $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.portal_member_levels(uuid, uuid[]) FROM public, anon, authenticated;--> statement-breakpoint

-- One level as one member sees it: how it unlocks, their steps and what's done (with where to go for each), the paid
-- tier it needs and its way in (that programme's Upgrade page, else its product), and whether they've met it. Internal.
CREATE FUNCTION app.member_level_card(p_sub_account_id uuid, p_portal uuid, p_contact uuid, p_level int)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT to_jsonb(x) || jsonb_build_object('met', x.points_ok AND x.steps_ok AND coalesce((x.tier ->> 'held')::boolean, true))
  FROM (
    SELECT l.level, l.name, l.icon, l.badge, l.badge_image_url, l.description, l.reward, l.min_points, l.unlock_mode,
      (l.unlock_mode = 'steps' OR pts.total >= l.min_points) AS points_ok,
      CASE WHEN l.unlock_mode = 'steps' THEN 0 ELSE greatest(l.min_points - pts.total, 0) END AS points_left,
      (l.unlock_mode = 'points' OR (st.n > 0 AND st.n = st.done)) AS steps_ok,
      coalesce(st.steps, '[]'::jsonb) AS steps,
      (SELECT jsonb_build_object('id', t.id, 'name', t.name, 'color', t.badge_color, 'held', app.holds_tier(p_portal, p_contact, t.id),
          'group_id', (SELECT cm.id FROM public.community_tier_groups g JOIN public.communities cm ON cm.id = g.community_id
              JOIN public.community_tiers gt ON gt.id = g.tier_id
            WHERE cm.portal_id = p_portal AND cm.kind = 'group' AND cm.status = 'published' AND gt.rank <= t.rank
              AND (app.student_upgrade_page(p_sub_account_id, p_contact, cm.id) ->> 'access') = 'false'
            ORDER BY gt.rank DESC, cm.position, cm.created_at LIMIT 1),
          'product_id', (SELECT p.id FROM public.product_tier_access pta JOIN public.community_tiers pt ON pt.id = pta.tier_id
              JOIN public.products p ON p.id = pta.product_id AND p.status = 'active'
            WHERE pt.portal_id = p_portal AND pt.rank >= t.rank
              AND EXISTS (SELECT 1 FROM public.payment_accounts pa WHERE pa.sub_account_id = p.sub_account_id AND pa.provider = p.provider)
            ORDER BY pt.rank, p.amount, p.name LIMIT 1))
        FROM public.community_tiers t WHERE t.id = l.required_tier_id) AS tier
    FROM app.portal_level_info(p_portal) l
    CROSS JOIN LATERAL (SELECT coalesce((SELECT t.points FROM public.community_points_totals t WHERE t.portal_id = p_portal AND t.contact_id = p_contact), 0) AS total) pts
    LEFT JOIN LATERAL (
      SELECT count(*) AS n, count(*) FILTER (WHERE s.done) AS done,
        jsonb_agg(jsonb_build_object('kind', s.kind, 'config', s.config, 'label', s.label, 'done', s.done) || coalesce(s.target, '{}'::jsonb) ORDER BY s.position, s.created_at) AS steps
      FROM (
        SELECT r.*, app.level_requirement_met(p_portal, p_contact, r.kind, r.config) AS done,
          CASE r.kind
            WHEN 'module_completed' THEN (SELECT jsonb_build_object('name', m.title, 'course_id', m.course_id, 'lesson_id',
                (SELECT cl.id FROM public.course_lessons cl WHERE cl.module_id = m.id
                  AND NOT EXISTS (SELECT 1 FROM public.lesson_progress lp JOIN public.course_enrollments e ON e.id = lp.enrollment_id WHERE e.contact_id = p_contact AND lp.lesson_id = cl.id)
                  ORDER BY cl.position, cl.created_at LIMIT 1))
              FROM public.course_modules m JOIN public.courses c ON c.id = m.course_id AND c.portal_id = p_portal WHERE m.id::text = r.config ->> 'module_id')
            WHEN 'course_completed' THEN (SELECT jsonb_build_object('name', c.title, 'course_id', c.id) FROM public.courses c WHERE c.portal_id = p_portal AND c.id::text = r.config ->> 'course_id')
            WHEN 'lesson_completed' THEN (SELECT jsonb_build_object('name', cl.title, 'course_id', cl.course_id, 'lesson_id', cl.id)
              FROM public.course_lessons cl JOIN public.courses c ON c.id = cl.course_id AND c.portal_id = p_portal WHERE cl.id::text = r.config ->> 'lesson_id')
            WHEN 'channel_post_count' THEN (SELECT jsonb_build_object('name', ch.name, 'channel_id', ch.id, 'community_id', cm.id, 'general', cm.kind = 'general')
              FROM public.community_channels ch JOIN public.communities cm ON cm.id = ch.community_id AND cm.portal_id = p_portal WHERE ch.id::text = r.config ->> 'channel_id')
            WHEN 'challenge_completed' THEN (SELECT jsonb_build_object('name', ch.title, 'challenge_id', ch.id)
              FROM public.community_challenges ch WHERE ch.portal_id = p_portal AND ch.id::text = r.config ->> 'challenge_id')
            WHEN 'custom_action' THEN (SELECT jsonb_build_object('name', a.label) FROM public.community_custom_point_actions a
              WHERE a.portal_id = p_portal AND a.action_key = r.config ->> 'action_key')
            WHEN 'app_event' THEN (SELECT jsonb_build_object('name', a.name, 'app_slug', a.slug) FROM public.community_apps a
              WHERE a.portal_id = p_portal AND a.status = 'published' AND (a.id::text = r.config ->> 'app_id' OR (NOT r.config ? 'app_id' AND r.config ->> 'event_key' = ANY (a.allowed_events)))
              ORDER BY a.created_at LIMIT 1)
          END AS target
        FROM public.community_level_requirements r WHERE r.level_id = l.id AND l.unlock_mode <> 'points'
      ) s
    ) st ON true
    WHERE l.level = p_level) x;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.member_level_card(uuid, uuid, uuid, int) FROM public, anon, authenticated;--> statement-breakpoint

-- ── The portal ──────────────────────────────────────────────────────────────────────────────────────────────────
-- What every portal page needs to draw a level (names, icons, badges) and the feed's right rail setting.
CREATE FUNCTION app.portal_level_looks(p_sub_account_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'levels', coalesce((SELECT jsonb_agg(jsonb_build_object('level', l.level, 'name', l.name, 'icon', l.icon, 'badge', l.badge, 'badge_image_url', l.badge_image_url) ORDER BY l.level)
      FROM app.portal_level_info(app.portal_or_first(p_sub_account_id)) l), '[]'::jsonb),
    'rail', (SELECT s.widgets -> 'rail' FROM public.community_engagement_settings s
      WHERE s.portal_id = app.portal_or_first(p_sub_account_id) AND s.sub_account_id = p_sub_account_id));
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.portal_level_looks(uuid) FROM public, anon, authenticated;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.portal_level_looks(uuid) TO app_service;--> statement-breakpoint

-- The levels of the people on a page ({ contact: level }), for the badge beside their names; the team has none.
CREATE FUNCTION app.student_member_levels(p_sub_account_id uuid, p_contact_ids uuid[])
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_object_agg(x.contact_id, x.level), '{}'::jsonb)
  FROM app.portal_member_levels(app.portal_or_first(p_sub_account_id),
    ARRAY(SELECT c.id FROM public.contacts c WHERE c.id = ANY (p_contact_ids[1:500]) AND c.sub_account_id = p_sub_account_id AND c.team_user_id IS NULL)) x;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_member_levels(uuid, uuid[]) FROM public, anon, authenticated;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_member_levels(uuid, uuid[]) TO app_service;--> statement-breakpoint

-- The same for the team's own leaderboard (RLS can't work out steps and tiers): Community in the account needed.
CREATE FUNCTION app.team_member_levels(p_sub_account_id uuid, p_portal uuid, p_contact_ids uuid[])
RETURNS TABLE(contact_id uuid, level int) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
BEGIN
  IF auth.uid() IS NULL OR NOT app.has_module(p_sub_account_id, 'community')
     OR NOT EXISTS (SELECT 1 FROM public.portals p WHERE p.id = p_portal AND p.sub_account_id = p_sub_account_id) THEN
    RAISE EXCEPTION 'You need Community in this account to see its levels.' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT x.contact_id, x.level FROM app.portal_member_levels(p_portal,
    ARRAY(SELECT c.id FROM public.contacts c WHERE c.id = ANY (p_contact_ids[1:500]) AND c.sub_account_id = p_sub_account_id)) x;
END; $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.team_member_levels(uuid, uuid, uuid[]) FROM public, anon;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.team_member_levels(uuid, uuid, uuid[]) TO authenticated;--> statement-breakpoint

-- Every level for the Leaderboard page: its card for this member, how many are on it now and the first five (by
-- points; hidden names stay "Anonymous"; the team never counts).
CREATE FUNCTION app.student_level_board(p_sub_account_id uuid, p_contact_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_portal uuid := app.portal_or_first(p_sub_account_id); v_level int; v jsonb;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN NULL; END IF;
  v_level := app.member_level(v_portal, p_contact_id);
  WITH lv AS MATERIALIZED (SELECT x.* FROM app.portal_member_levels(v_portal,
      ARRAY(SELECT pm.contact_id FROM app.portal_members(p_sub_account_id) pm JOIN public.contacts c ON c.id = pm.contact_id AND c.team_user_id IS NULL)) x),
  ordered AS (SELECT lv.*, row_number() OVER (PARTITION BY lv.level ORDER BY lv.points DESC, lv.contact_id) AS n FROM lv),
  top AS (SELECT o.*, (o.contact_id <> p_contact_id AND EXISTS (SELECT 1 FROM public.community_leaderboard_prefs b
      WHERE b.portal_id = v_portal AND b.contact_id = o.contact_id AND b.hide_name)) AS hidden FROM ordered o WHERE o.n <= 5)
  SELECT jsonb_build_object(
    'level', v_level,
    'members', (SELECT count(*) FROM lv),
    'any_points', EXISTS (SELECT 1 FROM lv WHERE lv.points > 0),
    'levels', (SELECT jsonb_agg(card.c || jsonb_build_object(
        'state', CASE WHEN i.level = v_level THEN 'current' WHEN i.level < v_level AND (card.c ->> 'steps_ok')::boolean AND coalesce((card.c -> 'tier' ->> 'held')::boolean, true) THEN 'finished' ELSE 'locked' END,
        'members', (SELECT count(*) FROM lv WHERE lv.level = i.level),
        'top', coalesce((SELECT jsonb_agg(jsonb_build_object(
            'contact_id', CASE WHEN t.hidden THEN NULL ELSE t.contact_id END, 'name', CASE WHEN t.hidden THEN 'Anonymous' ELSE app.member_display_name(t.contact_id) END,
            'hidden', t.hidden, 'points', t.points, 'me', t.contact_id = p_contact_id,
            'avatar_url', CASE WHEN t.hidden THEN NULL ELSE (SELECT mp.avatar_url FROM public.member_profiles mp WHERE mp.contact_id = t.contact_id) END) ORDER BY t.n)
          FROM top t WHERE t.level = i.level), '[]'::jsonb)) ORDER BY i.level)
      FROM app.portal_level_info(v_portal) i
      CROSS JOIN LATERAL (SELECT app.member_level_card(p_sub_account_id, v_portal, p_contact_id, i.level) AS c) card)
  ) INTO v;
  RETURN v;
END; $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_level_board(uuid, uuid) FROM public, anon, authenticated;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_level_board(uuid, uuid) TO app_service;--> statement-breakpoint

-- What the board can be narrowed to: the member's own groups, the portal's tiers, badges and teams. Internal.
CREATE FUNCTION app.board_filters(p_sub_account_id uuid, p_contact_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'groups', coalesce((SELECT jsonb_agg(jsonb_build_object('id', cm.id, 'name', cm.name) ORDER BY cm.position, cm.created_at)
      FROM public.communities cm WHERE cm.portal_id = v.portal AND cm.kind = 'group' AND cm.status = 'published'
        AND app.community_is_member(p_sub_account_id, p_contact_id, cm.id)), '[]'::jsonb),
    'tiers', coalesce((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name) ORDER BY t.rank) FROM public.community_tiers t WHERE t.portal_id = v.portal), '[]'::jsonb),
    'badges', coalesce((SELECT jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name) ORDER BY b.position, b.created_at)
      FROM public.community_badges b WHERE b.portal_id = v.portal AND b.enabled), '[]'::jsonb),
    'teams', coalesce((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'color', t.color) ORDER BY t.name)
      FROM public.community_teams t WHERE t.portal_id = v.portal), '[]'::jsonb))
  FROM (SELECT app.portal_or_first(p_sub_account_id) AS portal) v;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.board_filters(uuid, uuid) FROM public, anon, authenticated;--> statement-breakpoint

-- The full member list: everyone in the portal (or its group, tier, badge or team), ranked by the period's points, then
-- those without points yet; searched by name and read a page at a time. Ranks are the whole list's, whatever the search,
-- and `me` always has the member's own rank and place. Members who hide their name can't be searched for and show
-- only once they rank.
CREATE FUNCTION app.student_board_page(p_sub_account_id uuid, p_contact_id uuid, p_period text, p_filter text, p_filter_id uuid, p_q text, p_limit int, p_offset int)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_portal uuid := app.portal_or_first(p_sub_account_id);
  v_period text := CASE WHEN p_period IN ('week', 'month') THEN p_period ELSE 'all' END;
  v_since date := app.board_since(p_sub_account_id, v_period);
  v_q text := lower(left(nullif(trim(coalesce(p_q, '')), ''), 60));
  v_limit int := least(greatest(coalesce(p_limit, 25), 5), 100);
  v_offset int := greatest(coalesce(p_offset, 0), 0);
  v jsonb;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN NULL; END IF;
  WITH base AS (SELECT c.id AS contact_id, lower(coalesce(nullif(trim(c.first_name), ''), '~')) AS sort_name
                FROM app.portal_members(p_sub_account_id) pm JOIN public.contacts c ON c.id = pm.contact_id AND c.team_user_id IS NULL),
  m AS (
    SELECT b.* FROM base b
    WHERE CASE p_filter
      WHEN 'group' THEN app.community_is_member(p_sub_account_id, b.contact_id, p_filter_id)
      WHEN 'tier' THEN app.member_tier(v_portal, b.contact_id) = p_filter_id
      WHEN 'badge' THEN EXISTS (SELECT 1 FROM public.community_member_badges mb WHERE mb.badge_id = p_filter_id AND mb.contact_id = b.contact_id)
      WHEN 'team' THEN EXISTS (SELECT 1 FROM public.community_team_members tm WHERE tm.portal_id = v_portal AND tm.team_id = p_filter_id AND tm.contact_id = b.contact_id)
      ELSE true END),
  pts AS (SELECT m.contact_id, m.sort_name, greatest(coalesce(p.points, 0), 0) AS pts,
      (m.contact_id <> p_contact_id AND b.contact_id IS NOT NULL) AS hidden
    FROM m LEFT JOIN app.board_points(v_portal, v_since) p ON p.contact_id = m.contact_id
    LEFT JOIN public.community_leaderboard_prefs b ON b.portal_id = v_portal AND b.contact_id = m.contact_id AND b.hide_name),
  ranked AS MATERIALIZED (SELECT p.*, CASE WHEN p.pts > 0 THEN rank() OVER (ORDER BY p.pts DESC) END AS rk,
      row_number() OVER (ORDER BY p.pts DESC, CASE WHEN p.pts > 0 THEN '' ELSE p.sort_name END, p.contact_id) AS pos
    FROM pts p WHERE p.pts > 0 OR NOT p.hidden),
  found AS MATERIALIZED (SELECT r.* FROM ranked r WHERE v_q IS NULL OR (NOT r.hidden AND
    (position(v_q IN lower(app.member_display_name(r.contact_id))) > 0 OR position(v_q IN lower(app.member_full_name(r.contact_id))) > 0))),
  page AS MATERIALIZED (SELECT f.* FROM found f ORDER BY f.pos LIMIT v_limit OFFSET v_offset),
  lv AS MATERIALIZED (SELECT x.* FROM app.portal_member_levels(v_portal, ARRAY(SELECT p.contact_id FROM page p) || p_contact_id) x)
  SELECT jsonb_build_object(
    'period', v_period, 'since', v_since, 'filter', p_filter, 'filter_id', p_filter_id, 'q', v_q, 'limit', v_limit, 'offset', v_offset,
    'members', (SELECT count(*) FROM m), 'ranked', (SELECT count(*) FROM ranked r WHERE r.pts > 0), 'total', (SELECT count(*) FROM found),
    'rows', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'contact_id', CASE WHEN x.hidden THEN NULL ELSE x.contact_id END, 'name', CASE WHEN x.hidden THEN 'Anonymous' ELSE app.member_display_name(x.contact_id) END,
        'hidden', x.hidden, 'points', x.pts, 'rank', x.rk, 'me', x.contact_id = p_contact_id, 'level', coalesce(lv.level, 1),
        'avatar_url', CASE WHEN x.hidden THEN NULL ELSE (SELECT mp.avatar_url FROM public.member_profiles mp WHERE mp.contact_id = x.contact_id) END) ORDER BY x.pos)
      FROM page x LEFT JOIN lv ON lv.contact_id = x.contact_id), '[]'::jsonb),
    'me', jsonb_build_object(
      'name', app.member_display_name(p_contact_id),
      'points', greatest(coalesce((SELECT p.points FROM app.board_points(v_portal, v_since) p WHERE p.contact_id = p_contact_id), 0), 0),
      'rank', (SELECT r.rk FROM ranked r WHERE r.contact_id = p_contact_id), 'position', (SELECT r.pos FROM ranked r WHERE r.contact_id = p_contact_id),
      'in_board', EXISTS (SELECT 1 FROM m WHERE m.contact_id = p_contact_id),
      'total', coalesce((SELECT lv.points FROM lv WHERE lv.contact_id = p_contact_id), 0),
      'level', coalesce((SELECT lv.level FROM lv WHERE lv.contact_id = p_contact_id), 1),
      'avatar_url', (SELECT mp.avatar_url FROM public.member_profiles mp WHERE mp.contact_id = p_contact_id),
      'hide_name', coalesce((SELECT b.hide_name FROM public.community_leaderboard_prefs b WHERE b.portal_id = v_portal AND b.contact_id = p_contact_id), false)),
    'filters', app.board_filters(p_sub_account_id, p_contact_id)
  ) INTO v;
  RETURN v;
END; $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_board_page(uuid, uuid, text, text, uuid, text, int, int) FROM public, anon, authenticated;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_board_page(uuid, uuid, text, text, uuid, text, int, int) TO app_service;--> statement-breakpoint

-- ── Replaced (same signatures and grants) ─────────────────────────────────────────────────────────────────────
-- app.student_leaderboard: real levels, and members' photos.
CREATE OR REPLACE FUNCTION app.student_leaderboard(p_sub_account_id uuid, p_contact_id uuid, p_period text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  lv AS MATERIALIZED (SELECT x.contact_id, x.level FROM app.portal_member_levels(v_portal, ARRAY(SELECT m.contact_id FROM m) || p_contact_id) x),
  mine AS (SELECT coalesce((SELECT t.points FROM public.community_points_totals t WHERE t.portal_id = v_portal AND t.contact_id = p_contact_id), 0) AS total,
                  coalesce((SELECT p.points FROM app.board_points(v_portal, v_since) p WHERE p.contact_id = p_contact_id), 0) AS pts)
  SELECT jsonb_build_object(
    'period', CASE WHEN p_period IN ('7d', '30d') THEN p_period ELSE 'all' END,
    'members', (SELECT count(*) FROM m),
    'top', coalesce((SELECT jsonb_agg(jsonb_build_object('contact_id', CASE WHEN t.hidden THEN NULL ELSE t.contact_id END,
        'name', app.board_name(v_portal, t.contact_id, p_contact_id), 'points', t.pts,
        'level', (SELECT lv.level FROM lv WHERE lv.contact_id = t.contact_id), 'rank', t.rk, 'me', t.contact_id = p_contact_id,
        'avatar_url', CASE WHEN t.hidden THEN NULL ELSE (SELECT mp.avatar_url FROM public.member_profiles mp WHERE mp.contact_id = t.contact_id) END) ORDER BY t.rk, t.contact_id)
      FROM (SELECT r.*, (r.contact_id <> p_contact_id AND EXISTS (SELECT 1 FROM public.community_leaderboard_prefs b
                WHERE b.portal_id = v_portal AND b.contact_id = r.contact_id AND b.hide_name)) AS hidden
            FROM ranked r WHERE r.pts > 0 ORDER BY r.pts DESC, r.contact_id LIMIT 20) t), '[]'::jsonb),
    'me', (SELECT jsonb_build_object('points', mine.total, 'level', (SELECT lv.level FROM lv WHERE lv.contact_id = p_contact_id), 'period_points', mine.pts,
        'rank', CASE WHEN r.pts > 0 THEN r.rk END) FROM mine LEFT JOIN ranked r ON r.contact_id = p_contact_id),
    'levels', (SELECT jsonb_agg(jsonb_build_object('level', l.level, 'members', (SELECT count(*) FROM m JOIN lv ON lv.contact_id = m.contact_id WHERE lv.level = l.level)) ORDER BY l.level)
      FROM app.portal_levels(v_portal) l)
  ) INTO v;
  RETURN v;
END; $function$;--> statement-breakpoint

-- app.student_board: real levels.
CREATE OR REPLACE FUNCTION app.student_board(p_sub_account_id uuid, p_contact_id uuid, p_period text, p_filter text, p_filter_id uuid, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  totals AS (SELECT t.contact_id, t.points FROM public.community_points_totals t WHERE t.portal_id = v_portal),
  lv AS MATERIALIZED (SELECT x.contact_id, x.level FROM app.portal_member_levels(v_portal, ARRAY(SELECT m.contact_id FROM m) || p_contact_id) x)
  SELECT jsonb_build_object(
    'period', v_period, 'since', v_since, 'filter', p_filter, 'filter_id', p_filter_id,
    'members', (SELECT count(*) FROM m),
    'ranked', (SELECT count(*) FROM ranked),
    'rows', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'contact_id', CASE WHEN x.hidden THEN NULL ELSE x.contact_id END, 'name', CASE WHEN x.hidden THEN 'Anonymous' ELSE app.member_display_name(x.contact_id) END,
        'hidden', x.hidden, 'points', x.pts, 'rank', x.rk, 'me', x.contact_id = p_contact_id,
        'level', (SELECT lv.level FROM lv WHERE lv.contact_id = x.contact_id),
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
      'level', (SELECT lv.level FROM lv WHERE lv.contact_id = p_contact_id),
      'hide_name', coalesce((SELECT b.hide_name FROM public.community_leaderboard_prefs b WHERE b.portal_id = v_portal AND b.contact_id = p_contact_id), false)),
    'levels', (SELECT jsonb_agg(jsonb_build_object('level', l.level, 'name', l.name, 'icon', l.icon, 'min_points', l.min_points,
        'members', (SELECT count(*) FROM m JOIN lv ON lv.contact_id = m.contact_id WHERE lv.level = l.level))
        ORDER BY l.level) FROM app.portal_levels(v_portal) l),
    'filters', app.board_filters(p_sub_account_id, p_contact_id)
  ) INTO v;
  RETURN v;
END; $function$;--> statement-breakpoint

-- app.member_directory: real levels for the page's members.
CREATE OR REPLACE FUNCTION app.member_directory(p_sub_account_id uuid, p_viewer uuid, p_q text, p_filter text, p_sort text, p_limit integer, p_offset integer, p_only uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_q text := lower(left(nullif(trim(coalesce(p_q, '')), ''), 60));
  v_filter text := CASE WHEN p_filter IN ('team', 'admins') THEN 'admins' WHEN p_filter = 'online' THEN 'online' ELSE 'all' END;
  v_sort text := CASE WHEN p_sort IN ('newest', 'name') THEN p_sort ELSE 'recent' END;
  v_limit int := least(greatest(coalesce(p_limit, 30), 1), 100);
  v_offset int := greatest(coalesce(p_offset, 0), 0);
  v_online timestamptz := now() - interval '5 minutes';
  v jsonb;
BEGIN
  WITH d AS (
    SELECT x.*, (x.team OR x.role IN ('owner', 'admin', 'moderator')) AS staff, coalesce(x.last_active > v_online, false) AS online,
      mp.headline, app.member_links(mp.links, mp.link) AS links
    FROM app.portal_directory(p_sub_account_id) x
    LEFT JOIN public.member_profiles mp ON mp.contact_id = x.contact_id
    WHERE p_only IS NULL OR x.contact_id = p_only
  ), f AS (
    SELECT d.*, row_number() OVER (ORDER BY
        CASE WHEN v_sort = 'name' THEN lower(d.name) END,
        CASE WHEN v_sort = 'newest' THEN d.joined_at END DESC NULLS LAST,
        CASE WHEN v_sort = 'recent' THEN d.last_active END DESC NULLS LAST,
        d.joined_at DESC NULLS LAST, lower(d.name), d.contact_id) AS rn
    FROM d
    WHERE (v_filter <> 'admins' OR d.staff) AND (v_filter <> 'online' OR d.online)
      AND (v_q IS NULL OR position(v_q IN lower(d.name)) > 0 OR position(v_q IN d.handle) > 0
        OR position(v_q IN lower(coalesce(d.location, ''))) > 0 OR position(v_q IN lower(coalesce(d.headline, ''))) > 0)
  ), lv AS MATERIALIZED (
    SELECT x.contact_id, x.level FROM app.portal_member_levels(app.portal_or_first(p_sub_account_id),
      ARRAY(SELECT f.contact_id FROM f WHERE f.rn > v_offset AND f.rn <= v_offset + v_limit)) x
  )
  SELECT jsonb_build_object(
    'filter', v_filter, 'sort', v_sort, 'offset', v_offset, 'limit', v_limit,
    'community', (SELECT jsonb_build_object('id', c.id, 'name', c.name, 'description', c.description, 'cover_image_url', c.cover_image_url)
      FROM public.communities c WHERE c.sub_account_id = p_sub_account_id AND c.portal_id = app.portal_or_first(p_sub_account_id) AND c.kind = 'general'),
    'counts', (SELECT jsonb_build_object('members', count(*), 'admins', count(*) FILTER (WHERE d.staff), 'team', count(*) FILTER (WHERE d.staff),
      'online', count(*) FILTER (WHERE d.online)) FROM d),
    'total', (SELECT count(*) FROM f),
    'members', coalesce((SELECT jsonb_agg(jsonb_build_object('contact_id', f.contact_id, 'name', f.name, 'handle', f.handle,
        'role', f.role, 'team', f.team, 'points', f.points, 'level', coalesce(lv.level, 1), 'headline', f.headline,
        'bio', f.bio, 'link', f.link, 'links', f.links, 'location', f.location, 'avatar_url', f.avatar_url,
        'joined_at', f.joined_at, 'last_active', f.last_active, 'online', f.online,
        'me', p_viewer IS NOT NULL AND f.contact_id = p_viewer) ORDER BY f.rn)
      FROM f LEFT JOIN lv ON lv.contact_id = f.contact_id WHERE f.rn > v_offset AND f.rn <= v_offset + v_limit), '[]'::jsonb)
  ) INTO v;
  RETURN v;
END; $function$;--> statement-breakpoint

-- app.student_members and app.student_profile: real levels.
CREATE OR REPLACE FUNCTION app.student_members(p_sub_account_id uuid, p_contact_id uuid, p_q text, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v jsonb; v_q text := lower(nullif(trim(coalesce(p_q, '')), ''));
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN NULL; END IF;
  WITH m AS (
    SELECT pm.contact_id, pm.team, app.member_display_name(pm.contact_id) AS name, coalesce(p.points, 0) AS pts
    FROM app.portal_people(p_sub_account_id) pm LEFT JOIN app.community_points(p_sub_account_id, '-infinity') p ON p.contact_id = pm.contact_id
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM m),
    'members', coalesce((SELECT jsonb_agg(jsonb_build_object('contact_id', x.contact_id, 'name', x.name, 'points', x.pts, 'level', app.member_level(app.portal_or_first(p_sub_account_id), x.contact_id),
        'bio', x.bio, 'link', x.link, 'joined_at', x.joined_at, 'me', x.contact_id = p_contact_id, 'team', x.team) ORDER BY x.pts DESC, x.name)
      FROM (SELECT m.*, mp.bio, mp.link,
          least((SELECT min(e.enrolled_at) FROM public.course_enrollments e WHERE e.contact_id = m.contact_id AND e.status = 'active'),
                (SELECT min(cm.joined_at) FROM public.community_members cm WHERE cm.contact_id = m.contact_id AND cm.status = 'active')) AS joined_at
        FROM m LEFT JOIN public.member_profiles mp ON mp.contact_id = m.contact_id
        WHERE v_q IS NULL OR position(v_q IN lower(m.name)) > 0
        ORDER BY m.pts DESC, m.name LIMIT least(greatest(coalesce(p_limit, 60), 1), 200)) x), '[]'::jsonb)
  ) INTO v;
  RETURN v;
END; $function$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.student_profile(p_sub_account_id uuid, p_contact_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT CASE WHEN NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN NULL ELSE (
    SELECT jsonb_build_object('name', app.member_display_name(p_contact_id), 'full_name', app.member_full_name(p_contact_id),
      'headline', mp.headline, 'bio', mp.bio, 'link', mp.link, 'links', app.member_links(mp.links, mp.link),
      'location', mp.location, 'avatar_url', mp.avatar_url,
      'notify_replies', coalesce(mp.notify_replies, true), 'notify_announcements', coalesce(mp.notify_announcements, true),
      'notify_unlocks', coalesce(mp.notify_unlocks, true),
      'points', pts.points, 'level', app.member_level(app.portal_or_first(p_sub_account_id), p_contact_id))
    FROM (SELECT coalesce((SELECT p.points FROM app.community_points(p_sub_account_id, '-infinity') p WHERE p.contact_id = p_contact_id), 0) AS points) pts
    LEFT JOIN public.member_profiles mp ON mp.contact_id = p_contact_id AND mp.sub_account_id = p_sub_account_id) END;
$function$;--> statement-breakpoint

-- app.student_engagement: the real next level (steps and paid levels too), and the level's badge.
CREATE OR REPLACE FUNCTION app.student_engagement(p_sub_account_id uuid, p_contact_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    -- The very next level, however it unlocks; `at` stays the points it needs (never below what they have, so a level by steps
    -- alone reads as no points to go).
    'next_level', (SELECT app.member_level_card(p_sub_account_id, v_portal, p_contact_id, n.level) || jsonb_build_object('at', greatest(n.min_points, v_total))
                   FROM app.portal_level_info(v_portal) n WHERE n.level > v_level ORDER BY n.level LIMIT 1),
    'level_badge', (SELECT l.badge FROM app.portal_level_info(v_portal) l WHERE l.level = v_level),
    'level_badge_image_url', (SELECT l.badge_image_url FROM app.portal_level_info(v_portal) l WHERE l.level = v_level),
    'levels_total', (SELECT count(*) FROM app.portal_levels(v_portal)),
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
      'level', CASE WHEN v_level > v_seen THEN (SELECT jsonb_build_object('level', l.level, 'name', l.name, 'icon', l.icon, 'badge', l.badge,
          'badge_image_url', l.badge_image_url, 'reward', l.reward) FROM app.portal_level_info(v_portal) l WHERE l.level = v_level) END,
      'badges', coalesce((SELECT jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'description', b.description, 'icon', b.icon, 'color', b.color,
          'image_url', b.image_url) ORDER BY mb.created_at)
        FROM public.community_member_badges mb JOIN public.community_badges b ON b.id = mb.badge_id
        WHERE mb.portal_id = v_portal AND mb.contact_id = p_contact_id AND mb.seen_at IS NULL), '[]'::jsonb)));
END; $function$;
