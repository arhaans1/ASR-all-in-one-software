-- Community QA fixes (18 Dec). Functions only, same signatures; nothing is dropped and no data changes.

-- Bug 4: the default nine levels are named in the portal as on the Engagement page (DEFAULT_LEVEL_NAMES in
-- packages/core/src/community-points.ts), not "Level N".
CREATE OR REPLACE FUNCTION app.portal_levels(p_portal uuid) RETURNS TABLE (level int, name text, icon text, min_points int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT l.level, l.name, l.icon, l.min_points FROM public.community_levels l WHERE l.portal_id = p_portal
  UNION ALL
  SELECT d.level::int, (ARRAY['Newcomer', 'Explorer', 'Contributor', 'Regular', 'Insider', 'Expert', 'Mentor', 'Champion', 'Legend'])[d.level], NULL, d.min_points
  FROM unnest(ARRAY[0, 5, 20, 65, 155, 515, 2015, 8015, 33015]) WITH ORDINALITY AS d(min_points, level)
  WHERE NOT EXISTS (SELECT 1 FROM public.community_levels l WHERE l.portal_id = p_portal)
  ORDER BY 1;
$$;
--> statement-breakpoint

-- Bug 3: portal search finds members by their full name, as the Members tab shows it ("Reviewer" finds "Google
-- Reviewer", and you find yourself), and lists them by it. Otherwise as in 1445.
CREATE OR REPLACE FUNCTION app.student_search_v2(p_sub_account_id uuid, p_contact_id uuid, p_q text, p_filters jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_q text := left(lower(trim(coalesce(p_q, ''))), 100); v_like text;
  v_kind text := CASE WHEN p_filters ->> 'kind' IN ('posts', 'comments', 'members', 'courses', 'events', 'tags') THEN p_filters ->> 'kind' ELSE 'all' END;
  v_community uuid; v_tag text := nullif(left(coalesce(p_filters ->> 'tag', ''), 40), ''); v_lim int;
BEGIN
  IF (char_length(v_q) < 2 AND v_tag IS NULL) OR NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN NULL; END IF;
  BEGIN v_community := nullif(p_filters ->> 'community_id', '')::uuid; EXCEPTION WHEN others THEN v_community := NULL; END;
  v_lim := CASE WHEN v_kind = 'all' THEN 10 ELSE 30 END;
  v_like := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  RETURN jsonb_build_object(
    'kind', v_kind,
    'posts', CASE WHEN v_kind IN ('all', 'posts') THEN coalesce((SELECT jsonb_agg(x.j ORDER BY x.created_at DESC) FROM (
      SELECT p.created_at, jsonb_build_object('id', p.id, 'community_id', p.community_id, 'community', c.name, 'title', p.title,
        'body', left(p.body, 300), 'author', app.community_author(p.author_contact_id, p.author_user_id), 'created_at', p.created_at,
        'comment_count', p.comment_count, 'like_count', p.like_count,
        'tags', coalesce((SELECT jsonb_agg(jsonb_build_object('name', t.name, 'slug', t.slug, 'color', t.color) ORDER BY t.position)
          FROM public.community_post_tags pt JOIN public.community_tags t ON t.id = pt.tag_id WHERE pt.post_id = p.id), '[]'::jsonb)) AS j
      FROM public.community_posts p JOIN public.communities c ON c.id = p.community_id
      WHERE p.sub_account_id = p_sub_account_id
        AND (char_length(v_q) < 2 OR lower(coalesce(p.title, '')) LIKE v_like OR lower(p.body) LIKE v_like)
        AND (v_community IS NULL OR p.community_id = v_community)
        AND (v_tag IS NULL OR EXISTS (SELECT 1 FROM public.community_post_tags pt JOIN public.community_tags t ON t.id = pt.tag_id WHERE pt.post_id = p.id AND t.slug = v_tag))
        AND app.community_post_visible(p_sub_account_id, p_contact_id, p.id)
      ORDER BY p.created_at DESC LIMIT v_lim) x), '[]'::jsonb) ELSE '[]'::jsonb END,
    'comments', CASE WHEN v_kind IN ('all', 'comments') AND char_length(v_q) >= 2 THEN coalesce((SELECT jsonb_agg(x.j ORDER BY x.created_at DESC) FROM (
      SELECT cc.created_at, jsonb_build_object('id', cc.id, 'post_id', p.id, 'community_id', p.community_id, 'post', coalesce(p.title, left(p.body, 80)),
        'body', left(cc.body, 300), 'author', app.community_author(cc.author_contact_id, cc.author_user_id), 'created_at', cc.created_at) AS j
      FROM public.community_comments cc JOIN public.community_posts p ON p.id = cc.post_id
      WHERE cc.sub_account_id = p_sub_account_id AND lower(cc.body) LIKE v_like
        AND (v_community IS NULL OR p.community_id = v_community)
        AND (v_tag IS NULL OR EXISTS (SELECT 1 FROM public.community_post_tags pt JOIN public.community_tags t ON t.id = pt.tag_id WHERE pt.post_id = p.id AND t.slug = v_tag))
        AND app.community_post_visible(p_sub_account_id, p_contact_id, p.id)
        AND (NOT EXISTS (SELECT 1 FROM public.community_moderation_hides h WHERE h.comment_id = cc.id)
          OR app.community_moderator_role(p_sub_account_id, p_contact_id, p.community_id) IS NOT NULL)
      ORDER BY cc.created_at DESC LIMIT v_lim) x), '[]'::jsonb) ELSE '[]'::jsonb END,
    'members', CASE WHEN v_kind IN ('all', 'members') AND char_length(v_q) >= 2 AND v_community IS NULL AND v_tag IS NULL THEN
      coalesce((SELECT jsonb_agg(jsonb_build_object('contact_id', x.contact_id, 'name', x.name, 'team', x.team) ORDER BY x.name) FROM (
      SELECT pm.contact_id, app.member_full_name(pm.contact_id) AS name, pm.team
      FROM app.portal_people(p_sub_account_id) pm
      WHERE lower(app.member_full_name(pm.contact_id)) LIKE v_like OR lower(app.member_display_name(pm.contact_id)) LIKE v_like
      ORDER BY 2 LIMIT v_lim) x), '[]'::jsonb) ELSE '[]'::jsonb END,
    'courses', CASE WHEN v_kind IN ('all', 'courses') AND char_length(v_q) >= 2 AND v_community IS NULL AND v_tag IS NULL THEN
      coalesce((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'title', x.title, 'access', x.access) ORDER BY x.title) FROM (
      SELECT co.id, co.title, EXISTS (SELECT 1 FROM public.course_enrollments e WHERE e.course_id = co.id AND e.contact_id = p_contact_id AND e.status = 'active') AS access
      FROM public.courses co
      WHERE co.sub_account_id = p_sub_account_id AND co.status = 'published' AND app.in_portal(co.portal_id)
        AND (lower(co.title) LIKE v_like OR lower(coalesce(co.description, '')) LIKE v_like)
      ORDER BY co.title LIMIT v_lim) x), '[]'::jsonb) ELSE '[]'::jsonb END,
    'lessons', CASE WHEN v_kind IN ('all', 'courses') AND char_length(v_q) >= 2 AND v_community IS NULL AND v_tag IS NULL THEN
      coalesce((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'title', x.title, 'course_id', x.course_id, 'course', x.course) ORDER BY x.course, x.title) FROM (
      SELECT l.id, l.title, co.id AS course_id, co.title AS course
      FROM public.course_lessons l
      JOIN public.course_modules m ON m.id = l.module_id
      JOIN public.courses co ON co.id = m.course_id
      JOIN public.course_enrollments e ON e.course_id = co.id AND e.contact_id = p_contact_id AND e.status = 'active'
      WHERE co.sub_account_id = p_sub_account_id AND app.course_visible(co.status, e.source) AND app.in_portal(co.portal_id) AND lower(l.title) LIKE v_like
      ORDER BY co.title, l.title LIMIT v_lim) x), '[]'::jsonb) ELSE '[]'::jsonb END,
    'events', CASE WHEN v_kind IN ('all', 'events') AND char_length(v_q) >= 2 AND v_tag IS NULL THEN coalesce((SELECT jsonb_agg(x.j ORDER BY x.starts_at DESC) FROM (
      SELECT ev.starts_at, jsonb_build_object('id', ev.id, 'title', ev.title, 'community_id', cm.id, 'community', cm.name, 'starts_at', ev.starts_at,
        'repeat', ev.repeat, 'location', ev.location) AS j
      FROM public.community_events ev JOIN public.communities cm ON cm.id = ev.community_id
      WHERE ev.sub_account_id = p_sub_account_id AND (lower(ev.title) LIKE v_like OR lower(coalesce(ev.description, '')) LIKE v_like)
        AND (v_community IS NULL OR cm.id = v_community)
        AND app.community_is_member(p_sub_account_id, p_contact_id, cm.id)
      ORDER BY ev.starts_at DESC LIMIT v_lim) x), '[]'::jsonb) ELSE '[]'::jsonb END,
    'tags', CASE WHEN v_kind IN ('all', 'tags') AND char_length(v_q) >= 2 THEN coalesce((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'slug', t.slug, 'color', t.color) ORDER BY t.position, t.name)
      FROM public.community_tags t WHERE t.sub_account_id = p_sub_account_id AND app.in_portal(t.portal_id) AND (lower(t.name) LIKE v_like OR t.slug LIKE v_like)), '[]'::jsonb)
      ELSE '[]'::jsonb END);
