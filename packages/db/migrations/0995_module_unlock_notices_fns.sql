-- Drip unlock notices (docs/COURSES.md "When a module opens"), Courses & Community Phase 6d.
--
-- When a module opens for a member by drip (days after enrolling, or on its date), the member hears about it:
--   * the bell: app.student_notifications (latest: 0383) gains an 'unlock' item (the module, its course, when it
--     opened) for the last 30 days; replaced with the same signature and grants, the other items unchanged.
--   * email: the jobs tick asks app.module_unlocks_due for modules that opened in the last 2 days (and after the
--     member enrolled, so modules open from the start never count), sends "A new module is open" from the client's
--     own email (app.queue_system_email) and records it with app.module_unlock_mark, once per enrollment and module.
--     Only for published courses with unlock_emails on, members with an email who haven't unsubscribed, aren't
--     blocked from the portal, aren't team members and haven't turned these emails off (member_profiles.notify_unlocks,
--     saved with app.student_save_notify_unlocks and read in app.student_profile).
-- Push notifications are for team members only (push_subscriptions), so members get the bell and the email.
-- Additive.

ALTER TABLE public.module_unlock_notices ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY module_unlock_notices_select ON public.module_unlock_notices FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'courses'));
--> statement-breakpoint
REVOKE ALL ON public.module_unlock_notices FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.module_unlock_notices FROM authenticated;
--> statement-breakpoint
CREATE TRIGGER audit AFTER DELETE ON public.module_unlock_notices FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit_unlocks AFTER UPDATE OF notify_unlocks ON public.member_profiles FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

