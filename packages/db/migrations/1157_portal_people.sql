-- The portal's Members tab lists the team too, like Skool (docs/COMMUNITY.md "Members tab"): everyone who can open the
-- main community, students and the team's own portal access (source 'team', contacts.team_user_id), each with a team
-- flag for the "Team" badge. app.portal_people is that one list: app.student_members (Members tab, its total and search),
-- app.student_search (the header search's people) and app.community_member_count (the main community's count on the
-- About card and in the team's Community tab) all read it, so they agree. app.portal_members stays students-only for
-- what should be: the leaderboard (app.student_leaderboard), announcement emails (app.community_audience), "Reached a
-- level" automations (app.run_level_reached_triggers) and the public About page's member count (app.portal_about).
-- Additive: a new helper and the same signatures replaced.

CREATE FUNCTION app.portal_people(p_sub_account_id uuid) RETURNS TABLE(contact_id uuid, team boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT u.contact_id, bool_or(u.source = 'team') OR bool_or(c.team_user_id IS NOT NULL) AS team
  FROM (
    SELECT e.contact_id, e.source FROM public.course_enrollments e JOIN public.courses co ON co.id = e.course_id
    WHERE e.sub_account_id = p_sub_account_id AND e.status = 'active' AND co.status = 'published'
    UNION ALL
    SELECT m.contact_id, m.source FROM public.community_members m JOIN public.communities x ON x.id = m.community_id
    WHERE m.sub_account_id = p_sub_account_id AND m.status = 'active' AND x.status = 'published'
      AND (x.course_id IS NULL OR EXISTS (SELECT 1 FROM public.courses gc WHERE gc.id = x.course_id AND gc.status = 'published'))
  ) u JOIN public.contacts c ON c.id = u.contact_id
  GROUP BY u.contact_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.portal_people(uuid) FROM public, anon, authenticated;
--> statement-breakpoint

-- The main community's count: everyone in app.portal_people (the same set as before, written once); a group's is unchanged.
CREATE OR REPLACE FUNCTION app.community_member_count(p_community_id uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN cm.kind = 'general' THEN (SELECT count(*)::int FROM app.portal_people(cm.sub_account_id))
    ELSE (SELECT count(*)::int FROM public.community_members m WHERE m.community_id = cm.id AND m.status = 'active') END
  FROM public.communities cm WHERE cm.id = p_community_id;
$$;
--> statement-breakpoint

-- Members tab: students and the team, most points first, then by name (as before), each with "team".
CREATE OR REPLACE FUNCTION app.student_members(p_sub_account_id uuid, p_contact_id uuid, p_q text, p_limit integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v jsonb; v_q text := lower(nullif(trim(coalesce(p_q, '')), ''));
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN NULL; END IF;
  WITH m AS (
    SELECT pm.contact_id, pm.team, app.member_display_name(pm.contact_id) AS name, coalesce(p.points, 0) AS pts
    FROM app.portal_people(p_sub_account_id) pm LEFT JOIN app.community_points(p_sub_account_id, '-infinity') p ON p.contact_id = pm.contact_id
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM m),
    'members', coalesce((SELECT jsonb_agg(jsonb_build_object('contact_id', x.contact_id, 'name', x.name, 'points', x.pts, 'level', app.community_level(x.pts),
        'bio', x.bio, 'link', x.link, 'joined_at', x.joined_at, 'me', x.contact_id = p_contact_id, 'team', x.team) ORDER BY x.pts DESC, x.name)
      FROM (SELECT m.*, mp.bio, mp.link,
          least((SELECT min(e.enrolled_at) FROM public.course_enrollments e WHERE e.contact_id = m.contact_id AND e.status = 'active'),
                (SELECT min(cm.joined_at) FROM public.community_members cm WHERE cm.contact_id = m.contact_id AND cm.status = 'active')) AS joined_at
        FROM m LEFT JOIN public.member_profiles mp ON mp.contact_id = m.contact_id
        WHERE v_q IS NULL OR position(v_q IN lower(m.name)) > 0
        ORDER BY m.pts DESC, m.name LIMIT least(greatest(coalesce(p_limit, 60), 1), 200)) x), '[]'::jsonb)
  ) INTO v;
  RETURN v;
END; $$;
--> statement-breakpoint

-- The header search's people: the same list as the Members tab.
CREATE OR REPLACE FUNCTION app.student_search(p_sub_account_id uuid, p_contact_id uuid, p_q text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v_q text := left(lower(trim(coalesce(p_q, ''))), 100); v_like text;
BEGIN
  IF char_length(v_q) < 2 OR NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN
    RETURN NULL;
  END IF;
  v_like := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  RETURN jsonb_build_object(
    'posts', coalesce((SELECT jsonb_agg(x.j ORDER BY x.created_at DESC) FROM (
      SELECT p.created_at, jsonb_build_object('id', p.id, 'community_id', p.community_id, 'community', c.name, 'title', p.title,
        'body', left(p.body, 300), 'author', app.community_author(p.author_contact_id, p.author_user_id), 'created_at', p.created_at) AS j
      FROM public.community_posts p JOIN public.communities c ON c.id = p.community_id
      WHERE p.sub_account_id = p_sub_account_id AND (lower(coalesce(p.title, '')) LIKE v_like OR lower(p.body) LIKE v_like)
        AND app.community_is_member(p_sub_account_id, p_contact_id, p.community_id)
      ORDER BY p.created_at DESC LIMIT 10) x), '[]'::jsonb),
    'comments', coalesce((SELECT jsonb_agg(x.j ORDER BY x.created_at DESC) FROM (
      SELECT cc.created_at, jsonb_build_object('id', cc.id, 'post_id', p.id, 'community_id', p.community_id, 'post', coalesce(p.title, left(p.body, 80)),
        'body', left(cc.body, 300), 'author', app.community_author(cc.author_contact_id, cc.author_user_id), 'created_at', cc.created_at) AS j
      FROM public.community_comments cc JOIN public.community_posts p ON p.id = cc.post_id
      WHERE cc.sub_account_id = p_sub_account_id AND lower(cc.body) LIKE v_like
        AND app.community_is_member(p_sub_account_id, p_contact_id, p.community_id)
      ORDER BY cc.created_at DESC LIMIT 10) x), '[]'::jsonb),
    'members', coalesce((SELECT jsonb_agg(jsonb_build_object('contact_id', x.contact_id, 'name', x.name, 'team', x.team) ORDER BY x.name) FROM (
      SELECT pm.contact_id, app.member_display_name(pm.contact_id) AS name, pm.team
      FROM app.portal_people(p_sub_account_id) pm
      WHERE lower(app.member_display_name(pm.contact_id)) LIKE v_like
      ORDER BY 2 LIMIT 10) x), '[]'::jsonb),
    'courses', coalesce((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'title', x.title, 'access', x.access) ORDER BY x.title) FROM (
      SELECT co.id, co.title, EXISTS (SELECT 1 FROM public.course_enrollments e WHERE e.course_id = co.id AND e.contact_id = p_contact_id AND e.status = 'active') AS access
      FROM public.courses co
      WHERE co.sub_account_id = p_sub_account_id AND co.status = 'published'
        AND (lower(co.title) LIKE v_like OR lower(coalesce(co.description, '')) LIKE v_like)
      ORDER BY co.title LIMIT 10) x), '[]'::jsonb),
    'lessons', coalesce((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'title', x.title, 'course_id', x.course_id, 'course', x.course) ORDER BY x.course, x.title) FROM (
      SELECT l.id, l.title, co.id AS course_id, co.title AS course
      FROM public.course_lessons l
      JOIN public.course_modules m ON m.id = l.module_id
      JOIN public.courses co ON co.id = m.course_id
      JOIN public.course_enrollments e ON e.course_id = co.id AND e.contact_id = p_contact_id AND e.status = 'active'
      WHERE co.sub_account_id = p_sub_account_id AND app.course_visible(co.status, e.source) AND lower(l.title) LIKE v_like
      ORDER BY co.title, l.title LIMIT 10) x), '[]'::jsonb));
END;
$function$;
