-- Members follow community posts (docs/COMMUNITY.md "Following posts").
--
-- Additive: community_post_follows (a member's choice to follow a post or not; written only by the portal's
-- app.community_follow_post, read by the team under RLS), an index on community_comments.author_contact_id for the
-- bell, and, with the same signatures and grants:
-- - app.community_post (latest: 1153) adds following;
-- - app.student_notifications (latest: 1153) adds 'follow': new comments on posts the member follows, one per post;
-- - app.merge_contacts (latest: 1152) moves follows to the kept contact.
CREATE TABLE "community_post_follows" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"following" boolean NOT NULL,
	"since" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_post_follows_post_id_contact_id_pk" PRIMARY KEY("post_id","contact_id")
);
--> statement-breakpoint
ALTER TABLE "community_post_follows" ADD CONSTRAINT "community_post_follows_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_post_follows" ADD CONSTRAINT "community_post_follows_post_fk" FOREIGN KEY ("post_id","sub_account_id") REFERENCES "public"."community_posts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "community_post_follows_contact_idx" ON "community_post_follows" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "community_comments_author_contact_idx" ON "community_comments" USING btree ("author_contact_id");--> statement-breakpoint
ALTER TABLE public.community_post_follows ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_post_follows_select ON public.community_post_follows FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.community_post_follows FROM anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER audit AFTER DELETE ON public.community_post_follows FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
-- A member follows a post, or stops following it. Returns the new state; null when they can't see the post's community
-- (or it's gone).
CREATE FUNCTION app.community_follow_post(p_sub_account_id uuid, p_contact_id uuid, p_post_id uuid, p_follow boolean) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE p record;
BEGIN
  SELECT * INTO p FROM public.community_posts WHERE id = p_post_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND OR NOT app.community_is_member(p_sub_account_id, p_contact_id, p.community_id) THEN RETURN NULL; END IF;
  INSERT INTO public.community_post_follows (agency_id, sub_account_id, post_id, contact_id, following)
  VALUES (p.agency_id, p.sub_account_id, p.id, p_contact_id, coalesce(p_follow, true))
  ON CONFLICT (post_id, contact_id) DO UPDATE SET following = excluded.following, since = now();
  RETURN coalesce(p_follow, true);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_follow_post(uuid, uuid, uuid, boolean) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.community_follow_post(uuid, uuid, uuid, boolean) TO app_service;
--> statement-breakpoint
-- Merging contacts (latest: 1152) moves follows like likes.
CREATE OR REPLACE FUNCTION app.merge_contacts(p_keep uuid, p_merge uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE k public.contacts; m public.contacts; kc uuid; mc uuid; v_label text;
BEGIN
  SELECT * INTO k FROM public.contacts WHERE id = p_keep;
  SELECT * INTO m FROM public.contacts WHERE id = p_merge;
  IF k.id IS NULL OR m.id IS NULL OR k.sub_account_id <> m.sub_account_id
    OR NOT app.can(k.sub_account_id, 'contacts.edit') OR NOT app.can(k.sub_account_id, 'contacts.delete')
    OR NOT app.contact_in_scope(k.sub_account_id, k.id) OR NOT app.contact_in_scope(m.sub_account_id, m.id) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF k.id = m.id THEN
    RAISE EXCEPTION 'pick two different contacts' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.merging', 'on', true);

  -- Plain links.
  UPDATE public.contact_notes SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.contact_tasks SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.contact_calls SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.opportunities SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.appointments SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.form_submissions SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.orders SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.subscriptions SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.workflow_events SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.meta_event_log SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.meta_event_queue SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.trigger_link_clicks SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.webinar_watch_sessions SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.community_posts SET author_contact_id = k.id WHERE author_contact_id = m.id;
  UPDATE public.community_comments SET author_contact_id = k.id WHERE author_contact_id = m.id;
  UPDATE public.social_identities SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.social_comments SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.social_leads SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.billing_documents SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.lesson_comments SET author_contact_id = k.id WHERE author_contact_id = m.id;
  UPDATE public.reputation_requests SET contact_id = k.id WHERE contact_id = m.id;

  -- Automation runs: a live run of an automation the kept contact is also in is cancelled first.
  UPDATE public.workflow_enrollments e SET status = 'cancelled'
  WHERE e.contact_id = m.id AND e.status = 'active'
    AND EXISTS (SELECT 1 FROM public.workflow_enrollments x WHERE x.workflow_id = e.workflow_id AND x.contact_id = k.id AND x.status = 'active');
  UPDATE public.workflow_enrollments SET contact_id = k.id WHERE contact_id = m.id;

  -- One per contact and thing: move what the kept contact doesn't have; drop the rest.
  UPDATE public.broadcast_recipients r SET contact_id = k.id WHERE r.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.broadcast_recipients x WHERE x.broadcast_id = r.broadcast_id AND x.contact_id = k.id);
  DELETE FROM public.broadcast_recipients WHERE contact_id = m.id;
  UPDATE public.community_likes l SET contact_id = k.id WHERE l.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.community_likes x WHERE x.post_id = l.post_id AND x.contact_id = k.id);
  DELETE FROM public.community_likes WHERE contact_id = m.id;
  UPDATE public.community_comment_likes l SET contact_id = k.id WHERE l.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.community_comment_likes x WHERE x.comment_id = l.comment_id AND x.contact_id = k.id);
  DELETE FROM public.community_comment_likes WHERE contact_id = m.id;
  UPDATE public.community_post_follows f SET contact_id = k.id WHERE f.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.community_post_follows x WHERE x.post_id = f.post_id AND x.contact_id = k.id);
  DELETE FROM public.community_post_follows WHERE contact_id = m.id;
  UPDATE public.community_members c SET contact_id = k.id WHERE c.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.community_members x WHERE x.community_id = c.community_id AND x.contact_id = k.id);
  DELETE FROM public.community_members WHERE contact_id = m.id;
  UPDATE public.course_enrollments c SET contact_id = k.id WHERE c.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.course_enrollments x WHERE x.course_id = c.course_id AND x.contact_id = k.id);
  DELETE FROM public.course_enrollments WHERE contact_id = m.id;
  UPDATE public.webinar_registrations r SET contact_id = k.id WHERE r.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.webinar_registrations x WHERE x.webinar_id = r.webinar_id AND x.session_at IS NOT DISTINCT FROM r.session_at AND x.contact_id = k.id);
  DELETE FROM public.webinar_registrations WHERE contact_id = m.id;
  UPDATE public.contact_assignees a SET contact_id = k.id WHERE a.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.contact_assignees x WHERE x.user_id = a.user_id AND x.contact_id = k.id);
  UPDATE public.custom_object_record_contacts l SET contact_id = k.id WHERE l.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.custom_object_record_contacts x WHERE x.record_id = l.record_id AND x.contact_id = k.id);
  UPDATE public.member_profiles SET contact_id = k.id WHERE contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.member_profiles x WHERE x.contact_id = k.id);

  -- Conversations: one per contact. Move the duplicate's, or its messages into the kept contact's.
  SELECT id INTO kc FROM public.conversations WHERE contact_id = k.id;
  SELECT id INTO mc FROM public.conversations WHERE contact_id = m.id;
  IF mc IS NOT NULL AND kc IS NULL THEN
    UPDATE public.conversations SET contact_id = k.id WHERE id = mc;
  ELSIF mc IS NOT NULL THEN
    UPDATE public.messages SET conversation_id = kc WHERE conversation_id = mc;
    UPDATE public.conversations c SET
      unread_count = c.unread_count + d.unread_count,
      last_message_at = greatest(c.last_message_at, d.last_message_at),
      last_message_preview = CASE WHEN d.last_message_at > c.last_message_at OR c.last_message_at IS NULL THEN d.last_message_preview ELSE c.last_message_preview END,
      last_inbound_whatsapp_at = greatest(c.last_inbound_whatsapp_at, d.last_inbound_whatsapp_at),
      assigned_user_id = coalesce(c.assigned_user_id, d.assigned_user_id)
    FROM public.conversations d WHERE c.id = kc AND d.id = mc;
  END IF;

  -- Remove the duplicate (frees its email for the kept contact), then fill in the kept contact.
  DELETE FROM public.contacts WHERE id = m.id;
  UPDATE public.contacts SET
    first_name = coalesce(nullif(btrim(k.first_name), ''), m.first_name),
    last_name = coalesce(nullif(btrim(k.last_name), ''), m.last_name),
    email = coalesce(nullif(btrim(k.email), ''), m.email),
    email_status = CASE WHEN nullif(btrim(k.email), '') IS NULL AND m.email IS NOT NULL THEN m.email_status ELSE k.email_status END,
    email_status_at = CASE WHEN nullif(btrim(k.email), '') IS NULL AND m.email IS NOT NULL THEN m.email_status_at ELSE k.email_status_at END,
    phone = coalesce(nullif(btrim(k.phone), ''), m.phone),
    company_name = coalesce(nullif(btrim(k.company_name), ''), m.company_name),
    source = coalesce(nullif(btrim(k.source), ''), m.source),
    owner_user_id = coalesce(k.owner_user_id, m.owner_user_id),
    tags = k.tags || coalesce(array(SELECT t FROM unnest(m.tags) t WHERE NOT t = ANY (k.tags)), '{}'::text[]),
    custom_fields = coalesce(m.custom_fields, '{}'::jsonb) || coalesce(k.custom_fields, '{}'::jsonb),
    dnd_channels = ARRAY(SELECT DISTINCT x FROM unnest(k.dnd_channels || m.dnd_channels) x ORDER BY x),
    unsubscribed_at = CASE WHEN k.unsubscribed_at IS NULL THEN m.unsubscribed_at WHEN m.unsubscribed_at IS NULL THEN k.unsubscribed_at ELSE least(k.unsubscribed_at, m.unsubscribed_at) END,
    created_at = least(k.created_at, m.created_at)
  WHERE id = k.id;

  v_label := coalesce(nullif(btrim(concat_ws(' ', m.first_name, m.last_name)), ''), m.email, m.phone, 'a contact');
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body, author_user_id)
  VALUES (k.agency_id, k.sub_account_id, k.id,
    'Merged with ' || v_label || coalesce(' (' || nullif(concat_ws(', ', CASE WHEN m.email IS NOT NULL AND m.email IS DISTINCT FROM k.email THEN m.email END, CASE WHEN m.phone IS NOT NULL AND m.phone IS DISTINCT FROM k.phone THEN m.phone END), '') || ')', '') || '.',
    auth.uid());
  PERFORM set_config('app.merging', '', true);
  RETURN k.id;
