ALTER TABLE "member_profiles" ADD COLUMN "avatar_url" text;--> statement-breakpoint
ALTER TABLE "member_profiles" ADD CONSTRAINT "member_profiles_avatar_check" CHECK ("member_profiles"."avatar_url" is null or ("member_profiles"."avatar_url" ~ '^https://[^[:space:]"<>]+$' and length("member_profiles"."avatar_url") <= 1000));--> statement-breakpoint

-- Members tab v2 (docs/COMMUNITY.md "Members tab"): profile photos, full names on the Members tab and profile pages, the
-- team chip called "Admins" (filter 'admins'; 'team' still works), and a fuller profile page: the groups and courses the
-- person shares with the viewer and their recent posts in communities the viewer can open.
--
-- Additive: a column and its check, an audit trigger, new functions; app.portal_directory (internal, no grants) is
-- dropped and made again with the photo; app.member_directory, app.student_member and app.student_profile are replaced
-- (same signatures and grants). Posts, comments and the leaderboard keep app.member_display_name ("Google R").

-- A new photo is audited like the rest of the profile.
CREATE TRIGGER audit_avatar AFTER UPDATE OF avatar_url ON public.member_profiles FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

-- The person's full name for the Members tab and their profile: the team's from their app login, a member's first and
-- last name, else the short name (app.member_display_name).
CREATE FUNCTION app.member_full_name(p_contact_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(
    (SELECT nullif(trim(regexp_replace(coalesce(p.full_name, ''), '\s+', ' ', 'g')), '')
      FROM public.contacts c JOIN public.profiles p ON p.id = c.team_user_id WHERE c.id = p_contact_id),
    (SELECT nullif(trim(regexp_replace(concat_ws(' ', first_name, last_name), '\s+', ' ', 'g')), '') FROM public.contacts WHERE id = p_contact_id),
    app.member_display_name(p_contact_id));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.member_full_name(uuid) FROM public, anon, authenticated;
--> statement-breakpoint

-- Everyone on the Members tab, now with their full name (and the @handle made from it) and photo. Internal: no grants.
DROP FUNCTION app.portal_directory(uuid);
--> statement-breakpoint
CREATE FUNCTION app.portal_directory(p_sub_account_id uuid)
RETURNS TABLE(contact_id uuid, team boolean, role text, name text, handle text, points integer, bio text, link text,
  location text, avatar_url text, joined_at timestamptz, last_active timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH g AS (
    SELECT c.id FROM public.communities c WHERE c.sub_account_id = p_sub_account_id AND c.kind = 'general' ORDER BY c.created_at LIMIT 1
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
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.portal_directory(uuid) FROM public, anon, authenticated;
--> statement-breakpoint

-- The directory as JSON, now with each person's photo and an 'admins' count (the same number as 'team', which stays for
-- older callers). p_filter 'admins' or 'team': owners, admins, moderators and the team's portal access.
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
    SELECT x.*, (x.team OR x.role IN ('owner', 'admin', 'moderator')) AS staff, coalesce(x.last_active > v_online, false) AS online
    FROM app.portal_directory(p_sub_account_id) x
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
        OR position(v_q IN lower(coalesce(d.location, ''))) > 0)
  )
  SELECT jsonb_build_object(
    'filter', v_filter, 'sort', v_sort, 'offset', v_offset, 'limit', v_limit,
    'community', (SELECT jsonb_build_object('id', c.id, 'name', c.name, 'description', c.description, 'cover_image_url', c.cover_image_url)
      FROM public.communities c WHERE c.sub_account_id = p_sub_account_id AND c.kind = 'general' ORDER BY c.created_at LIMIT 1),
    'counts', (SELECT jsonb_build_object('members', count(*), 'admins', count(*) FILTER (WHERE d.staff), 'team', count(*) FILTER (WHERE d.staff),
      'online', count(*) FILTER (WHERE d.online)) FROM d),
    'total', (SELECT count(*) FROM f),
    'members', coalesce((SELECT jsonb_agg(jsonb_build_object('contact_id', f.contact_id, 'name', f.name, 'handle', f.handle,
        'role', f.role, 'team', f.team, 'points', f.points, 'level', app.community_level(f.points), 'bio', f.bio, 'link', f.link,
        'location', f.location, 'avatar_url', f.avatar_url, 'joined_at', f.joined_at, 'last_active', f.last_active, 'online', f.online,
        'me', p_viewer IS NOT NULL AND f.contact_id = p_viewer) ORDER BY f.rn)
      FROM f WHERE f.rn > v_offset AND f.rn <= v_offset + v_limit), '[]'::jsonb)
  ) INTO v;
  RETURN v;