CREATE FUNCTION app.module_unlocks_due(p_limit int) RETURNS TABLE (
  enrollment_id uuid, module_id uuid, sub_account_id uuid, contact_id uuid, email text, first_name text,
  course_id uuid, course_title text, module_title text, lessons int, business_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT e.id, m.id, e.sub_account_id, c.id, lower(c.email), c.first_name, co.id, co.title, m.title,
    (SELECT count(*)::int FROM public.course_lessons l WHERE l.module_id = m.id), s.name
  FROM public.course_enrollments e
  JOIN public.courses co ON co.id = e.course_id AND co.status = 'published' AND co.unlock_emails
  JOIN public.sub_accounts s ON s.id = e.sub_account_id
  JOIN public.contacts c ON c.id = e.contact_id
  JOIN public.course_modules m ON m.course_id = co.id AND (m.drip_days > 0 OR m.drip_on IS NOT NULL)
  CROSS JOIN LATERAL (SELECT app.module_unlock_at(e.enrolled_at, m.drip_days, m.drip_on, nullif(s.timezone, '')) AS at) u
  WHERE e.status = 'active' AND e.source <> 'team'
    AND u.at <= now() AND u.at > now() - interval '2 days' AND u.at > e.enrolled_at
    AND c.email IS NOT NULL AND c.unsubscribed_at IS NULL AND c.portal_blocked_at IS NULL AND c.team_user_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.member_profiles mp WHERE mp.contact_id = c.id AND NOT mp.notify_unlocks)
    AND EXISTS (SELECT 1 FROM public.course_lessons l WHERE l.module_id = m.id)
    AND NOT EXISTS (SELECT 1 FROM public.module_unlock_notices n WHERE n.enrollment_id = e.id AND n.module_id = m.id)
  ORDER BY u.at, e.id, m.id
  LIMIT greatest(1, least(p_limit, 500));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.module_unlocks_due(int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.module_unlocks_due(int) TO app_service;
--> statement-breakpoint

-- Records the email as sent; false when it already was (another tick got there first).
CREATE FUNCTION app.module_unlock_mark(p_enrollment_id uuid, p_module_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE n int;
BEGIN
  INSERT INTO public.module_unlock_notices (agency_id, sub_account_id, enrollment_id, module_id)
  SELECT e.agency_id, e.sub_account_id, e.id, m.id FROM public.course_enrollments e
  JOIN public.course_modules m ON m.id = p_module_id AND m.course_id = e.course_id
  WHERE e.id = p_enrollment_id
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.module_unlock_mark(uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.module_unlock_mark(uuid, uuid) TO app_service;
--> statement-breakpoint

-- The member's "A new module of my course opens" email setting (My account).
CREATE FUNCTION app.student_save_notify_unlocks(p_sub_account_id uuid, p_contact_id uuid, p_on boolean) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN false; END IF;
  SELECT agency_id, sub_account_id INTO c FROM public.contacts WHERE id = p_contact_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.member_profiles (agency_id, sub_account_id, contact_id, notify_unlocks)
  VALUES (c.agency_id, c.sub_account_id, p_contact_id, coalesce(p_on, true))
  ON CONFLICT (contact_id) DO UPDATE SET notify_unlocks = excluded.notify_unlocks;
  RETURN true;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_save_notify_unlocks(uuid, uuid, boolean) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_save_notify_unlocks(uuid, uuid, boolean) TO app_service;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.student_profile(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN NULL ELSE (
    SELECT jsonb_build_object('name', app.member_display_name(p_contact_id), 'bio', mp.bio, 'link', mp.link,
      'notify_replies', coalesce(mp.notify_replies, true), 'notify_announcements', coalesce(mp.notify_announcements, true),
      'notify_unlocks', coalesce(mp.notify_unlocks, true),
      'points', pts.points, 'level', app.community_level(pts.points))
    FROM (SELECT coalesce((SELECT p.points FROM app.community_points(p_sub_account_id, '-infinity') p WHERE p.contact_id = p_contact_id), 0) AS points) pts
    LEFT JOIN public.member_profiles mp ON mp.contact_id = p_contact_id AND mp.sub_account_id = p_sub_account_id) END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.student_notifications(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH seen AS (
    SELECT notifications_seen_at AS at FROM public.member_profiles WHERE contact_id = p_contact_id AND sub_account_id = p_sub_account_id
  ), me AS (
    -- "@" and the member's community name (first name and last initial), as a case-insensitive whole-word pattern.
    SELECT '(^|[^[:alnum:]_])@' || regexp_replace(n.name, '([.^$*+?()\[\]{}|\\-])', '\\\1', 'g') || '($|[^[:alnum:]_])' AS pattern
    FROM (SELECT app.community_author(p_contact_id, NULL) ->> 'name' AS name) n
    WHERE char_length(n.name) >= 2 AND n.name <> 'Member'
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
      AND app.community_is_member(p_sub_account_id, p_contact_id, p.community_id)
    UNION ALL
    -- Someone mentioned the member in a post or a comment (not on the member's own posts: those come as "comment").
    SELECT x.created_at, jsonb_build_object('kind', 'mention', 'id', x.id, 'created_at', x.created_at,
      'by', app.community_author(x.author_contact_id, x.author_user_id) ->> 'name', 'title', coalesce(p.title, left(p.body, 80)),
      'text', left(x.body, 140), 'community_id', p.community_id, 'post_id', p.id)
    FROM me, (
      SELECT p2.id, p2.id AS post_id, p2.body, p2.created_at, p2.author_contact_id, p2.author_user_id FROM public.community_posts p2
      WHERE p2.sub_account_id = p_sub_account_id AND p2.created_at > now() - interval '30 days'
      UNION ALL
      SELECT c2.id, c2.post_id, c2.body, c2.created_at, c2.author_contact_id, c2.author_user_id FROM public.community_comments c2
      WHERE c2.sub_account_id = p_sub_account_id AND c2.created_at > now() - interval '30 days'
    ) x
    JOIN public.community_posts p ON p.id = x.post_id
    WHERE x.author_contact_id IS DISTINCT FROM p_contact_id AND x.body ~* me.pattern
      AND NOT (x.id <> p.id AND p.author_contact_id IS NOT DISTINCT FROM p_contact_id)
      AND NOT (x.id = p.id AND p.author_user_id IS NOT NULL)
      AND app.community_is_member(p_sub_account_id, p_contact_id, p.community_id)
    UNION ALL
    -- A new event (still to come) in a space the member is in.
    SELECT ev.created_at, jsonb_build_object('kind', 'event', 'id', ev.id, 'created_at', ev.created_at, 'title', ev.title,
      'starts_at', ev.starts_at, 'space', cm.name)
    FROM public.community_events ev JOIN public.communities cm ON cm.id = ev.community_id AND cm.status = 'published'
    WHERE ev.sub_account_id = p_sub_account_id AND ev.created_at > now() - interval '30 days'
      AND ev.starts_at + make_interval(mins => ev.duration_minutes) > now()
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