END; $$;
--> statement-breakpoint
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
    'comments', coalesce((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'body', c.body, 'created_at', c.created_at, 'edited_at', c.edited_at, 'mine', coalesce(c.author_contact_id = p_contact_id, false),
      'like_count', c.like_count, 'liked', EXISTS (SELECT 1 FROM public.community_comment_likes cl WHERE cl.comment_id = c.id AND cl.contact_id = p_contact_id),
      'author', app.community_author(c.author_contact_id, c.author_user_id)) ORDER BY c.created_at) FROM public.community_comments c WHERE c.post_id = p.id), '[]'::jsonb))
  FROM public.community_posts p
  WHERE p.id = p_post_id AND p.sub_account_id = p_sub_account_id AND app.community_is_member(p_sub_account_id, p_contact_id, p.community_id);
$$;
--> statement-breakpoint
-- The post page (latest: 1153) gains following.
CREATE OR REPLACE FUNCTION app.community_post(p_sub_account_id uuid, p_contact_id uuid, p_post_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', p.id, 'community_id', p.community_id, 'channel_id', p.channel_id, 'title', p.title, 'body', p.body, 'image_url', p.image_url, 'pinned', p.pinned,
    'like_count', p.like_count, 'created_at', p.created_at, 'edited_at', p.edited_at, 'mine', coalesce(p.author_contact_id = p_contact_id, false),
    -- Whether the member may edit it: their own, in a community that doesn't check members' posts first, in a channel members post in.
    'can_edit', coalesce(p.author_contact_id = p_contact_id, false)
      AND NOT coalesce((SELECT cm.post_approval FROM public.communities cm WHERE cm.id = p.community_id), false)
      AND NOT coalesce((SELECT ch.team_only FROM public.community_channels ch WHERE ch.id = p.channel_id), false),
    'liked', EXISTS (SELECT 1 FROM public.community_likes l WHERE l.post_id = p.id AND l.contact_id = p_contact_id),
    -- Following (1154): their own post always; else their choice, or whether they commented on it.
    'following', coalesce(p.author_contact_id = p_contact_id, false)
      OR coalesce((SELECT f.following FROM public.community_post_follows f WHERE f.post_id = p.id AND f.contact_id = p_contact_id),
        EXISTS (SELECT 1 FROM public.community_comments c WHERE c.post_id = p.id AND c.author_contact_id = p_contact_id)),
    'author', app.community_author(p.author_contact_id, p.author_user_id),
    'comments', coalesce((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'parent_id', c.parent_id, 'body', c.body, 'created_at', c.created_at, 'edited_at', c.edited_at, 'mine', coalesce(c.author_contact_id = p_contact_id, false),
      'like_count', c.like_count, 'liked', EXISTS (SELECT 1 FROM public.community_comment_likes cl WHERE cl.comment_id = c.id AND cl.contact_id = p_contact_id),
      'author', app.community_author(c.author_contact_id, c.author_user_id)) ORDER BY c.created_at) FROM public.community_comments c WHERE c.post_id = p.id), '[]'::jsonb))
  FROM public.community_posts p
  WHERE p.id = p_post_id AND p.sub_account_id = p_sub_account_id AND app.community_is_member(p_sub_account_id, p_contact_id, p.community_id);
$$;
--> statement-breakpoint
-- The bell (latest: 1153) gains 'follow'.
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