END; $$;
--> statement-breakpoint

-- Bug 8: whether this profile earns points at all (team-only profiles don't). Otherwise as in 1451.
CREATE OR REPLACE FUNCTION app.student_engagement(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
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
    -- Team-only profiles never earn points (app.points_award): the panel says so instead of "your points start...".
    'earns', NOT EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = p_contact_id AND c.team_user_id IS NOT NULL AND c.source IS NOT DISTINCT FROM 'team'),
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

-- Bug 11: the portal's owners, moderators and the team post in "Team only" (Announcements) channels too, as
-- app.channel_can_post already says; members still can't. The feed's channels say so (can_post), and both ways of
-- posting accept it. Otherwise as in 1445 / 0938.
CREATE OR REPLACE FUNCTION app.community_feed_page_v2(p_sub_account_id uuid, p_contact_id uuid, p_community_id uuid, p_channel_id uuid,
  p_sort text, p_offset integer, p_limit integer, p_filters jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH o AS (
    SELECT CASE WHEN p_sort IN ('top', 'active') THEN p_sort ELSE 'new' END AS sort,
      least(greatest(coalesce(p_offset, 0), 0), 10000) AS off,
      least(greatest(coalesce(p_limit, 1), 1), 100) AS lim,
      nullif(left(coalesce(p_filters ->> 'tag', ''), 40), '') AS tag,
      CASE WHEN p_filters ->> 'type' IN ('text', 'image', 'video', 'poll', 'file') THEN p_filters ->> 'type' END AS kind,
      coalesce((p_filters ->> 'saved')::boolean, false) AS saved,
      app.community_moderator_role(p_sub_account_id, p_contact_id, p_community_id) IS NOT NULL AS is_mod
  ), ranked AS (
    SELECT p.id, p.created_at, k.active_at, row_number() OVER (ORDER BY k.pin DESC NULLS LAST, k.likes DESC NULLS LAST, k.comments DESC NULLS LAST,
      k.active_at DESC NULLS LAST, p.created_at DESC, p.id DESC) AS n
    FROM o, public.community_posts p
    CROSS JOIN LATERAL (SELECT CASE WHEN o.sort <> 'top' THEN p.pinned END AS pin,
      CASE WHEN o.sort = 'top' THEN p.like_count END AS likes,
      CASE WHEN o.sort = 'top' THEN p.comment_count END AS comments,
      CASE WHEN o.sort = 'active' THEN greatest(p.created_at, (SELECT max(c.created_at) FROM public.community_comments c WHERE c.post_id = p.id)) END AS active_at) k
    WHERE p.community_id = p_community_id AND (p_channel_id IS NULL OR p.channel_id = p_channel_id)
      AND (o.is_mod OR NOT EXISTS (SELECT 1 FROM public.community_moderation_hides h WHERE h.post_id = p.id))
      AND NOT EXISTS (SELECT 1 FROM public.community_hidden_posts hp WHERE hp.post_id = p.id AND hp.contact_id = p_contact_id)
      AND (o.tag IS NULL OR EXISTS (SELECT 1 FROM public.community_post_tags pt JOIN public.community_tags t ON t.id = pt.tag_id
                                    WHERE pt.post_id = p.id AND t.slug = o.tag))
      AND (NOT o.saved OR EXISTS (SELECT 1 FROM public.community_saved_posts s WHERE s.post_id = p.id AND s.contact_id = p_contact_id))
      AND (o.kind IS NULL
        OR (o.kind = 'poll' AND p.poll_options IS NOT NULL)
        OR (o.kind = 'image' AND (p.image_url IS NOT NULL OR EXISTS (SELECT 1 FROM public.community_post_media m WHERE m.post_id = p.id AND m.kind = 'image')))
        OR (o.kind = 'file' AND EXISTS (SELECT 1 FROM public.community_post_media m WHERE m.post_id = p.id AND m.kind <> 'image'))
        OR (o.kind = 'video' AND p.body ~* '(youtube\.com/|youtu\.be/|vimeo\.com/|loom\.com/|mediadelivery\.net/)')
        OR (o.kind = 'text' AND p.poll_options IS NULL AND p.image_url IS NULL
          AND NOT EXISTS (SELECT 1 FROM public.community_post_media m WHERE m.post_id = p.id)
          AND p.body !~* '(youtube\.com/|youtu\.be/|vimeo\.com/|loom\.com/|mediadelivery\.net/)'))
  ), page AS (
    SELECT r.*, r.n - o.off AS rn FROM ranked r, o WHERE r.n > o.off AND r.n <= o.off + o.lim + 1
  )
  SELECT CASE WHEN NOT app.community_is_member(p_sub_account_id, p_contact_id, p_community_id) THEN NULL ELSE jsonb_build_object(
    'community', (SELECT jsonb_build_object('id', id, 'name', name, 'description', description, 'cover_image_url', cover_image_url, 'icon_url', icon_url) FROM public.communities WHERE id = p_community_id),
    'channels', coalesce((SELECT jsonb_agg(jsonb_build_object('id', id, 'name', name, 'team_only', team_only, 'emoji', emoji,
        'icon', icon, 'description', description, 'posting_rule', posting_rule, 'read_only', read_only, 'read_only_note', read_only_note,
        'can_post', coalesce(app.channel_can_post(p_sub_account_id, p_contact_id, id), false)) ORDER BY position, created_at)
      FROM public.community_channels WHERE community_id = p_community_id), '[]'::jsonb),
    'pinned_post', (SELECT jsonb_build_object('id', p.id, 'channel_id', p.channel_id, 'title', p.title, 'body', left(p.body, 600), 'image_url', p.image_url,
        'created_at', p.created_at, 'author', app.community_author(p.author_contact_id, p.author_user_id))
      FROM public.community_channels ch JOIN public.community_posts p ON p.id = ch.pinned_post_id
      WHERE ch.id = p_channel_id AND ch.community_id = p_community_id
        AND (o.is_mod OR NOT EXISTS (SELECT 1 FROM public.community_moderation_hides h WHERE h.post_id = p.id))),
    'sort', o.sort,
    'offset', o.off,
    'filters', jsonb_strip_nulls(jsonb_build_object('tag', o.tag, 'type', o.kind, 'saved', CASE WHEN o.saved THEN true END)),
    'is_moderator', o.is_mod,
    'has_more', EXISTS (SELECT 1 FROM page WHERE page.rn > o.lim),
    'posts', coalesce((SELECT jsonb_agg(app.community_post_card(pg.id, p_contact_id) || jsonb_build_object('active_at', pg.active_at) ORDER BY pg.rn)
      FROM page pg WHERE pg.rn <= o.lim), '[]'::jsonb)) END
  FROM o;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.community_submit_rich_post(p_sub_account_id uuid, p_contact_id uuid, p_channel_id uuid, p_title text, p_body text, p_extras jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE ch record; v_id uuid; v_approval boolean; v_mod boolean; v_held boolean; e jsonb := coalesce(p_extras, '{}'::jsonb);
  v_first text; v_poll text[];
BEGIN
  SELECT * INTO ch FROM public.community_channels WHERE id = p_channel_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND OR (ch.team_only AND app.channel_can_post(p_sub_account_id, p_contact_id, ch.id) IS NOT TRUE)
    OR NOT app.community_is_member(p_sub_account_id, p_contact_id, ch.community_id) THEN RETURN NULL; END IF;
  PERFORM app.community_extras_check(p_sub_account_id, p_contact_id, ch.community_id, e);
  v_first := e -> 'images' -> 0 ->> 'url';
  IF jsonb_typeof(e -> 'poll') = 'object' THEN
    IF NOT app.member_polls_on(ch.community_id) THEN RAISE EXCEPTION 'polls are turned off here' USING ERRCODE = '22023'; END IF;
    v_poll := ARRAY(SELECT left(btrim(o), 80) FROM jsonb_array_elements_text(e -> 'poll' -> 'options') o);
  END IF;
  IF length(trim(coalesce(p_body, ''))) = 0 AND v_first IS NULL AND v_poll IS NULL
     AND jsonb_array_length(coalesce(e -> 'files', '[]')) = 0 AND jsonb_typeof(e -> 'audio') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'empty post' USING ERRCODE = '22023';
  END IF;
  v_mod := app.community_moderator_role(p_sub_account_id, p_contact_id, ch.community_id) IS NOT NULL;
  SELECT post_approval INTO v_approval FROM public.communities WHERE id = ch.community_id;
  v_held := NOT v_mod AND app.community_has_blocked_word(ch.community_id, concat_ws(' ', p_title, p_body, array_to_string(v_poll, ' ')));
  IF (v_approval AND NOT v_mod) OR v_held THEN
    IF (SELECT count(*) FROM public.community_pending_posts WHERE community_id = ch.community_id AND author_contact_id = p_contact_id) >= 20 THEN
      RAISE EXCEPTION 'too many waiting' USING ERRCODE = '54000';
    END IF;
    INSERT INTO public.community_pending_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, title, body, image_url)
    VALUES (ch.agency_id, ch.sub_account_id, ch.community_id, ch.id, p_contact_id, left(nullif(trim(p_title), ''), 200), left(coalesce(p_body, ''), 10000), v_first)
    RETURNING id INTO v_id;
    INSERT INTO public.community_pending_post_extras (pending_id, agency_id, sub_account_id, extras) VALUES (v_id, ch.agency_id, ch.sub_account_id, e);
    RETURN jsonb_build_object('id', v_id, 'pending', true, 'held', v_held AND NOT v_approval);
  END IF;
  INSERT INTO public.community_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, title, body, image_url, poll_options)
  VALUES (ch.agency_id, ch.sub_account_id, ch.community_id, ch.id, p_contact_id, left(nullif(trim(p_title), ''), 200), left(coalesce(p_body, ''), 10000), v_first, v_poll)
  RETURNING id INTO v_id;
  PERFORM app.community_apply_extras(v_id, e);
  RETURN jsonb_build_object('id', v_id, 'pending', false);
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.community_submit_post(p_sub_account_id uuid, p_contact_id uuid, p_channel_id uuid, p_title text, p_body text, p_image_url text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE ch record; v_id uuid; v_approval boolean; v_image text := nullif(trim(coalesce(p_image_url, '')), '');
BEGIN
  SELECT * INTO ch FROM public.community_channels WHERE id = p_channel_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND OR (ch.team_only AND app.channel_can_post(p_sub_account_id, p_contact_id, ch.id) IS NOT TRUE)
    OR NOT app.community_is_member(p_sub_account_id, p_contact_id, ch.community_id) THEN RETURN NULL; END IF;
  IF v_image IS NOT NULL AND position(('/storage/v1/object/public/media/' || p_sub_account_id::text || '/community/') IN v_image) = 0 THEN
    RAISE EXCEPTION 'image not allowed' USING ERRCODE = '22023';
  END IF;
  IF length(trim(coalesce(p_body, ''))) = 0 AND v_image IS NULL THEN RAISE EXCEPTION 'empty post' USING ERRCODE = '22023'; END IF;
  SELECT post_approval INTO v_approval FROM public.communities WHERE id = ch.community_id;
  IF v_approval AND app.community_moderator_role(p_sub_account_id, p_contact_id, ch.community_id) IS NULL THEN
    IF (SELECT count(*) FROM public.community_pending_posts
        WHERE community_id = ch.community_id AND author_contact_id = p_contact_id) >= 20 THEN
      RAISE EXCEPTION 'too many waiting' USING ERRCODE = '54000';
    END IF;
    INSERT INTO public.community_pending_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, title, body, image_url)
    VALUES (ch.agency_id, ch.sub_account_id, ch.community_id, ch.id, p_contact_id, left(nullif(trim(p_title), ''), 200), left(coalesce(p_body, ''), 10000), v_image)
    RETURNING id INTO v_id;
    RETURN jsonb_build_object('id', v_id, 'pending', true);
  END IF;
  INSERT INTO public.community_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, title, body, image_url)
  VALUES (ch.agency_id, ch.sub_account_id, ch.community_id, ch.id, p_contact_id, left(nullif(trim(p_title), ''), 200), left(coalesce(p_body, ''), 10000), v_image)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('id', v_id, 'pending', false);
