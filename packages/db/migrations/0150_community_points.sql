-- Member profiles: written only by the member portal (server functions); the team can read them.
ALTER TABLE public.member_profiles ADD CONSTRAINT member_profiles_contact_fk FOREIGN KEY (contact_id, sub_account_id)
  REFERENCES public.contacts (id, sub_account_id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE public.member_profiles ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY member_profiles_select ON public.member_profiles FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.member_profiles FROM anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OF bio, link, notify_replies, notify_announcements OR DELETE ON public.member_profiles FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.member_profiles FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint

-- Everyone who can open the portal's main community (the same people community_member_count counts).
CREATE FUNCTION app.portal_members(p_sub_account_id uuid) RETURNS TABLE (contact_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT e.contact_id FROM public.course_enrollments e JOIN public.courses co ON co.id = e.course_id
  WHERE e.sub_account_id = p_sub_account_id AND e.status = 'active' AND co.status = 'published'
  UNION
  SELECT m.contact_id FROM public.community_members m JOIN public.communities x ON x.id = m.community_id
  WHERE m.sub_account_id = p_sub_account_id AND m.status = 'active' AND x.status = 'published'
    AND (x.course_id IS NULL OR EXISTS (SELECT 1 FROM public.courses gc WHERE gc.id = x.course_id AND gc.status = 'published'));
$$;
--> statement-breakpoint

-- Points from activity since p_since: a post 2, a comment 1, a like on your post 1 (not your own),
-- a finished lesson 1. Taking it back (deleting, unliking, unticking) takes the points away.
CREATE FUNCTION app.community_points(p_sub_account_id uuid, p_since timestamptz) RETURNS TABLE (contact_id uuid, points int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.contact_id, sum(a.pts)::int FROM (
    SELECT p.author_contact_id, 2 FROM public.community_posts p
    WHERE p.sub_account_id = p_sub_account_id AND p.author_contact_id IS NOT NULL AND p.created_at >= p_since
    UNION ALL
    SELECT c.author_contact_id, 1 FROM public.community_comments c
    WHERE c.sub_account_id = p_sub_account_id AND c.author_contact_id IS NOT NULL AND c.created_at >= p_since
    UNION ALL
    SELECT p.author_contact_id, 1 FROM public.community_likes l JOIN public.community_posts p ON p.id = l.post_id
    WHERE l.sub_account_id = p_sub_account_id AND p.author_contact_id IS NOT NULL AND p.author_contact_id <> l.contact_id AND l.created_at >= p_since
    UNION ALL
    SELECT e.contact_id, 1 FROM public.lesson_progress lp JOIN public.course_enrollments e ON e.id = lp.enrollment_id
    WHERE lp.sub_account_id = p_sub_account_id AND lp.completed_at >= p_since
  ) a(contact_id, pts) GROUP BY a.contact_id;
$$;
--> statement-breakpoint

-- Levels 1-9 by all-time points (the same steps as packages/core LEVEL_POINTS).
CREATE FUNCTION app.community_level(p_points int) RETURNS int
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN p_points >= 33015 THEN 9 WHEN p_points >= 8015 THEN 8 WHEN p_points >= 2015 THEN 7 WHEN p_points >= 515 THEN 6
    WHEN p_points >= 155 THEN 5 WHEN p_points >= 65 THEN 4 WHEN p_points >= 20 THEN 3 WHEN p_points >= 5 THEN 2 ELSE 1 END;
$$;
--> statement-breakpoint

-- The name members see for each other: first name and last initial (as on posts).
CREATE FUNCTION app.member_display_name(p_contact_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((SELECT nullif(trim(concat_ws(' ', first_name, left(last_name, 1))), '') FROM public.contacts WHERE id = p_contact_id), 'Member');
$$;
--> statement-breakpoint

-- Leaderboard for the last 7 days, 30 days or all time: the top 20, the member's own points, level
-- and rank, and how many members are at each level.
CREATE FUNCTION app.student_leaderboard(p_sub_account_id uuid, p_contact_id uuid, p_period text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_since timestamptz := CASE p_period WHEN '7d' THEN now() - interval '7 days' WHEN '30d' THEN now() - interval '30 days' ELSE '-infinity'::timestamptz END;
  v jsonb;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN NULL; END IF;
  WITH m AS (SELECT pm.contact_id FROM app.portal_members(p_sub_account_id) pm),
  alltime AS (SELECT m.contact_id, coalesce(p.points, 0) AS pts FROM m LEFT JOIN app.community_points(p_sub_account_id, '-infinity') p ON p.contact_id = m.contact_id),
  period AS (SELECT m.contact_id, coalesce(p.points, 0) AS pts FROM m LEFT JOIN app.community_points(p_sub_account_id, v_since) p ON p.contact_id = m.contact_id),
  ranked AS (SELECT r.contact_id, r.pts, a.pts AS total, rank() OVER (ORDER BY r.pts DESC) AS rk FROM period r JOIN alltime a ON a.contact_id = r.contact_id)
  SELECT jsonb_build_object(
    'period', CASE WHEN p_period IN ('7d', '30d') THEN p_period ELSE 'all' END,
    'members', (SELECT count(*) FROM m),
    'top', coalesce((SELECT jsonb_agg(jsonb_build_object('contact_id', t.contact_id, 'name', app.member_display_name(t.contact_id), 'points', t.pts,
        'level', app.community_level(t.total), 'rank', t.rk, 'me', t.contact_id = p_contact_id) ORDER BY t.rk, t.contact_id)
      FROM (SELECT * FROM ranked WHERE pts > 0 ORDER BY pts DESC, contact_id LIMIT 20) t), '[]'::jsonb),
    'me', (SELECT jsonb_build_object('points', coalesce(r.total, 0), 'level', app.community_level(coalesce(r.total, 0)), 'period_points', coalesce(r.pts, 0),
        'rank', CASE WHEN r.pts > 0 THEN r.rk END) FROM (SELECT 1) one LEFT JOIN ranked r ON r.contact_id = p_contact_id),
    'levels', (SELECT jsonb_agg(jsonb_build_object('level', l, 'members', (SELECT count(*) FROM alltime a WHERE app.community_level(a.pts) = l)) ORDER BY l)
      FROM generate_series(1, 9) l)
  ) INTO v;
  RETURN v;
END; $$;
--> statement-breakpoint

-- The Members tab: everyone in the community, most active first; search by the name members see.
CREATE FUNCTION app.student_members(p_sub_account_id uuid, p_contact_id uuid, p_q text, p_limit int) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v jsonb; v_q text := lower(nullif(trim(coalesce(p_q, '')), ''));
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN NULL; END IF;
  WITH m AS (
    SELECT pm.contact_id, app.member_display_name(pm.contact_id) AS name, coalesce(p.points, 0) AS pts
    FROM app.portal_members(p_sub_account_id) pm LEFT JOIN app.community_points(p_sub_account_id, '-infinity') p ON p.contact_id = pm.contact_id
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM m),
    'members', coalesce((SELECT jsonb_agg(jsonb_build_object('contact_id', x.contact_id, 'name', x.name, 'points', x.pts, 'level', app.community_level(x.pts),
        'bio', x.bio, 'link', x.link, 'joined_at', x.joined_at, 'me', x.contact_id = p_contact_id) ORDER BY x.pts DESC, x.name)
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

CREATE FUNCTION app.student_profile(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN NULL ELSE (
    SELECT jsonb_build_object('name', app.member_display_name(p_contact_id), 'bio', mp.bio, 'link', mp.link,
      'notify_replies', coalesce(mp.notify_replies, true), 'notify_announcements', coalesce(mp.notify_announcements, true),
      'points', pts.points, 'level', app.community_level(pts.points))
    FROM (SELECT coalesce((SELECT p.points FROM app.community_points(p_sub_account_id, '-infinity') p WHERE p.contact_id = p_contact_id), 0) AS points) pts
    LEFT JOIN public.member_profiles mp ON mp.contact_id = p_contact_id AND mp.sub_account_id = p_sub_account_id) END;
$$;
--> statement-breakpoint

CREATE FUNCTION app.student_save_profile(p_sub_account_id uuid, p_contact_id uuid, p_bio text, p_link text, p_notify_replies boolean, p_notify_announcements boolean) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN false; END IF;
  SELECT agency_id, sub_account_id INTO c FROM public.contacts WHERE id = p_contact_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.member_profiles (agency_id, sub_account_id, contact_id, bio, link, notify_replies, notify_announcements)
  VALUES (c.agency_id, c.sub_account_id, p_contact_id, left(nullif(trim(p_bio), ''), 500), nullif(trim(p_link), ''), p_notify_replies, p_notify_announcements)
  ON CONFLICT (contact_id) DO UPDATE SET bio = excluded.bio, link = excluded.link, notify_replies = excluded.notify_replies, notify_announcements = excluded.notify_announcements;
  RETURN true;
END; $$;
--> statement-breakpoint

-- Someone replied to a member's post: who to email and what to say, or null (own post, a team post,
-- replies switched off, no email, no access any more, or already emailed in the last 30 minutes).
CREATE FUNCTION app.community_reply_notice(p_comment_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE cm record; p record; mp record; v_email text;
BEGIN
  SELECT * INTO cm FROM public.community_comments WHERE id = p_comment_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO p FROM public.community_posts WHERE id = cm.post_id;
  IF p.author_contact_id IS NULL OR p.author_contact_id IS NOT DISTINCT FROM cm.author_contact_id THEN RETURN NULL; END IF;
  SELECT email INTO v_email FROM public.contacts WHERE id = p.author_contact_id;
  IF v_email IS NULL OR NOT app.community_is_member(p.sub_account_id, p.author_contact_id, p.community_id) THEN RETURN NULL; END IF;
  SELECT * INTO mp FROM public.member_profiles WHERE contact_id = p.author_contact_id;
  IF FOUND AND (NOT mp.notify_replies OR mp.last_reply_email_at > now() - interval '30 minutes') THEN RETURN NULL; END IF;
  INSERT INTO public.member_profiles (agency_id, sub_account_id, contact_id, last_reply_email_at)
  VALUES (p.agency_id, p.sub_account_id, p.author_contact_id, now())
  ON CONFLICT (contact_id) DO UPDATE SET last_reply_email_at = now();
  RETURN jsonb_build_object('sub_account_id', p.sub_account_id, 'contact_id', p.author_contact_id, 'email', v_email, 'community_id', p.community_id, 'post_id', p.id,
    'post', coalesce(p.title, left(p.body, 80)), 'comment', left(cm.body, 300),
    'by', (app.community_author(cm.author_contact_id, cm.author_user_id)) ->> 'name',
    'business', (SELECT name FROM public.sub_accounts WHERE id = p.sub_account_id));
END; $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.portal_members(uuid), app.community_points(uuid, timestamptz), app.community_level(int), app.member_display_name(uuid),
  app.student_leaderboard(uuid, uuid, text), app.student_members(uuid, uuid, text, int), app.student_profile(uuid, uuid),
  app.student_save_profile(uuid, uuid, text, text, boolean, boolean), app.community_reply_notice(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_leaderboard(uuid, uuid, text), app.student_members(uuid, uuid, text, int), app.student_profile(uuid, uuid),
  app.student_save_profile(uuid, uuid, text, text, boolean, boolean), app.community_reply_notice(uuid) TO app_service;
