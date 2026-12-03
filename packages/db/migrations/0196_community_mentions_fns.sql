-- Community mentions (docs/COMMUNITY.md "Notifications"): a member is notified when someone writes "@" and their
-- community name (first name and last initial, as shown on posts) in a post or comment in a space they're in.
-- Worked out from activity like the other notifications; same signature and return type, so grants stay.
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
  )
  SELECT jsonb_build_object(
    'unread', (SELECT count(*)::int FROM items WHERE items.created_at > coalesce((SELECT at FROM seen), '-infinity'::timestamptz)),
    'seen_at', (SELECT at FROM seen),
    'items', coalesce((SELECT jsonb_agg(x.j ORDER BY x.created_at DESC) FROM (SELECT * FROM items ORDER BY created_at DESC LIMIT 30) x), '[]'::jsonb));
$$;
