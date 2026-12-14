ALTER TABLE "community_comments" ADD COLUMN "parent_id" uuid;--> statement-breakpoint
ALTER TABLE "community_comments" ADD CONSTRAINT "community_comments_parent_fk" FOREIGN KEY ("parent_id","sub_account_id") REFERENCES "public"."community_comments"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "community_comments_parent_idx" ON "community_comments" USING btree ("parent_id");--> statement-breakpoint
-- Replies to community comments (docs/COMMUNITY.md "Replies to comments"): one level deep. A reply to a reply sits
-- under the same top-level comment, on the same post. Deleting a comment removes its replies (the foreign key).
CREATE FUNCTION app.community_comment_thread() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_post uuid; v_top uuid;
BEGIN
  IF NEW.parent_id IS NULL THEN RETURN NEW; END IF;
  SELECT c.post_id, coalesce(c.parent_id, c.id) INTO v_post, v_top
  FROM public.community_comments c WHERE c.id = NEW.parent_id AND c.sub_account_id = NEW.sub_account_id;
  IF NOT FOUND OR v_post <> NEW.post_id THEN RAISE EXCEPTION 'a reply must answer a comment on the same post' USING ERRCODE = '22023'; END IF;
  NEW.parent_id := v_top;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_comment_thread() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER thread BEFORE INSERT ON public.community_comments FOR EACH ROW EXECUTE FUNCTION app.community_comment_thread();
--> statement-breakpoint
-- A member replies to a comment (portal, after the signed session). NULL when the comment isn't there or they aren't a member.
CREATE FUNCTION app.community_reply_comment(p_sub_account_id uuid, p_contact_id uuid, p_parent_id uuid, p_body text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record; p record; v_id uuid;
BEGIN
  SELECT * INTO c FROM public.community_comments WHERE id = p_parent_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO p FROM public.community_posts WHERE id = c.post_id;
  IF NOT FOUND OR NOT app.community_is_member(p_sub_account_id, p_contact_id, p.community_id) THEN RETURN NULL; END IF;
  IF length(trim(coalesce(p_body, ''))) = 0 THEN RAISE EXCEPTION 'empty comment' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.community_comments (agency_id, sub_account_id, post_id, parent_id, author_contact_id, body)
  VALUES (p.agency_id, p.sub_account_id, p.id, c.id, p_contact_id, left(p_body, 5000)) RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_reply_comment(uuid, uuid, uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.community_reply_comment(uuid, uuid, uuid, text) TO app_service;
--> statement-breakpoint
-- The reply email (latest: 0150): a reply goes to the member who wrote the comment it answers ('reply'), unless that's
-- the replier or a team member; then, like any comment, to the member who wrote the post ('comment').
CREATE OR REPLACE FUNCTION app.community_reply_notice(p_comment_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE cm record; p record; mp record; v_email text; v_to uuid; v_kind text := 'comment'; v_parent text;
BEGIN
  SELECT * INTO cm FROM public.community_comments WHERE id = p_comment_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO p FROM public.community_posts WHERE id = cm.post_id;
  IF cm.parent_id IS NOT NULL THEN
    SELECT q.author_contact_id, q.body INTO v_to, v_parent FROM public.community_comments q WHERE q.id = cm.parent_id;
    IF v_to IS NOT NULL AND v_to IS DISTINCT FROM cm.author_contact_id THEN v_kind := 'reply'; ELSE v_to := NULL; END IF;
  END IF;
  v_to := coalesce(v_to, p.author_contact_id);
  IF v_to IS NULL OR v_to IS NOT DISTINCT FROM cm.author_contact_id THEN RETURN NULL; END IF;
  SELECT email INTO v_email FROM public.contacts WHERE id = v_to;
  IF v_email IS NULL OR NOT app.community_is_member(p.sub_account_id, v_to, p.community_id) THEN RETURN NULL; END IF;
  SELECT * INTO mp FROM public.member_profiles WHERE contact_id = v_to;
  IF FOUND AND (NOT mp.notify_replies OR mp.last_reply_email_at > now() - interval '30 minutes') THEN RETURN NULL; END IF;
  INSERT INTO public.member_profiles (agency_id, sub_account_id, contact_id, last_reply_email_at)
  VALUES (p.agency_id, p.sub_account_id, v_to, now())
  ON CONFLICT (contact_id) DO UPDATE SET last_reply_email_at = now();
  RETURN jsonb_build_object('sub_account_id', p.sub_account_id, 'contact_id', v_to, 'email', v_email, 'community_id', p.community_id, 'post_id', p.id,
    'kind', v_kind, 'post', coalesce(p.title, left(p.body, 80)), 'comment', left(cm.body, 300),
    'parent', CASE WHEN v_kind = 'reply' THEN left(v_parent, 80) END,
    'by', (app.community_author(cm.author_contact_id, cm.author_user_id)) ->> 'name',
    'business', (SELECT name FROM public.sub_accounts WHERE id = p.sub_account_id));
END; $$;
--> statement-breakpoint
-- The post page (latest: 1152) gains each comment's parent_id.
CREATE OR REPLACE FUNCTION app.community_post(p_sub_account_id uuid, p_contact_id uuid, p_post_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', p.id, 'community_id', p.community_id, 'channel_id', p.channel_id, 'title', p.title, 'body', p.body, 'image_url', p.image_url, 'pinned', p.pinned,
    'like_count', p.like_count, 'created_at', p.created_at, 'edited_at', p.edited_at, 'mine', coalesce(p.author_contact_id = p_contact_id, false),
    -- Whether the member may edit it: their own, in a community that doesn't check members' posts first, in a channel members post in.
    'can_edit', coalesce(p.author_contact_id = p_contact_id, false)
      AND NOT coalesce((SELECT cm.post_approval FROM public.communities cm WHERE cm.id = p.community_id), false)
      AND NOT coalesce((SELECT ch.team_only FROM public.community_channels ch WHERE ch.id = p.channel_id), false),
    'liked', EXISTS (SELECT 1 FROM public.community_likes l WHERE l.post_id = p.id AND l.contact_id = p_contact_id),
    'author', app.community_author(p.author_contact_id, p.author_user_id),
    'comments', coalesce((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'parent_id', c.parent_id, 'body', c.body, 'created_at', c.created_at, 'edited_at', c.edited_at, 'mine', coalesce(c.author_contact_id = p_contact_id, false),
      'like_count', c.like_count, 'liked', EXISTS (SELECT 1 FROM public.community_comment_likes cl WHERE cl.comment_id = c.id AND cl.contact_id = p_contact_id),
      'author', app.community_author(c.author_contact_id, c.author_user_id)) ORDER BY c.created_at) FROM public.community_comments c WHERE c.post_id = p.id), '[]'::jsonb))
  FROM public.community_posts p
  WHERE p.id = p_post_id AND p.sub_account_id = p_sub_account_id AND app.community_is_member(p_sub_account_id, p_contact_id, p.community_id);
$$;
--> statement-breakpoint
-- The bell (latest: 0997) gains 'reply': someone replied under the member's comment.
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
