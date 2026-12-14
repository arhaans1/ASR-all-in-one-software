-- Members edit their own posts and comments in the member portal (docs/COMMUNITY.md "Editing your posts and comments").
--
-- Additive: edited_at on community_posts and community_comments (null until the author changes the text), two new
-- functions for the portal (app_service only, after the signed student session), and app.community_feed (latest: 0953)
-- and app.community_post (latest: 0193) replaced with the same signatures and grants, adding edited_at to each post and
-- comment (and can_edit to the post page's post). Nothing else changes.
ALTER TABLE "community_comments" ADD COLUMN "edited_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "community_posts" ADD COLUMN "edited_at" timestamp with time zone;--> statement-breakpoint
-- A member edits the title and text of their own post. The image stays. Same limits as posting: title up to 200
-- characters, text up to 10,000, and text may be empty only when the post has an image. Returns null when it isn't
-- theirs (or gone, or they're no longer a member, or the channel is team-only now), 'approval' when the community
-- checks members' posts first (an edit would skip that check), else 'saved'. edited_at only moves when something changed.
CREATE FUNCTION app.community_edit_own_post(p_sub_account_id uuid, p_contact_id uuid, p_id uuid, p_title text, p_body text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE p record; v_title text := left(nullif(trim(coalesce(p_title, '')), ''), 200); v_body text := left(coalesce(p_body, ''), 10000);
BEGIN
  SELECT cp.*, ch.team_only, cm.post_approval INTO p
  FROM public.community_posts cp
  JOIN public.community_channels ch ON ch.id = cp.channel_id
  JOIN public.communities cm ON cm.id = cp.community_id
  WHERE cp.id = p_id AND cp.sub_account_id = p_sub_account_id AND cp.author_contact_id = p_contact_id
  FOR UPDATE OF cp;
  IF NOT FOUND OR p.team_only OR NOT app.community_is_member(p_sub_account_id, p_contact_id, p.community_id) THEN RETURN NULL; END IF;
  IF p.post_approval THEN RETURN 'approval'; END IF;
  IF length(trim(v_body)) = 0 AND p.image_url IS NULL THEN RAISE EXCEPTION 'empty post' USING ERRCODE = '22023'; END IF;
  IF v_title IS DISTINCT FROM p.title OR v_body IS DISTINCT FROM p.body THEN
    UPDATE public.community_posts SET title = v_title, body = v_body, edited_at = now() WHERE id = p.id;
  END IF;
  RETURN 'saved';
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_edit_own_post(uuid, uuid, uuid, text, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.community_edit_own_post(uuid, uuid, uuid, text, text) TO app_service;
--> statement-breakpoint
-- A member edits their own comment (up to 5,000 characters, not empty). Null when it isn't theirs, it's gone, or they
-- can no longer see the post's community; else 'saved'.
CREATE FUNCTION app.community_edit_own_comment(p_sub_account_id uuid, p_contact_id uuid, p_id uuid, p_body text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record; v_body text := left(coalesce(p_body, ''), 5000);
BEGIN
  SELECT cc.*, cp.community_id INTO c
  FROM public.community_comments cc JOIN public.community_posts cp ON cp.id = cc.post_id
  WHERE cc.id = p_id AND cc.sub_account_id = p_sub_account_id AND cc.author_contact_id = p_contact_id
  FOR UPDATE OF cc;
  IF NOT FOUND OR NOT app.community_is_member(p_sub_account_id, p_contact_id, c.community_id) THEN RETURN NULL; END IF;
  IF length(trim(v_body)) = 0 THEN RAISE EXCEPTION 'empty comment' USING ERRCODE = '22023'; END IF;
  IF v_body IS DISTINCT FROM c.body THEN
    UPDATE public.community_comments SET body = v_body, edited_at = now() WHERE id = c.id;
  END IF;
  RETURN 'saved';
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_edit_own_comment(uuid, uuid, uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.community_edit_own_comment(uuid, uuid, uuid, text) TO app_service;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.community_feed(p_sub_account_id uuid, p_contact_id uuid, p_community_id uuid, p_channel_id uuid, p_limit int) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN NOT app.community_is_member(p_sub_account_id, p_contact_id, p_community_id) THEN NULL ELSE jsonb_build_object(
    'community', (SELECT jsonb_build_object('id', id, 'name', name, 'description', description, 'cover_image_url', cover_image_url, 'icon_url', icon_url) FROM public.communities WHERE id = p_community_id),
    'channels', coalesce((SELECT jsonb_agg(jsonb_build_object('id', id, 'name', name, 'team_only', team_only, 'emoji', emoji) ORDER BY position, created_at) FROM public.community_channels WHERE community_id = p_community_id), '[]'::jsonb),
    'posts', coalesce((SELECT jsonb_agg(x.j ORDER BY x.pinned DESC, x.created_at DESC) FROM (
      SELECT p.pinned, p.created_at, jsonb_build_object('id', p.id, 'channel_id', p.channel_id, 'title', p.title, 'body', p.body, 'image_url', p.image_url, 'pinned', p.pinned,
        'comment_count', p.comment_count, 'like_count', p.like_count, 'created_at', p.created_at, 'edited_at', p.edited_at,
        'liked', EXISTS (SELECT 1 FROM public.community_likes l WHERE l.post_id = p.id AND l.contact_id = p_contact_id),
        'mine', coalesce(p.author_contact_id = p_contact_id, false),
        'author', app.community_author(p.author_contact_id, p.author_user_id)) AS j
      FROM public.community_posts p
      WHERE p.community_id = p_community_id AND (p_channel_id IS NULL OR p.channel_id = p_channel_id)
      ORDER BY p.pinned DESC, p.created_at DESC LIMIT least(greatest(p_limit, 1), 100)) x), '[]'::jsonb)) END;
$$;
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
      'author', app.community_author(c.author_contact_id, c.author_user_id)) ORDER BY c.created_at) FROM public.community_comments c WHERE c.post_id = p.id), '[]'::jsonb))
  FROM public.community_posts p
  WHERE p.id = p_post_id AND p.sub_account_id = p_sub_account_id AND app.community_is_member(p_sub_account_id, p_contact_id, p.community_id);
$$;
