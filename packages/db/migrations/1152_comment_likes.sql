-- Members like comments in the member portal (docs/COMMUNITY.md "Likes on comments").
--
-- Additive: community_comment_likes (one like per member and comment; written only by the portal's
-- app.community_toggle_comment_like, read by the team under RLS like post likes), like_count on community_comments kept
-- in step by a trigger, and, with the same signatures and grants:
-- - app.community_post (latest: 1151) adds like_count and liked to each comment;
-- - app.community_points (latest: 0150) counts a like on your comment as 1 point, like a like on your post;
-- - app.merge_contacts (latest: 0869) moves comment likes to the kept contact like post likes.
CREATE TABLE "community_comment_likes" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"comment_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_comment_likes_comment_id_contact_id_pk" PRIMARY KEY("comment_id","contact_id")
);
--> statement-breakpoint
ALTER TABLE "community_comments" ADD COLUMN "like_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "community_comments" ADD CONSTRAINT "community_comments_id_sub_account_key" UNIQUE("id","sub_account_id");--> statement-breakpoint
ALTER TABLE "community_comment_likes" ADD CONSTRAINT "community_comment_likes_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_comment_likes" ADD CONSTRAINT "community_comment_likes_comment_fk" FOREIGN KEY ("comment_id","sub_account_id") REFERENCES "public"."community_comments"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "community_comment_likes_contact_idx" ON "community_comment_likes" USING btree ("contact_id");--> statement-breakpoint
ALTER TABLE public.community_comment_likes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_comment_likes_select ON public.community_comment_likes FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE TRIGGER audit AFTER DELETE ON public.community_comment_likes FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE FUNCTION app.community_comment_like_counts() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.community_comments SET like_count = greatest(like_count + CASE WHEN TG_OP = 'INSERT' THEN 1 ELSE -1 END, 0)
  WHERE id = coalesce(NEW.comment_id, OLD.comment_id);
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_comment_like_counts() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER counts AFTER INSERT OR DELETE ON public.community_comment_likes FOR EACH ROW EXECUTE FUNCTION app.community_comment_like_counts();
--> statement-breakpoint
-- A member likes a comment, or takes the like back. True: liked; false: unliked; null: they can't see the comment's
-- community (or it's gone).
CREATE FUNCTION app.community_toggle_comment_like(p_sub_account_id uuid, p_contact_id uuid, p_comment_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record;
BEGIN
  SELECT cc.id, cc.agency_id, cc.sub_account_id, cp.community_id INTO c
  FROM public.community_comments cc JOIN public.community_posts cp ON cp.id = cc.post_id
  WHERE cc.id = p_comment_id AND cc.sub_account_id = p_sub_account_id;
  IF NOT FOUND OR NOT app.community_is_member(p_sub_account_id, p_contact_id, c.community_id) THEN RETURN NULL; END IF;
  DELETE FROM public.community_comment_likes WHERE comment_id = c.id AND contact_id = p_contact_id;
  IF FOUND THEN RETURN false; END IF;
  INSERT INTO public.community_comment_likes (agency_id, sub_account_id, comment_id, contact_id)
  VALUES (c.agency_id, c.sub_account_id, c.id, p_contact_id) ON CONFLICT DO NOTHING;
  RETURN true;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_toggle_comment_like(uuid, uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.community_toggle_comment_like(uuid, uuid, uuid) TO app_service;
--> statement-breakpoint
-- Points from activity since p_since: a post 2, a comment 1, a like on your post or comment 1 (not your own),
-- a finished lesson 1. Taking it back (deleting, unliking, unticking) takes the points away.
CREATE OR REPLACE FUNCTION app.community_points(p_sub_account_id uuid, p_since timestamptz) RETURNS TABLE (contact_id uuid, points int)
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
    SELECT c.author_contact_id, 1 FROM public.community_comment_likes l JOIN public.community_comments c ON c.id = l.comment_id
    WHERE l.sub_account_id = p_sub_account_id AND c.author_contact_id IS NOT NULL AND c.author_contact_id <> l.contact_id AND l.created_at >= p_since
    UNION ALL
    SELECT e.contact_id, 1 FROM public.lesson_progress lp JOIN public.course_enrollments e ON e.id = lp.enrollment_id
    WHERE lp.sub_account_id = p_sub_account_id AND lp.completed_at >= p_since
  ) a(contact_id, pts) GROUP BY a.contact_id;
$$;
--> statement-breakpoint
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