END; $$;
--> statement-breakpoint
-- Bug 12: the bell (latest: 1154) leaves out the member's own posts and events (a team member's portal profile).
CREATE OR REPLACE FUNCTION app.student_notifications(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH seen AS (
    SELECT notifications_seen_at AS at FROM public.member_profiles WHERE contact_id = p_contact_id AND sub_account_id = p_sub_account_id
  ), me AS (
    -- "@" and the member's community name (first name and last initial), as a case-insensitive whole-word pattern.
    SELECT '(^|[^[:alnum:]_])@' || regexp_replace(n.name, '([.^$*+?()\[\]{}|\\-])', '\\\1', 'g') || '($|[^[:alnum:]_])' AS pattern
    FROM (SELECT app.community_author(p_contact_id, NULL) ->> 'name' AS name) n
    WHERE char_length(n.name) >= 2 AND n.name <> 'Member'
  ), fw AS (
    -- Posts the member follows (1154), from when: their choice, or their first comment there. Not their own posts:
    -- comments there come as "comment".
    SELECT x.post_id, x.since FROM (
      SELECT f.post_id, f.since FROM public.community_post_follows f
      WHERE f.contact_id = p_contact_id AND f.sub_account_id = p_sub_account_id AND f.following
      UNION ALL
      SELECT c.post_id, min(c.created_at) FROM public.community_comments c
      WHERE c.author_contact_id = p_contact_id AND c.sub_account_id = p_sub_account_id
        AND NOT EXISTS (SELECT 1 FROM public.community_post_follows f WHERE f.post_id = c.post_id AND f.contact_id = p_contact_id)
      GROUP BY c.post_id
    ) x JOIN public.community_posts p ON p.id = x.post_id
    WHERE p.author_contact_id IS DISTINCT FROM p_contact_id
  ), items AS (
    -- Someone commented on the member's post.
    SELECT c.created_at, jsonb_build_object('kind', 'comment', 'id', c.id, 'created_at', c.created_at,
      'by', app.community_author(c.author_contact_id, c.author_user_id) ->> 'name', 'title', coalesce(p.title, left(p.body, 80)),
      'text', left(c.body, 140), 'community_id', p.community_id, 'post_id', p.id) AS j
    FROM public.community_posts p JOIN public.community_comments c ON c.post_id = p.id
    WHERE p.sub_account_id = p_sub_account_id AND p.author_contact_id = p_contact_id
      AND c.author_contact_id IS DISTINCT FROM p_contact_id AND c.created_at > now() - interval '30 days'
      AND app.community_is_member(p_sub_account_id, p_contact_id, p.community_id)
    UNION ALL
    -- Someone replied under the member's comment (1153; not on the member's own posts: those come as "comment").
    SELECT r.created_at, jsonb_build_object('kind', 'reply', 'id', r.id, 'created_at', r.created_at,
      'by', app.community_author(r.author_contact_id, r.author_user_id) ->> 'name', 'title', coalesce(p.title, left(p.body, 80)),
      'text', left(r.body, 140), 'community_id', p.community_id, 'post_id', p.id)
    FROM public.community_comments q JOIN public.community_comments r ON r.parent_id = q.id
    JOIN public.community_posts p ON p.id = q.post_id
    WHERE q.sub_account_id = p_sub_account_id AND q.author_contact_id = p_contact_id
      AND r.author_contact_id IS DISTINCT FROM p_contact_id AND r.created_at > now() - interval '30 days'
      AND p.author_contact_id IS DISTINCT FROM p_contact_id
      AND app.community_is_member(p_sub_account_id, p_contact_id, p.community_id)
    UNION ALL
    -- New comments on posts the member follows (1154): one item per post, with the latest comment and how many. Replies
    -- under their comment ("reply") and mentions of them ("mention") come on their own.
    SELECT g.created_at, jsonb_build_object('kind', 'follow', 'id', g.id, 'created_at', g.created_at, 'by', g.by, 'count', g.n,
      'title', coalesce(p.title, left(p.body, 80)), 'text', left(g.body, 140), 'community_id', p.community_id, 'post_id', p.id)
    FROM (
      SELECT DISTINCT ON (c.post_id) c.post_id, c.id, c.created_at, c.body,
        app.community_author(c.author_contact_id, c.author_user_id) ->> 'name' AS by, count(*) OVER (PARTITION BY c.post_id)::int AS n
      FROM fw JOIN public.community_comments c ON c.post_id = fw.post_id AND c.created_at > fw.since
      WHERE c.author_contact_id IS DISTINCT FROM p_contact_id AND c.created_at > now() - interval '30 days'
        AND NOT EXISTS (SELECT 1 FROM public.community_comments q WHERE q.id = c.parent_id AND q.author_contact_id = p_contact_id)
        AND NOT EXISTS (SELECT 1 FROM me WHERE c.body ~* me.pattern)
      ORDER BY c.post_id, c.created_at DESC
    ) g JOIN public.community_posts p ON p.id = g.post_id
    WHERE app.community_is_member(p_sub_account_id, p_contact_id, p.community_id)
    UNION ALL
    -- Someone replied under the member's question on a lesson.
    SELECT r.created_at, jsonb_build_object('kind', 'lesson_reply', 'id', r.id, 'created_at', r.created_at,
      'by', app.community_author(r.author_contact_id, r.author_user_id) ->> 'name', 'title', l.title,
      'text', left(r.body, 140), 'course_id', l.course_id, 'lesson_id', l.id)
    FROM public.lesson_comments q JOIN public.lesson_comments r ON r.parent_id = q.id
    JOIN public.course_lessons l ON l.id = q.lesson_id
    WHERE q.sub_account_id = p_sub_account_id AND q.author_contact_id = p_contact_id
      AND r.author_contact_id IS DISTINCT FROM p_contact_id AND r.created_at > now() - interval '30 days'
      AND app.student_comment_enrollment(p_sub_account_id, p_contact_id, l.id) IS NOT NULL
    UNION ALL
    -- The team posted in a space the member is in.
    SELECT p.created_at, jsonb_build_object('kind', 'team_post', 'id', p.id, 'created_at', p.created_at,
      'by', app.community_author(NULL, p.author_user_id) ->> 'name', 'title', coalesce(p.title, left(p.body, 80)),
      'text', left(p.body, 140), 'community_id', p.community_id, 'post_id', p.id, 'space', cm.name)
    FROM public.community_posts p JOIN public.communities cm ON cm.id = p.community_id AND cm.status = 'published'
    WHERE p.sub_account_id = p_sub_account_id AND p.author_user_id IS NOT NULL AND p.created_at > now() - interval '30 days'
      -- Not the member's own post: a team member's portal profile is a contact with their user id.
      AND p.author_user_id IS DISTINCT FROM (SELECT t.team_user_id FROM public.contacts t WHERE t.id = p_contact_id)
      AND app.community_is_member(p_sub_account_id, p_contact_id, p.community_id)
    UNION ALL
    -- Someone mentioned the member in a post or a comment (not on the member's own posts: those come as "comment";
    -- nor in a reply under their comment: "reply").
    SELECT x.created_at, jsonb_build_object('kind', 'mention', 'id', x.id, 'created_at', x.created_at,
      'by', app.community_author(x.author_contact_id, x.author_user_id) ->> 'name', 'title', coalesce(p.title, left(p.body, 80)),
      'text', left(x.body, 140), 'community_id', p.community_id, 'post_id', p.id)
    FROM me, (
      SELECT p2.id, p2.id AS post_id, NULL::uuid AS parent_id, p2.body, p2.created_at, p2.author_contact_id, p2.author_user_id FROM public.community_posts p2
      WHERE p2.sub_account_id = p_sub_account_id AND p2.created_at > now() - interval '30 days'
      UNION ALL
      SELECT c2.id, c2.post_id, c2.parent_id, c2.body, c2.created_at, c2.author_contact_id, c2.author_user_id FROM public.community_comments c2
      WHERE c2.sub_account_id = p_sub_account_id AND c2.created_at > now() - interval '30 days'
    ) x
    JOIN public.community_posts p ON p.id = x.post_id
    WHERE x.author_contact_id IS DISTINCT FROM p_contact_id AND x.body ~* me.pattern
      AND NOT (x.id <> p.id AND p.author_contact_id IS NOT DISTINCT FROM p_contact_id)
      AND NOT (x.id = p.id AND p.author_user_id IS NOT NULL)
      -- A reply under the member's own comment comes as "reply".
      AND NOT EXISTS (SELECT 1 FROM public.community_comments q WHERE q.id = x.parent_id AND q.author_contact_id = p_contact_id)
      AND app.community_is_member(p_sub_account_id, p_contact_id, p.community_id)
    UNION ALL
    -- A new event (still to come) in a space the member is in.
    SELECT ev.created_at, jsonb_build_object('kind', 'event', 'id', ev.id, 'created_at', ev.created_at, 'title', ev.title,
      'starts_at', ev.starts_at, 'space', cm.name)
    FROM public.community_events ev JOIN public.communities cm ON cm.id = ev.community_id AND cm.status = 'published'
    WHERE ev.sub_account_id = p_sub_account_id AND ev.created_at > now() - interval '30 days'
      AND ev.starts_at + make_interval(mins => ev.duration_minutes) > now()
      -- Not an event the member made themselves (as a team member).
      AND (ev.created_by IS NULL OR ev.created_by IS DISTINCT FROM (SELECT t.team_user_id FROM public.contacts t WHERE t.id = p_contact_id))
      AND app.community_is_member(p_sub_account_id, p_contact_id, cm.id)
    UNION ALL
    -- The team reviewed the member's assignment (approved, or asked for changes).
    SELECT s.reviewed_at, jsonb_build_object('kind', 'assignment', 'id', s.id, 'created_at', s.reviewed_at, 'status', s.status,
      'title', l.title, 'text', left(coalesce(s.feedback, ''), 140), 'course_id', l.course_id, 'lesson_id', l.id)
    FROM public.assignment_submissions s
    JOIN public.course_enrollments e ON e.id = s.enrollment_id AND e.contact_id = p_contact_id AND e.status = 'active'
    JOIN public.course_lessons l ON l.id = s.lesson_id
    JOIN public.courses co ON co.id = l.course_id AND co.status = 'published'
    WHERE s.sub_account_id = p_sub_account_id AND s.status IN ('approved', 'changes')
      AND s.reviewed_at > now() - interval '30 days'
    UNION ALL
    -- A module of the member's course opened by drip (docs/COURSES.md "When a module opens").
    SELECT u.at, jsonb_build_object('kind', 'unlock', 'id', m.id, 'created_at', u.at, 'title', m.title, 'course', co.title,
      'course_id', co.id, 'module_id', m.id)
    FROM public.course_enrollments e
    JOIN public.courses co ON co.id = e.course_id AND app.course_visible(co.status, e.source)
    JOIN public.course_modules m ON m.course_id = co.id AND (m.drip_days > 0 OR m.drip_on IS NOT NULL)
    CROSS JOIN LATERAL (SELECT app.module_unlock_at(e.enrolled_at, m.drip_days, m.drip_on,
      (SELECT nullif(s.timezone, '') FROM public.sub_accounts s WHERE s.id = p_sub_account_id)) AS at) u
    WHERE e.contact_id = p_contact_id AND e.sub_account_id = p_sub_account_id AND e.status = 'active'
      AND u.at <= now() AND u.at > now() - interval '30 days' AND u.at > e.enrolled_at
  )
  SELECT jsonb_build_object(
    'unread', (SELECT count(*)::int FROM items WHERE items.created_at > coalesce((SELECT at FROM seen), '-infinity'::timestamptz)),
    'seen_at', (SELECT at FROM seen),
    'items', coalesce((SELECT jsonb_agg(x.j ORDER BY x.created_at DESC) FROM (SELECT * FROM items ORDER BY created_at DESC LIMIT 30) x), '[]'::jsonb));
$$;
