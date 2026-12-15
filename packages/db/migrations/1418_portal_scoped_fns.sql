-- Several member portals per client account (docs/MULTI-PORTAL.md): the member portal's functions see one portal.
--
-- The portal's server names the portal it serves in each transaction (set_config('app.portal_id', <id>, true), after
-- the signed student session for that portal). app.current_portal() reads it. Unset (the team's pages, background
-- jobs), everything reads as before portals: the whole account. Setting it only narrows what these functions return;
-- nothing reads more because of it. Functions that act on one community, post or course by id still check the account;
-- those that decide membership or list things now keep to the portal:
--   membership: student_has_access, has_member_access, community_is_member, portal_members, portal_people,
--     community_member_count and community_audience (a main community's members are its own portal's);
--   lists: student_space, student_home, student_communities (through community_is_member), community_points (the
--     leaderboard), portal_directory, member_directory;
--   the portal's own things: ensure_general_community (one main community per portal), portal_look, portal_about,
--     portal_join, student_onboarding(_done), member_chat_on, invites and joining groups;
--   addresses: portal_route and resolve_domain also return the portal; portal_address_of / portal_address take a portal
--     (an account's id is its first portal's, so callers passing the account get its first portal, as before);
--     community_announce links to the post's own portal.

CREATE FUNCTION app.current_portal() RETURNS uuid
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT nullif(current_setting('app.portal_id', true), '')::uuid;
$$;
--> statement-breakpoint
-- A row in portal p is in view: no portal named in this transaction, or it's that one.
CREATE FUNCTION app.in_portal(p_portal uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT app.current_portal() IS NULL OR p_portal = app.current_portal();
$$;
--> statement-breakpoint
-- The portal named in this transaction, else the account's first (whose id is the account's).
CREATE FUNCTION app.portal_or_first(p_sub_account_id uuid) RETURNS uuid
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(app.current_portal(), p_sub_account_id);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.current_portal() FROM public;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.in_portal(uuid) FROM public;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.portal_or_first(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.current_portal(), app.in_portal(uuid), app.portal_or_first(uuid) TO authenticated, app_service;
--> statement-breakpoint

-- Membership of one portal (null: anywhere in the account).
CREATE FUNCTION app.portal_has_access(p_sub_account_id uuid, p_contact_id uuid, p_portal uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.course_enrollments e JOIN public.courses co ON co.id = e.course_id
                 WHERE e.contact_id = p_contact_id AND e.sub_account_id = p_sub_account_id AND e.status = 'active' AND co.status = 'published'
                   AND (p_portal IS NULL OR co.portal_id = p_portal))
      OR EXISTS (SELECT 1 FROM public.community_members m JOIN public.communities cm ON cm.id = m.community_id
                 WHERE m.contact_id = p_contact_id AND m.sub_account_id = p_sub_account_id AND m.status = 'active' AND cm.status = 'published'
                   AND (p_portal IS NULL OR cm.portal_id = p_portal)
                   AND (cm.course_id IS NULL OR EXISTS (SELECT 1 FROM public.courses gc WHERE gc.id = cm.course_id AND gc.status = 'published')));
$$;
--> statement-breakpoint
CREATE FUNCTION app.portal_member_access(p_sub_account_id uuid, p_contact_id uuid, p_portal uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.course_enrollments e JOIN public.courses co ON co.id = e.course_id
                 WHERE e.contact_id = p_contact_id AND e.sub_account_id = p_sub_account_id AND e.status = 'active' AND e.source <> 'team' AND co.status = 'published'
                   AND (p_portal IS NULL OR co.portal_id = p_portal))
      OR EXISTS (SELECT 1 FROM public.community_members m JOIN public.communities cm ON cm.id = m.community_id
                 WHERE m.contact_id = p_contact_id AND m.sub_account_id = p_sub_account_id AND m.status = 'active' AND m.source <> 'team' AND cm.status = 'published'
                   AND (p_portal IS NULL OR cm.portal_id = p_portal)
                   AND (cm.course_id IS NULL OR EXISTS (SELECT 1 FROM public.courses gc WHERE gc.id = cm.course_id AND gc.status = 'published')));
$$;
--> statement-breakpoint
CREATE FUNCTION app.portal_members_of(p_sub_account_id uuid, p_portal uuid) RETURNS TABLE (contact_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT e.contact_id FROM public.course_enrollments e JOIN public.courses co ON co.id = e.course_id
  WHERE e.sub_account_id = p_sub_account_id AND e.status = 'active' AND e.source <> 'team' AND co.status = 'published'
    AND (p_portal IS NULL OR co.portal_id = p_portal)
  UNION
  SELECT m.contact_id FROM public.community_members m JOIN public.communities x ON x.id = m.community_id
  WHERE m.sub_account_id = p_sub_account_id AND m.status = 'active' AND m.source <> 'team' AND x.status = 'published'
    AND (p_portal IS NULL OR x.portal_id = p_portal)
    AND (x.course_id IS NULL OR EXISTS (SELECT 1 FROM public.courses gc WHERE gc.id = x.course_id AND gc.status = 'published'));
$$;
--> statement-breakpoint
CREATE FUNCTION app.portal_people_of(p_sub_account_id uuid, p_portal uuid) RETURNS TABLE(contact_id uuid, team boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT u.contact_id, bool_or(u.source = 'team') OR bool_or(c.team_user_id IS NOT NULL) AS team
  FROM (
    SELECT e.contact_id, e.source FROM public.course_enrollments e JOIN public.courses co ON co.id = e.course_id
    WHERE e.sub_account_id = p_sub_account_id AND e.status = 'active' AND co.status = 'published'
      AND (p_portal IS NULL OR co.portal_id = p_portal)
    UNION ALL
    SELECT m.contact_id, m.source FROM public.community_members m JOIN public.communities x ON x.id = m.community_id
    WHERE m.sub_account_id = p_sub_account_id AND m.status = 'active' AND x.status = 'published'
      AND (p_portal IS NULL OR x.portal_id = p_portal)
      AND (x.course_id IS NULL OR EXISTS (SELECT 1 FROM public.courses gc WHERE gc.id = x.course_id AND gc.status = 'published'))
  ) u JOIN public.contacts c ON c.id = u.contact_id
  GROUP BY u.contact_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.portal_has_access(uuid, uuid, uuid), app.portal_member_access(uuid, uuid, uuid),
  app.portal_members_of(uuid, uuid), app.portal_people_of(uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.portal_has_access(uuid, uuid, uuid), app.portal_member_access(uuid, uuid, uuid),
  app.portal_members_of(uuid, uuid), app.portal_people_of(uuid, uuid) TO app_service;
--> statement-breakpoint

-- The older names: the portal named in this transaction (else the whole account, as before).
CREATE OR REPLACE FUNCTION app.student_has_access(p_sub_account_id uuid, p_contact_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.portal_has_access(p_sub_account_id, p_contact_id, app.current_portal());
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.has_member_access(p_sub_account_id uuid, p_contact_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.portal_member_access(p_sub_account_id, p_contact_id, app.current_portal());
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.portal_members(p_sub_account_id uuid) RETURNS TABLE (contact_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT pm.contact_id FROM app.portal_members_of(p_sub_account_id, app.current_portal()) pm;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.portal_people(p_sub_account_id uuid) RETURNS TABLE(contact_id uuid, team boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT pp.contact_id, pp.team FROM app.portal_people_of(p_sub_account_id, app.current_portal()) pp;
$$;
--> statement-breakpoint

-- A community in view only; a main community's members are its own portal's.
CREATE OR REPLACE FUNCTION app.community_is_member(p_sub_account_id uuid, p_contact_id uuid, p_community_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.communities cm
    WHERE cm.id = p_community_id AND cm.sub_account_id = p_sub_account_id AND cm.status = 'published' AND app.in_portal(cm.portal_id)
      -- A course's group opens with the course.
      AND (cm.course_id IS NULL OR EXISTS (SELECT 1 FROM public.courses gc WHERE gc.id = cm.course_id AND gc.status = 'published'))
      AND (EXISTS (SELECT 1 FROM public.community_members m WHERE m.community_id = cm.id AND m.contact_id = p_contact_id AND m.status = 'active')
        OR (cm.course_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.course_enrollments e
              WHERE e.course_id = cm.course_id AND e.contact_id = p_contact_id AND e.status = 'active'))
        OR (cm.kind = 'general' AND app.portal_has_access(p_sub_account_id, p_contact_id, cm.portal_id))));
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.community_member_count(p_community_id uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN cm.kind = 'general' THEN (SELECT count(*)::int FROM app.portal_people_of(cm.sub_account_id, cm.portal_id))
    ELSE (SELECT count(*)::int FROM public.community_members m WHERE m.community_id = cm.id AND m.status = 'active') END
  FROM public.communities cm WHERE cm.id = p_community_id;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.community_audience(p_community_id uuid) RETURNS TABLE (contact_id uuid, email text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.id, lower(c.email) FROM public.communities cm
  JOIN public.contacts c ON c.sub_account_id = cm.sub_account_id
  WHERE cm.id = p_community_id AND cm.status = 'published' AND c.email IS NOT NULL AND c.unsubscribed_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.member_profiles mp WHERE mp.contact_id = c.id AND NOT mp.notify_announcements)
    AND (c.team_user_id IS NULL OR app.portal_member_access(cm.sub_account_id, c.id, cm.portal_id))
    AND CASE WHEN cm.kind = 'general' THEN c.id IN (SELECT pm.contact_id FROM app.portal_members_of(cm.sub_account_id, cm.portal_id) pm)
      ELSE EXISTS (SELECT 1 FROM public.community_members m WHERE m.community_id = cm.id AND m.contact_id = c.id AND m.status = 'active'
                     AND (c.team_user_id IS NULL OR m.source <> 'team'))
        OR EXISTS (SELECT 1 FROM public.course_enrollments e JOIN public.courses co ON co.id = e.course_id
                   WHERE e.course_id = cm.course_id AND e.contact_id = c.id AND e.status = 'active' AND e.source <> 'team' AND co.status = 'published') END;
$$;
--> statement-breakpoint

-- The portal's main community, groups and courses.
CREATE OR REPLACE FUNCTION app.student_space(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'general', (SELECT jsonb_build_object('id', cm.id, 'name', cm.name, 'description', cm.description, 'icon_url', cm.icon_url,
        'access', app.community_is_member(p_sub_account_id, p_contact_id, cm.id), 'members', app.community_member_count(cm.id))
      FROM public.communities cm WHERE cm.sub_account_id = p_sub_account_id AND cm.portal_id = app.portal_or_first(p_sub_account_id)
        AND cm.kind = 'general' AND cm.status = 'published'),
    'groups', coalesce((SELECT jsonb_agg(g.j ORDER BY g.position, g.created_at) FROM (
      SELECT cm.position, cm.created_at, jsonb_build_object('id', cm.id, 'name', cm.name, 'description', cm.description,
        'cover_image_url', cm.cover_image_url, 'icon_url', cm.icon_url, 'course_id', cm.course_id, 'members', app.community_member_count(cm.id),
        'access', app.community_is_member(p_sub_account_id, p_contact_id, cm.id),
        'offers', CASE WHEN app.community_is_member(p_sub_account_id, p_contact_id, cm.id) THEN '[]'::jsonb
                       ELSE app.access_offers(p_sub_account_id, cm.course_id, cm.id) END) AS j
      FROM public.communities cm
      WHERE cm.sub_account_id = p_sub_account_id AND cm.kind = 'group' AND cm.status = 'published' AND app.in_portal(cm.portal_id)
        -- A course's group shows once the course is published.
        AND (cm.course_id IS NULL OR EXISTS (SELECT 1 FROM public.courses gc WHERE gc.id = cm.course_id AND gc.status = 'published'))) g), '[]'::jsonb),
    'courses', coalesce((SELECT jsonb_agg(c.j ORDER BY c.has DESC, c.created_at) FROM (
      SELECT (e.id IS NOT NULL) AS has, co.created_at, jsonb_build_object('id', co.id, 'status', co.status, 'title', co.title, 'description', co.description,
        'cover_image_url', co.cover_image_url, 'access', e.id IS NOT NULL,
        'group_id', (SELECT id FROM public.communities g WHERE g.course_id = co.id AND g.status = 'published'),
        'lessons', (SELECT count(*) FROM public.course_lessons l WHERE l.course_id = co.id),
        'completed', CASE WHEN e.id IS NULL THEN 0 ELSE (SELECT count(*) FROM public.lesson_progress p WHERE p.enrollment_id = e.id) END,
        'offers', CASE WHEN e.id IS NULL THEN app.access_offers(p_sub_account_id, co.id, NULL) ELSE '[]'::jsonb END) AS j
      FROM public.courses co
      LEFT JOIN public.course_enrollments e ON e.course_id = co.id AND e.contact_id = p_contact_id AND e.status = 'active'
      WHERE co.sub_account_id = p_sub_account_id AND app.in_portal(co.portal_id) AND app.course_visible(co.status, e.source)) c), '[]'::jsonb));
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.student_home(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'business_name', (SELECT name FROM public.sub_accounts WHERE id = p_sub_account_id),
    'branding', (SELECT a.branding FROM public.agencies a JOIN public.sub_accounts s ON s.agency_id = a.id WHERE s.id = p_sub_account_id),
    'student', (SELECT jsonb_build_object(
        'first_name', coalesce(nullif(split_part(n.full, ' ', 1), ''), c.first_name),
        'name', coalesce(n.full, nullif(trim(concat_ws(' ', c.first_name, c.last_name)), '')),
        'email', coalesce(nullif(btrim(p.email), ''), c.email))
      FROM public.contacts c
      LEFT JOIN public.profiles p ON p.id = c.team_user_id
      CROSS JOIN LATERAL (SELECT nullif(trim(regexp_replace(coalesce(p.full_name, ''), '\s+', ' ', 'g')), '') AS full) n
      WHERE c.id = p_contact_id AND c.sub_account_id = p_sub_account_id),
    'courses', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', co.id, 'status', co.status, 'title', co.title, 'description', co.description, 'cover_image_url', co.cover_image_url,
        'lessons', (SELECT count(*) FROM public.course_lessons l WHERE l.course_id = co.id),
        'completed', (SELECT count(*) FROM public.lesson_progress p WHERE p.enrollment_id = e.id),
        'next_lesson', (SELECT jsonb_build_object('id', l.id, 'title', l.title, 'thumbnail_url', l.thumbnail_url)
          FROM public.course_lessons l JOIN public.course_modules m ON m.id = l.module_id
          WHERE l.course_id = co.id
            AND NOT EXISTS (SELECT 1 FROM public.lesson_progress p WHERE p.enrollment_id = e.id AND p.lesson_id = l.id)
            AND app.student_lesson_open(e.id, l.id)
          ORDER BY m.position, m.created_at, l.position, l.created_at LIMIT 1))
        ORDER BY e.enrolled_at)
      FROM public.course_enrollments e JOIN public.courses co ON co.id = e.course_id
      WHERE e.contact_id = p_contact_id AND e.sub_account_id = p_sub_account_id AND e.status = 'active' AND app.in_portal(co.portal_id)
        AND app.course_visible(co.status, e.source)), '[]'::jsonb));
$$;
--> statement-breakpoint

-- One main community per portal: the one named in this transaction, else the account's first.
CREATE OR REPLACE FUNCTION app.ensure_general_community(p_sub_account_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record; v_id uuid; v_portal uuid := app.portal_or_first(p_sub_account_id);
BEGIN
  SELECT id INTO v_id FROM public.communities WHERE portal_id = v_portal AND sub_account_id = p_sub_account_id AND kind = 'general';
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  SELECT po.agency_id, po.sub_account_id INTO s FROM public.portals po WHERE po.id = v_portal AND po.sub_account_id = p_sub_account_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO public.communities (agency_id, sub_account_id, portal_id, name, kind, status, position)
  VALUES (s.agency_id, s.sub_account_id, v_portal, 'Community', 'general', 'published', 0)
  ON CONFLICT (portal_id) WHERE kind = 'general' DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    RETURN (SELECT id FROM public.communities WHERE portal_id = v_portal AND kind = 'general');
  END IF;
  INSERT INTO public.community_channels (agency_id, sub_account_id, community_id, name, position, team_only) VALUES
    (s.agency_id, s.sub_account_id, v_id, 'Announcements', 0, true),
    (s.agency_id, s.sub_account_id, v_id, 'General', 1, false),
    (s.agency_id, s.sub_account_id, v_id, 'Wins', 2, false);
  RETURN v_id;
END; $$;
--> statement-breakpoint

-- Points from the portal's own communities and courses.
CREATE OR REPLACE FUNCTION app.community_points(p_sub_account_id uuid, p_since timestamptz) RETURNS TABLE (contact_id uuid, points int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.contact_id, sum(a.pts)::int FROM (
    SELECT p.author_contact_id, 2 FROM public.community_posts p JOIN public.communities x ON x.id = p.community_id
    WHERE p.sub_account_id = p_sub_account_id AND p.author_contact_id IS NOT NULL AND p.created_at >= p_since AND app.in_portal(x.portal_id)
    UNION ALL
    SELECT c.author_contact_id, 1 FROM public.community_comments c
    JOIN public.community_posts p ON p.id = c.post_id JOIN public.communities x ON x.id = p.community_id
    WHERE c.sub_account_id = p_sub_account_id AND c.author_contact_id IS NOT NULL AND c.created_at >= p_since AND app.in_portal(x.portal_id)
    UNION ALL
    SELECT p.author_contact_id, 1 FROM public.community_likes l JOIN public.community_posts p ON p.id = l.post_id
    JOIN public.communities x ON x.id = p.community_id
    WHERE l.sub_account_id = p_sub_account_id AND p.author_contact_id IS NOT NULL AND p.author_contact_id <> l.contact_id AND l.created_at >= p_since
      AND app.in_portal(x.portal_id)
    UNION ALL
    SELECT c.author_contact_id, 1 FROM public.community_comment_likes l JOIN public.community_comments c ON c.id = l.comment_id
    JOIN public.community_posts p ON p.id = c.post_id JOIN public.communities x ON x.id = p.community_id
    WHERE l.sub_account_id = p_sub_account_id AND c.author_contact_id IS NOT NULL AND c.author_contact_id <> l.contact_id AND l.created_at >= p_since
      AND app.in_portal(x.portal_id)
    UNION ALL
    SELECT e.contact_id, 1 FROM public.lesson_progress lp JOIN public.course_enrollments e ON e.id = lp.enrollment_id
    JOIN public.courses co ON co.id = e.course_id
    WHERE lp.sub_account_id = p_sub_account_id AND lp.completed_at >= p_since AND app.in_portal(co.portal_id)
  ) a(contact_id, pts) GROUP BY a.contact_id;
$$;
--> statement-breakpoint

-- The member chat setting is the portal's main community's.
CREATE OR REPLACE FUNCTION app.member_chat_on(p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.communities WHERE sub_account_id = p_sub_account_id AND portal_id = app.portal_or_first(p_sub_account_id)
    AND kind = 'general' AND status = 'published' AND member_chat);
$$;
--> statement-breakpoint

-- Joining a group of this portal.
CREATE OR REPLACE FUNCTION app.student_join_info(p_sub_account_id uuid, p_contact_id uuid, p_community_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'mode', cm.join_mode,
    'questions', to_jsonb(cm.join_questions),
    'pending', EXISTS (SELECT 1 FROM public.community_join_requests r WHERE r.community_id = cm.id AND r.contact_id = p_contact_id),
    'removed', EXISTS (SELECT 1 FROM public.community_members m WHERE m.community_id = cm.id AND m.contact_id = p_contact_id AND m.status = 'removed'))
  FROM public.communities cm
  WHERE cm.id = p_community_id AND cm.sub_account_id = p_sub_account_id AND cm.kind = 'group' AND cm.course_id IS NULL
    AND cm.status = 'published' AND cm.join_mode <> 'closed' AND app.in_portal(cm.portal_id)
    AND app.portal_has_access(p_sub_account_id, p_contact_id, cm.portal_id);
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.student_join_group(p_sub_account_id uuid, p_contact_id uuid, p_community_id uuid, p_answers text[]) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE cm public.communities; v_status text; v_answers text[] := '{}'; i int;
BEGIN
  SELECT * INTO cm FROM public.communities WHERE id = p_community_id AND sub_account_id = p_sub_account_id
    AND kind = 'group' AND course_id IS NULL AND status = 'published' AND join_mode <> 'closed' AND app.in_portal(portal_id);
  IF NOT FOUND OR NOT app.portal_has_access(p_sub_account_id, p_contact_id, cm.portal_id) THEN RETURN NULL; END IF;
  SELECT status INTO v_status FROM public.community_members WHERE community_id = cm.id AND contact_id = p_contact_id;
  IF v_status = 'active' THEN RETURN 'member'; END IF;
  IF v_status = 'removed' THEN RETURN 'removed'; END IF;
  IF cm.join_mode = 'open' THEN
    INSERT INTO public.community_members (agency_id, sub_account_id, community_id, contact_id, source)
    VALUES (cm.agency_id, cm.sub_account_id, cm.id, p_contact_id, 'join')
    ON CONFLICT (community_id, contact_id) DO NOTHING;
    RETURN 'joined';
  END IF;
  IF EXISTS (SELECT 1 FROM public.community_join_requests WHERE community_id = cm.id AND contact_id = p_contact_id) THEN RETURN 'pending'; END IF;
  FOR i IN 1 .. cardinality(cm.join_questions) LOOP
    IF coalesce(cardinality(p_answers), 0) < i OR length(trim(coalesce(p_answers[i], ''))) = 0 OR length(p_answers[i]) > 1000 THEN
      RAISE EXCEPTION 'answer every question' USING ERRCODE = '22023';
    END IF;
    v_answers := v_answers || trim(p_answers[i]);
  END LOOP;
  INSERT INTO public.community_join_requests (agency_id, sub_account_id, community_id, contact_id, questions, answers)
  VALUES (cm.agency_id, cm.sub_account_id, cm.id, p_contact_id, cm.join_questions, v_answers)
  ON CONFLICT (community_id, contact_id) DO NOTHING;
  RETURN 'requested';
END; $$;
--> statement-breakpoint

-- Invite links: only to this portal's communities.
CREATE OR REPLACE FUNCTION app.portal_invite(p_sub_account_id uuid, p_token text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'community_id', c.id, 'kind', c.kind, 'name', c.name, 'description', left(c.description, 500),
    'icon_url', c.icon_url, 'cover_url', c.cover_image_url,
    'state', CASE WHEN i.disabled_at IS NOT NULL THEN 'off'
                  WHEN i.expires_at IS NOT NULL AND i.expires_at <= now() THEN 'expired'
                  WHEN i.max_uses IS NOT NULL AND i.uses >= i.max_uses THEN 'used_up'
                  ELSE 'ok' END)
  FROM public.community_invites i
  JOIN public.communities c ON c.id = i.community_id AND c.status = 'published' AND c.course_id IS NULL AND app.in_portal(c.portal_id)
  JOIN public.sub_accounts s ON s.id = i.sub_account_id AND s.deleted_at IS NULL
  WHERE i.sub_account_id = p_sub_account_id AND i.token = p_token;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.student_invite_join(p_sub_account_id uuid, p_contact_id uuid, p_token text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_id uuid;
BEGIN
  SELECT i.id INTO v_id FROM public.community_invites i JOIN public.communities c ON c.id = i.community_id AND app.in_portal(c.portal_id)
  WHERE i.sub_account_id = p_sub_account_id AND i.token = p_token;
  IF v_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.contacts WHERE id = p_contact_id AND sub_account_id = p_sub_account_id) THEN
    RETURN 'invalid';
  END IF;
  RETURN app.invite_admit(v_id, p_contact_id);
END;
$$;
--> statement-breakpoint

-- The portal's look: its own Branding, then the brand kit, then the agency.
CREATE OR REPLACE FUNCTION app.portal_look(p_sub_account_id uuid, p_fallback_only boolean DEFAULT false) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'name', coalesce(nullif(btrim(p.portal_name), ''), nullif(btrim(k.business_name), ''), s.name),
    'tagline', coalesce(nullif(btrim(p.tagline), ''), nullif(btrim(k.tagline), '')),
    'logo_url', coalesce(p.logo_url,
      CASE WHEN btrim(t.logo_url) ~* '^https?://' THEN btrim(t.logo_url) END,
      CASE WHEN btrim(a.branding ->> 'logoUrl') ~* '^https?://' THEN btrim(a.branding ->> 'logoUrl') END),
    'logo_dark_url', coalesce(p.logo_dark_url, CASE WHEN btrim(t.logo_url_dark) ~* '^https://' THEN btrim(t.logo_url_dark) END),
    'icon_url', p.icon_url,
    'cover_url', p.cover_url,
    'welcome_banner_url', p.welcome_banner_url,
    'login_background_url', p.login_background_url,
    'og_image_url', p.og_image_url,
    'brand_color', coalesce(p.brand_color,
      CASE WHEN k.colors[1] ~ '^#[0-9a-f]{6}$' THEN k.colors[1] END,
      CASE WHEN lower(a.branding ->> 'primaryColor') ~ '^#[0-9a-f]{6}$' THEN lower(a.branding ->> 'primaryColor') END),
    'accent_color', coalesce(p.accent_color, CASE WHEN k.colors[2] ~ '^#[0-9a-f]{6}$' THEN k.colors[2] END),
    'default_theme', coalesce(p.default_theme, 'light'),
    'font', p.font,
    'member_alias', nullif(btrim(p.member_alias), ''),
    'team_alias', nullif(btrim(p.team_alias), ''),
    'welcome_message', nullif(btrim(p.welcome_message), ''),
    'privacy_url', k.privacy_url,
    'terms_url', k.terms_url)
  FROM public.sub_accounts s
  JOIN public.agencies a ON a.id = s.agency_id
  LEFT JOIN public.portal_settings p ON p.portal_id = app.portal_or_first(s.id) AND p.sub_account_id = s.id AND NOT p_fallback_only
  LEFT JOIN public.tax_profiles t ON t.sub_account_id = s.id
  LEFT JOIN public.brand_kits k ON k.sub_account_id = s.id
  WHERE s.id = p_sub_account_id AND s.deleted_at IS NULL;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.portal_about(p_sub_account_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE ps public.portal_settings; g public.communities; v_portal uuid := app.portal_or_first(p_sub_account_id);
BEGIN
  SELECT * INTO ps FROM public.portal_settings WHERE portal_id = v_portal AND sub_account_id = p_sub_account_id;
  IF NOT FOUND OR NOT ps.about_page OR NOT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = p_sub_account_id AND s.deleted_at IS NULL) THEN
    RETURN NULL;
  END IF;
  SELECT * INTO g FROM public.communities WHERE portal_id = v_portal AND kind = 'general';
  RETURN jsonb_build_object(
    'text', nullif(btrim(ps.about_text), ''),
    'members', (SELECT count(*) FROM app.portal_members_of(p_sub_account_id, v_portal) pm
                JOIN public.contacts c ON c.id = pm.contact_id AND c.team_user_id IS NULL),
    'join_mode', CASE WHEN g.status = 'published' THEN g.join_mode ELSE 'closed' END,
    'questions', CASE WHEN g.status = 'published' AND g.join_mode = 'request' THEN to_jsonb(g.join_questions) ELSE '[]'::jsonb END,
    'courses', coalesce((SELECT jsonb_agg(jsonb_build_object('id', co.id, 'title', co.title, 'description', left(co.description, 300),
        'cover_url', co.cover_image_url, 'lessons', (SELECT count(*) FROM public.course_lessons l WHERE l.course_id = co.id),
        'offers', app.access_offers(p_sub_account_id, co.id, NULL)) ORDER BY co.created_at)
      FROM public.courses co WHERE co.sub_account_id = p_sub_account_id AND co.portal_id = v_portal AND co.status = 'published'), '[]'::jsonb),
    'groups', coalesce((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'description', left(x.description, 300),
        'icon_url', x.icon_url, 'cover_url', x.cover_image_url) ORDER BY x.position, x.created_at)
      FROM public.communities x WHERE x.sub_account_id = p_sub_account_id AND x.portal_id = v_portal AND x.kind = 'group' AND x.status = 'published'
        AND (x.course_id IS NULL OR EXISTS (SELECT 1 FROM public.courses gc WHERE gc.id = x.course_id AND gc.status = 'published'))), '[]'::jsonb),
    -- The next 5 events, a repeating one once, at its next start.
    'events', coalesce((SELECT jsonb_agg(jsonb_build_object('title', e.title, 'starts_at', e.next_at, 'duration_minutes', e.duration_minutes,
        'repeat', e.repeat) ORDER BY e.next_at)
      FROM (SELECT e.*, n.at AS next_at FROM public.community_events e
            JOIN public.communities x ON x.id = e.community_id AND x.status = 'published' AND x.portal_id = v_portal
            JOIN public.sub_accounts s ON s.id = e.sub_account_id
            CROSS JOIN LATERAL (SELECT min(o.at) AS at FROM app.event_occurrences(e.starts_at, e.duration_minutes, e.repeat,
              e.repeat_until, e.skipped_dates, s.timezone, now(), greatest(now(), e.starts_at) + interval '400 days') AS o(at) WHERE o.at > now()) n
            WHERE e.sub_account_id = p_sub_account_id AND n.at IS NOT NULL ORDER BY n.at LIMIT 5) e), '[]'::jsonb));
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.portal_join(p_sub_account_id uuid, p_first_name text, p_last_name text, p_email text, p_answers text[]) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  g public.communities;
  v_email text := nullif(lower(btrim(p_email)), '');
  v_contact uuid;
  v_status text;
  v_answers text[] := '{}';
  v_portal uuid := app.portal_or_first(p_sub_account_id);
  i int;
BEGIN
  IF v_email IS NULL OR v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' OR length(v_email) > 254 THEN
    RAISE EXCEPTION 'enter a valid email' USING ERRCODE = '22023';
  END IF;
  SELECT cm.* INTO g FROM public.communities cm JOIN public.portal_settings ps ON ps.portal_id = cm.portal_id AND ps.about_page
  WHERE cm.sub_account_id = p_sub_account_id AND cm.portal_id = v_portal AND cm.kind = 'general' AND cm.status = 'published' AND cm.join_mode <> 'closed';
  IF NOT FOUND THEN
    RETURN 'closed';
  END IF;
  IF g.join_mode = 'request' THEN
    FOR i IN 1 .. cardinality(g.join_questions) LOOP
      IF coalesce(cardinality(p_answers), 0) < i OR length(btrim(coalesce(p_answers[i], ''))) = 0 OR length(p_answers[i]) > 1000 THEN
        RAISE EXCEPTION 'answer every question' USING ERRCODE = '22023';
      END IF;
      v_answers := v_answers || btrim(p_answers[i]);
    END LOOP;
  END IF;

  v_contact := app.match_contact(p_sub_account_id, v_email, NULL);
  IF v_contact IS NULL THEN
    INSERT INTO public.contacts (agency_id, sub_account_id, first_name, last_name, email, source)
    VALUES (g.agency_id, p_sub_account_id, left(nullif(btrim(p_first_name), ''), 100), left(nullif(btrim(p_last_name), ''), 100), v_email, 'Community: About page')
    RETURNING id INTO v_contact;
  END IF;
  IF EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = v_contact AND (c.portal_blocked_at IS NOT NULL OR c.team_user_id IS NOT NULL)) THEN
    RETURN 'closed';
  END IF;
  IF app.portal_has_access(p_sub_account_id, v_contact, v_portal) THEN
    RETURN 'member';
  END IF;
  SELECT status INTO v_status FROM public.community_members WHERE community_id = g.id AND contact_id = v_contact;
  IF v_status = 'removed' THEN
    RETURN 'closed';
  END IF;

  IF g.join_mode = 'open' THEN
    INSERT INTO public.community_members (agency_id, sub_account_id, community_id, contact_id, source)
    VALUES (g.agency_id, p_sub_account_id, g.id, v_contact, 'join')
    ON CONFLICT (community_id, contact_id) DO UPDATE SET status = 'active' WHERE public.community_members.status <> 'removed';
    PERFORM app.portal_about_count(p_sub_account_id, 'join');
    RETURN 'joined';
  END IF;
  IF EXISTS (SELECT 1 FROM public.community_join_requests WHERE community_id = g.id AND contact_id = v_contact) THEN
    RETURN 'pending';
  END IF;
  INSERT INTO public.community_join_requests (agency_id, sub_account_id, community_id, contact_id, questions, answers)
  VALUES (g.agency_id, p_sub_account_id, g.id, v_contact, g.join_questions, v_answers)
  ON CONFLICT (community_id, contact_id) DO NOTHING;
  PERFORM app.portal_about_count(p_sub_account_id, 'request');
  RETURN 'requested';
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.student_onboarding(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE ps public.portal_settings; mp public.member_profiles; c record; v_welcome jsonb; v_guidelines jsonb; v_checklist jsonb;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN
    RETURN NULL;
  END IF;
  SELECT agency_id, team_user_id INTO c FROM public.contacts WHERE id = p_contact_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND OR c.team_user_id IS NOT NULL THEN
    RETURN NULL;
  END IF;
  SELECT * INTO ps FROM public.portal_settings WHERE portal_id = app.portal_or_first(p_sub_account_id) AND sub_account_id = p_sub_account_id;
  IF NOT FOUND OR NOT (ps.welcome_popup OR ps.guidelines IS NOT NULL OR ps.checklist) THEN
    RETURN NULL;
  END IF;
  SELECT * INTO mp FROM public.member_profiles WHERE contact_id = p_contact_id;
  IF NOT FOUND THEN
    INSERT INTO public.member_profiles (agency_id, sub_account_id, contact_id, onboarded_at)
    VALUES (c.agency_id, p_sub_account_id, p_contact_id, now()) RETURNING * INTO mp;
  ELSIF mp.onboarded_at IS NULL THEN
    UPDATE public.member_profiles SET onboarded_at = now() WHERE id = mp.id RETURNING * INTO mp;
  END IF;

  IF ps.welcome_popup AND mp.welcomed_at IS NULL THEN
    -- Without its own text, the pop-up uses Branding's welcome message.
    v_welcome := jsonb_build_object('title', ps.welcome_title, 'text', coalesce(ps.welcome_text, ps.welcome_message));
  END IF;
  IF ps.guidelines IS NOT NULL AND (mp.guidelines_accepted_at IS NULL OR mp.guidelines_accepted_at < ps.guidelines_updated_at) THEN
    v_guidelines := jsonb_build_object('text', ps.guidelines, 'changed', mp.guidelines_accepted_at IS NOT NULL);
  END IF;
  IF ps.checklist AND mp.checklist_closed_at IS NULL AND mp.onboarded_at > now() - interval '7 days' THEN
    SELECT jsonb_agg(jsonb_build_object('key', i.key, 'done', i.done) ORDER BY i.n) INTO v_checklist
    FROM (
      SELECT 1 AS n, 'guidelines' AS key, v_guidelines IS NULL AS done WHERE ps.guidelines IS NOT NULL
      UNION ALL SELECT 2, 'profile', mp.bio IS NOT NULL
      UNION ALL SELECT 3, 'post', EXISTS (SELECT 1 FROM public.community_posts p WHERE p.sub_account_id = p_sub_account_id AND p.author_contact_id = p_contact_id)
      -- Started a course: a finished lesson or some of a lesson's video watched. Only for members with a course.
      UNION ALL SELECT 4, 'course', EXISTS (
          SELECT 1 FROM public.lesson_progress lp JOIN public.course_enrollments e ON e.id = lp.enrollment_id
          WHERE e.sub_account_id = p_sub_account_id AND e.contact_id = p_contact_id)
        OR EXISTS (
          SELECT 1 FROM public.lesson_watch_stats w JOIN public.course_enrollments e ON e.id = w.enrollment_id
          WHERE e.sub_account_id = p_sub_account_id AND e.contact_id = p_contact_id)
      WHERE EXISTS (SELECT 1 FROM public.course_enrollments e WHERE e.sub_account_id = p_sub_account_id AND e.contact_id = p_contact_id AND e.status = 'active')
      -- Joined a live call: only once the account has an event in a space the member is in.
      UNION ALL SELECT 5, 'live_call', mp.first_live_call_at IS NOT NULL
      WHERE EXISTS (SELECT 1 FROM public.community_events ev WHERE ev.sub_account_id = p_sub_account_id
        AND app.community_is_member(p_sub_account_id, p_contact_id, ev.community_id))
    ) i;
    -- Everything done: it goes away.
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_checklist) x WHERE NOT (x ->> 'done')::boolean) THEN
      v_checklist := NULL;
    END IF;
  END IF;
  IF v_welcome IS NULL AND v_guidelines IS NULL AND v_checklist IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object('welcome', v_welcome, 'guidelines', v_guidelines, 'checklist', v_checklist);
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.student_onboarding_done(p_sub_account_id uuid, p_contact_id uuid, p_what text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record;
BEGIN
  IF p_what NOT IN ('welcome', 'guidelines', 'checklist') OR NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN
    RETURN false;
  END IF;
  SELECT agency_id INTO c FROM public.contacts WHERE id = p_contact_id AND sub_account_id = p_sub_account_id AND team_user_id IS NULL;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF p_what = 'guidelines' AND NOT EXISTS (SELECT 1 FROM public.portal_settings WHERE portal_id = app.portal_or_first(p_sub_account_id)
      AND sub_account_id = p_sub_account_id AND guidelines IS NOT NULL) THEN
    RETURN false;
  END IF;
  INSERT INTO public.member_profiles AS mp (agency_id, sub_account_id, contact_id, onboarded_at, welcomed_at, guidelines_accepted_at, checklist_closed_at)
  VALUES (c.agency_id, p_sub_account_id, p_contact_id, now(),
    CASE WHEN p_what = 'welcome' THEN now() END, CASE WHEN p_what = 'guidelines' THEN now() END, CASE WHEN p_what = 'checklist' THEN now() END)
  ON CONFLICT (contact_id) DO UPDATE SET
    welcomed_at = CASE WHEN p_what = 'welcome' THEN coalesce(mp.welcomed_at, now()) ELSE mp.welcomed_at END,
    guidelines_accepted_at = CASE WHEN p_what = 'guidelines' THEN now() ELSE mp.guidelines_accepted_at END,
    checklist_closed_at = CASE WHEN p_what = 'checklist' THEN coalesce(mp.checklist_closed_at, now()) ELSE mp.checklist_closed_at END;
  RETURN true;
END;
$$;
--> statement-breakpoint

-- Addresses. portal_route and resolve_domain return the portal too (an archived portal has no address).
DROP FUNCTION app.portal_route(text);
--> statement-breakpoint
CREATE FUNCTION app.portal_route(p_key text) RETURNS TABLE (sub_account_id uuid, slug text, portal_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN QUERY SELECT po.sub_account_id, p.slug, po.id FROM public.portals po LEFT JOIN public.portal_settings p ON p.portal_id = po.id
      WHERE po.id = p_key::uuid AND po.status = 'active' AND app.sub_account_live(po.sub_account_id);
  ELSIF p_key ~ '^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$' THEN
    RETURN QUERY SELECT p.sub_account_id, p.slug, po.id FROM public.portal_settings p JOIN public.portals po ON po.id = p.portal_id
      WHERE p.slug = p_key AND po.status = 'active' AND app.sub_account_live(p.sub_account_id);
  END IF;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.portal_route(text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.portal_route(text) TO anon, authenticated, app_service;
--> statement-breakpoint
DROP FUNCTION app.resolve_domain(text);
--> statement-breakpoint
CREATE FUNCTION app.resolve_domain(p_hostname text)
 RETURNS TABLE(sub_account_id uuid, home_slug text, purpose text, portal_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT d.sub_account_id, p.slug, d.purpose, d.portal_id
  FROM public.domains d
  LEFT JOIN public.pages p ON p.id = d.home_page_id
  LEFT JOIN public.portals po ON po.id = d.portal_id
  WHERE d.hostname = lower(p_hostname) AND app.sub_account_live(d.sub_account_id)
    AND (d.purpose <> 'portal' OR po.status = 'active');
$function$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.resolve_domain(text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.resolve_domain(text) TO anon, authenticated;
--> statement-breakpoint
-- Where a portal lives (see 0957): its own portal domain, else a site domain or the agency's app domain with
-- /learn/<slug or portal id>, else that path. An account's id is its first portal's.
DROP FUNCTION app.portal_address(uuid);
--> statement-breakpoint
DROP FUNCTION app.portal_address_of(uuid);
--> statement-breakpoint
CREATE FUNCTION app.portal_address_of(p_portal_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(
    (SELECT 'https://' || d.hostname FROM public.domains d
      WHERE d.portal_id = po.id AND d.status = 'active' AND d.purpose = 'portal' AND d.hostname ~ '^[a-z0-9.-]+$'
      ORDER BY d.created_at LIMIT 1),
    (SELECT 'https://' || d.hostname FROM public.domains d
      WHERE d.sub_account_id = s.id AND d.status = 'active' AND d.purpose = 'site' AND d.hostname ~ '^[a-z0-9.-]+$'
      ORDER BY d.created_at LIMIT 1) || l.path,
    (SELECT 'https://' || lower(btrim(a.branding ->> 'appDomain')) FROM public.agencies a
      WHERE a.id = s.agency_id AND a.branding ->> 'appDomainStatus' = 'active' AND lower(btrim(a.branding ->> 'appDomain')) ~ '^[a-z0-9.-]+$') || l.path,
    l.path)
  FROM public.portals po
  JOIN public.sub_accounts s ON s.id = po.sub_account_id
  LEFT JOIN public.portal_settings p ON p.portal_id = po.id
  CROSS JOIN LATERAL (SELECT '/learn/' || coalesce(p.slug, po.id::text) AS path) l
  WHERE po.id = p_portal_id AND s.deleted_at IS NULL;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.portal_address_of(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.portal_address_of(uuid) TO app_service;
--> statement-breakpoint
CREATE FUNCTION app.portal_address(p_portal_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.portal_address_of(po.id) FROM public.portals po
  WHERE po.id = p_portal_id AND (app.has_module(po.sub_account_id, 'courses') OR app.has_module(po.sub_account_id, 'community'));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.portal_address(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.portal_address(uuid) TO authenticated;
--> statement-breakpoint

-- An emailed announcement links to the post in its own portal.
CREATE OR REPLACE FUNCTION app.community_announce(p_post_id uuid, p_origin text) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE p record; cm record; v_b uuid; v_count int; v_link text; v_base text;
BEGIN
  SELECT * INTO p FROM public.community_posts WHERE id = p_post_id FOR UPDATE;
  IF NOT FOUND OR NOT app.can_manage_sub_account(p.sub_account_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p.author_user_id IS NULL THEN RAISE EXCEPTION 'only the team''s posts can be emailed' USING ERRCODE = '22023'; END IF;
  IF p.broadcast_id IS NOT NULL THEN RAISE EXCEPTION 'this post has already been emailed' USING ERRCODE = '22023'; END IF;
  SELECT * INTO cm FROM public.communities WHERE id = p.community_id;
  IF cm.status <> 'published' THEN RAISE EXCEPTION 'publish the community first' USING ERRCODE = '22023'; END IF;
  SELECT count(*) INTO v_count FROM app.community_audience(cm.id);
  IF v_count = 0 THEN RETURN 0; END IF;
  v_base := coalesce(app.portal_address_of(cm.portal_id), '/learn/' || cm.portal_id);
  IF v_base !~ '^https://' THEN
    v_base := rtrim(left(p_origin, 200), '/') || v_base;
  END IF;
  v_link := v_base || '/community/' || p.community_id || '/p/' || p.id;
  INSERT INTO public.broadcasts (agency_id, sub_account_id, name, channel, subject, body, status, origin, recipients, started_at, created_by)
  VALUES (p.agency_id, p.sub_account_id, left('Announcement: ' || coalesce(p.title, left(p.body, 60)), 200), 'email',
    left(coalesce(p.title, cm.name || ': a new announcement'), 200),
    left(p.body, 18000) || E'\n\nOpen it in the community: ' || v_link, 'sending', left(p_origin, 200), v_count, now(), auth.uid())
  RETURNING id INTO v_b;
  INSERT INTO public.broadcast_recipients (agency_id, sub_account_id, broadcast_id, contact_id, email)
  SELECT p.agency_id, p.sub_account_id, v_b, a.contact_id, a.email FROM app.community_audience(cm.id) a
  ON CONFLICT (broadcast_id, contact_id) DO NOTHING;
  UPDATE public.community_posts SET broadcast_id = v_b WHERE id = p.id;
  RETURN v_count;
END; $$;
--> statement-breakpoint

-- For the server's own sends and checks (app_service; tables aren't readable there).
-- Which portal a community, course or community event belongs to.
CREATE FUNCTION app.portal_of(p_kind text, p_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE p_kind
    WHEN 'community' THEN (SELECT x.portal_id FROM public.communities x WHERE x.id = p_id)
    WHEN 'course' THEN (SELECT co.portal_id FROM public.courses co WHERE co.id = p_id)
    WHEN 'event' THEN (SELECT x.portal_id FROM public.community_events e JOIN public.communities x ON x.id = e.community_id WHERE e.id = p_id)
  END;
$$;
--> statement-breakpoint
-- Whether a portal is one of the account's live ones (a checkout's way back to the portal).
CREATE FUNCTION app.portal_in_account(p_portal_id uuid, p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.portals po WHERE po.id = p_portal_id AND po.sub_account_id = p_sub_account_id AND po.status = 'active');
$$;
--> statement-breakpoint
-- Someone in the account who asked to sign in to the portal named in this transaction but isn't one of its members: the
-- "no access yet" email goes to them (never to people who aren't contacts, the team, or people blocked from the portal).
CREATE FUNCTION app.portal_no_access(p_sub_account_id uuid, p_email text) RETURNS TABLE (contact_id uuid, first_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.id, c.first_name FROM public.contacts c
  WHERE c.sub_account_id = p_sub_account_id AND lower(c.email) = lower(btrim(p_email)) AND c.team_user_id IS NULL
    AND c.portal_blocked_at IS NULL AND c.unsubscribed_at IS NULL
    AND app.current_portal() IS NOT NULL AND NOT app.student_has_access(p_sub_account_id, c.id)
  ORDER BY c.created_at LIMIT 1;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.portal_of(text, uuid), app.portal_in_account(uuid, uuid), app.portal_no_access(uuid, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.portal_of(text, uuid), app.portal_in_account(uuid, uuid), app.portal_no_access(uuid, text) TO app_service;
--> statement-breakpoint

-- The Members directory: the portal's main community and its own people.
CREATE OR REPLACE FUNCTION app.member_directory(p_sub_account_id uuid, p_viewer uuid, p_q text, p_filter text, p_sort text,
  p_limit integer, p_offset integer, p_only uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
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
  )
  SELECT jsonb_build_object(
    'filter', v_filter, 'sort', v_sort, 'offset', v_offset, 'limit', v_limit,
    'community', (SELECT jsonb_build_object('id', c.id, 'name', c.name, 'description', c.description, 'cover_image_url', c.cover_image_url)
      FROM public.communities c WHERE c.sub_account_id = p_sub_account_id AND c.portal_id = app.portal_or_first(p_sub_account_id) AND c.kind = 'general'),
    'counts', (SELECT jsonb_build_object('members', count(*), 'admins', count(*) FILTER (WHERE d.staff), 'team', count(*) FILTER (WHERE d.staff),
      'online', count(*) FILTER (WHERE d.online)) FROM d),
    'total', (SELECT count(*) FROM f),
    'members', coalesce((SELECT jsonb_agg(jsonb_build_object('contact_id', f.contact_id, 'name', f.name, 'handle', f.handle,
        'role', f.role, 'team', f.team, 'points', f.points, 'level', app.community_level(f.points), 'headline', f.headline,
        'bio', f.bio, 'link', f.link, 'links', f.links, 'location', f.location, 'avatar_url', f.avatar_url,
        'joined_at', f.joined_at, 'last_active', f.last_active, 'online', f.online,
        'me', p_viewer IS NOT NULL AND f.contact_id = p_viewer) ORDER BY f.rn)
      FROM f WHERE f.rn > v_offset AND f.rn <= v_offset + v_limit), '[]'::jsonb)
  ) INTO v;
  RETURN v;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.portal_directory(p_sub_account_id uuid)
RETURNS TABLE(contact_id uuid, team boolean, role text, name text, handle text, points integer, bio text, link text,
  location text, avatar_url text, joined_at timestamptz, last_active timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH g AS (
    SELECT c.id FROM public.communities c WHERE c.sub_account_id = p_sub_account_id AND c.portal_id = app.portal_or_first(p_sub_account_id) AND c.kind = 'general'
  ), pts AS (
    SELECT p.contact_id, p.points FROM app.community_points(p_sub_account_id, '-infinity') p
  ), d AS (
    SELECT pp.contact_id, pp.team, app.member_full_name(pp.contact_id) AS name,
      (SELECT app.community_role(g.id, pp.contact_id) FROM g) AS role
    FROM app.portal_people(p_sub_account_id) pp
  )
  SELECT d.contact_id, d.team,
    coalesce(d.role, CASE WHEN d.team THEN 'team' END),
    d.name,
    coalesce(nullif(trim(BOTH '-' FROM regexp_replace(lower(d.name), '[^a-z0-9]+', '-', 'g')), ''), 'member')
      || '-' || left(replace(d.contact_id::text, '-', ''), 4),
    coalesce(pts.points, 0)::int, mp.bio, mp.link, mp.location, mp.avatar_url,
    least((SELECT min(e.enrolled_at) FROM public.course_enrollments e WHERE e.contact_id = d.contact_id AND e.status = 'active'),
          (SELECT min(cm.joined_at) FROM public.community_members cm WHERE cm.contact_id = d.contact_id AND cm.status = 'active')),
    greatest(mp.last_active_at, (SELECT max(v.last_at) FROM public.portal_visits v WHERE v.contact_id = d.contact_id))
  FROM d
  LEFT JOIN pts ON pts.contact_id = d.contact_id
  LEFT JOIN public.member_profiles mp ON mp.contact_id = d.contact_id;
$$;