END; $$;
--> statement-breakpoint

-- What a profile page adds to the card: the person's groups (the main community first) and courses, and their 10 latest
-- posts with counts. With a viewer (the portal), only groups and courses the viewer is in too, and posts in communities
-- the viewer can open; without one (the team), all of them. Internal: no grants (callers check access).
CREATE FUNCTION app.member_profile_details(p_sub_account_id uuid, p_viewer uuid, p_member uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH cms AS (
    SELECT cm.id, cm.name, cm.kind, cm.icon_url, cm.position, cm.created_at
    FROM public.communities cm
    WHERE cm.sub_account_id = p_sub_account_id AND cm.status = 'published'
      AND app.community_is_member(p_sub_account_id, p_member, cm.id)
      AND (p_viewer IS NULL OR app.community_is_member(p_sub_account_id, p_viewer, cm.id))
  ), posts AS (
    SELECT p.id, p.community_id, p.title, p.body, p.image_url, p.comment_count, p.like_count, p.created_at
    FROM public.community_posts p
    WHERE p.sub_account_id = p_sub_account_id AND p.author_contact_id = p_member
      AND (p_viewer IS NULL OR p.community_id IN (SELECT id FROM cms)
        OR app.community_is_member(p_sub_account_id, p_viewer, p.community_id))
  )
  SELECT jsonb_build_object(
    'communities', coalesce((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'kind', c.kind, 'icon_url', c.icon_url)
        ORDER BY c.kind = 'general' DESC, c.position, c.created_at) FROM cms c), '[]'::jsonb),
    'courses', coalesce((SELECT jsonb_agg(jsonb_build_object('id', co.id, 'title', co.title, 'cover_image_url', co.cover_image_url) ORDER BY e.enrolled_at)
        FROM public.course_enrollments e JOIN public.courses co ON co.id = e.course_id
        WHERE e.sub_account_id = p_sub_account_id AND e.contact_id = p_member AND e.status = 'active' AND co.status = 'published'
          AND (p_viewer IS NULL OR EXISTS (SELECT 1 FROM public.course_enrollments v
            WHERE v.course_id = co.id AND v.contact_id = p_viewer AND v.status = 'active'))), '[]'::jsonb),
    'post_count', (SELECT count(*) FROM posts),
    'comment_count', (SELECT count(*) FROM public.community_comments cc JOIN public.community_posts cp ON cp.id = cc.post_id
      WHERE cc.sub_account_id = p_sub_account_id AND cc.author_contact_id = p_member
        AND (p_viewer IS NULL OR cp.community_id IN (SELECT id FROM cms) OR app.community_is_member(p_sub_account_id, p_viewer, cp.community_id))),
    'likes_received', (SELECT coalesce(sum(like_count), 0) FROM posts),
    'posts', coalesce((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'community_id', x.community_id,
        'community_name', (SELECT cm.name FROM public.communities cm WHERE cm.id = x.community_id), 'title', x.title,
        'body', left(x.body, 240), 'image_url', x.image_url, 'comment_count', x.comment_count, 'like_count', x.like_count,
        'created_at', x.created_at) ORDER BY x.created_at DESC)
      FROM (SELECT * FROM posts ORDER BY created_at DESC LIMIT 10) x), '[]'::jsonb));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.member_profile_details(uuid, uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint

-- One person's profile page in the portal: their card with the details above, or null when they aren't on the Members tab.
CREATE OR REPLACE FUNCTION app.student_member(p_sub_account_id uuid, p_contact_id uuid, p_member_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v jsonb;
BEGIN
  IF p_member_id IS NULL OR NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN NULL; END IF;
  v := app.member_directory(p_sub_account_id, p_contact_id, NULL, 'all', 'recent', 1, 0, p_member_id) -> 'members' -> 0;
  IF v IS NULL THEN RETURN NULL; END IF;
  RETURN v || app.member_profile_details(p_sub_account_id, p_contact_id, p_member_id);
END; $$;
--> statement-breakpoint

-- The same profile for the team (MCP get_portal_member): people with Courses or Community in the account.
CREATE FUNCTION app.team_member(p_sub_account_id uuid, p_member_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT (app.can(p_sub_account_id, 'courses.view') OR app.can(p_sub_account_id, 'community.view')) THEN
    RAISE EXCEPTION 'You need Courses or Community in this account to see its members.' USING ERRCODE = '42501';
  END IF;
  IF p_member_id IS NULL THEN RETURN NULL; END IF;
  v := app.member_directory(p_sub_account_id, NULL, NULL, 'all', 'recent', 1, 0, p_member_id) -> 'members' -> 0;
  IF v IS NULL THEN RETURN NULL; END IF;
  RETURN v || app.member_profile_details(p_sub_account_id, NULL, p_member_id);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.team_member(uuid, uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.team_member(uuid, uuid) TO authenticated;
--> statement-breakpoint

-- My profile: the member's own settings, now with their full name and photo.
CREATE OR REPLACE FUNCTION app.student_profile(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN NULL ELSE (
    SELECT jsonb_build_object('name', app.member_display_name(p_contact_id), 'full_name', app.member_full_name(p_contact_id),
      'bio', mp.bio, 'link', mp.link, 'location', mp.location, 'avatar_url', mp.avatar_url,
      'notify_replies', coalesce(mp.notify_replies, true), 'notify_announcements', coalesce(mp.notify_announcements, true),
      'notify_unlocks', coalesce(mp.notify_unlocks, true),
      'points', pts.points, 'level', app.community_level(pts.points))
    FROM (SELECT coalesce((SELECT p.points FROM app.community_points(p_sub_account_id, '-infinity') p WHERE p.contact_id = p_contact_id), 0) AS points) pts
    LEFT JOIN public.member_profiles mp ON mp.contact_id = p_contact_id AND mp.sub_account_id = p_sub_account_id) END;
$$;
--> statement-breakpoint

-- Sets (or, with null, removes) the member's own photo, stored by the server after the signed student session (a square
-- WebP under media/<account>/community/<contact>/). Returns the photo it replaced, for the server to remove; null
-- without access.
CREATE FUNCTION app.student_save_avatar(p_sub_account_id uuid, p_contact_id uuid, p_url text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record; v_old text;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN NULL; END IF;
  IF p_url IS NOT NULL AND (p_url !~ '^https://[^[:space:]"<>]+$' OR length(p_url) > 1000
      OR position(('/storage/v1/object/public/media/' || p_sub_account_id || '/community/' || p_contact_id || '/') IN p_url) = 0) THEN
    RAISE EXCEPTION 'That photo can''t be used.' USING ERRCODE = '22023';
  END IF;
  SELECT agency_id, sub_account_id INTO c FROM public.contacts WHERE id = p_contact_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT avatar_url INTO v_old FROM public.member_profiles WHERE contact_id = p_contact_id;
  INSERT INTO public.member_profiles AS mp (agency_id, sub_account_id, contact_id, avatar_url)
  VALUES (c.agency_id, c.sub_account_id, p_contact_id, p_url)
  ON CONFLICT (contact_id) DO UPDATE SET avatar_url = excluded.avatar_url
  WHERE mp.avatar_url IS DISTINCT FROM excluded.avatar_url;
  RETURN jsonb_build_object('previous', v_old);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_save_avatar(uuid, uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_save_avatar(uuid, uuid, text) TO app_service;
