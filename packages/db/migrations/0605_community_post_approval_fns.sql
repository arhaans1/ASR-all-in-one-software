-- Post approval (docs/COMMUNITY.md "Post approval"). With `communities.post_approval` on, a member's new post waits in
-- community_pending_posts until the team approves it. Approving moves it into community_posts (as of the approval
-- time), so every reader (feeds, points, mentions, the bell) only ever sees approved posts and none of them change.
-- Pending posts are written only by the portal's server function (app_service); the team (community module) sees
-- them, and admins or moderators approve (app.community_approve_post) or decline (delete under RLS) them.

ALTER TABLE public.community_pending_posts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_pending_posts_select ON public.community_pending_posts FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
-- Declining: admins and moderators, as with deleting posts.
CREATE POLICY community_pending_posts_delete ON public.community_pending_posts FOR DELETE TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')));
--> statement-breakpoint
REVOKE ALL ON public.community_pending_posts FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE ON public.community_pending_posts FROM authenticated;
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_pending_posts FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

-- A member posts (portal, after the signed student session). Same checks as app.community_create_post; with approval
-- on, the post waits (at most 20 waiting per member and space). Returns { id, pending }, or null if they can't post here.
CREATE FUNCTION app.community_submit_post(p_sub_account_id uuid, p_contact_id uuid, p_channel_id uuid, p_title text, p_body text, p_image_url text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE ch record; v_id uuid; v_approval boolean; v_image text := nullif(trim(coalesce(p_image_url, '')), '');
BEGIN
  SELECT * INTO ch FROM public.community_channels WHERE id = p_channel_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND OR ch.team_only OR NOT app.community_is_member(p_sub_account_id, p_contact_id, ch.community_id) THEN RETURN NULL; END IF;
  IF v_image IS NOT NULL AND position(('/storage/v1/object/public/media/' || p_sub_account_id::text || '/community/') IN v_image) = 0 THEN
    RAISE EXCEPTION 'image not allowed' USING ERRCODE = '22023';
  END IF;
  IF length(trim(coalesce(p_body, ''))) = 0 AND v_image IS NULL THEN RAISE EXCEPTION 'empty post' USING ERRCODE = '22023'; END IF;
  SELECT post_approval INTO v_approval FROM public.communities WHERE id = ch.community_id;
  IF v_approval THEN
    IF (SELECT count(*) FROM public.community_pending_posts
        WHERE community_id = ch.community_id AND author_contact_id = p_contact_id) >= 20 THEN
      RAISE EXCEPTION 'too many waiting' USING ERRCODE = '54000';
    END IF;
    INSERT INTO public.community_pending_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, title, body, image_url)
    VALUES (ch.agency_id, ch.sub_account_id, ch.community_id, ch.id, p_contact_id, left(nullif(trim(p_title), ''), 200), left(coalesce(p_body, ''), 10000), v_image)
    RETURNING id INTO v_id;
    RETURN jsonb_build_object('id', v_id, 'pending', true);
  END IF;
  INSERT INTO public.community_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, title, body, image_url)
  VALUES (ch.agency_id, ch.sub_account_id, ch.community_id, ch.id, p_contact_id, left(nullif(trim(p_title), ''), 200), left(coalesce(p_body, ''), 10000), v_image)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('id', v_id, 'pending', false);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_submit_post(uuid, uuid, uuid, text, text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.community_submit_post(uuid, uuid, uuid, text, text, text) TO app_service;
--> statement-breakpoint

-- The older function posts straight away, so it now refuses in a space that needs approval (same signature, grants stay).
CREATE OR REPLACE FUNCTION app.community_create_post(p_sub_account_id uuid, p_contact_id uuid, p_channel_id uuid, p_title text, p_body text, p_image_url text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE ch record; v_id uuid; v_image text := nullif(trim(coalesce(p_image_url, '')), '');
BEGIN
  SELECT * INTO ch FROM public.community_channels WHERE id = p_channel_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND OR ch.team_only OR NOT app.community_is_member(p_sub_account_id, p_contact_id, ch.community_id)
    OR EXISTS (SELECT 1 FROM public.communities WHERE id = ch.community_id AND post_approval) THEN RETURN NULL; END IF;
  IF v_image IS NOT NULL AND position(('/storage/v1/object/public/media/' || p_sub_account_id::text || '/community/') IN v_image) = 0 THEN
    RAISE EXCEPTION 'image not allowed' USING ERRCODE = '22023';
  END IF;
  IF length(trim(coalesce(p_body, ''))) = 0 AND v_image IS NULL THEN RAISE EXCEPTION 'empty post' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.community_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, title, body, image_url)
  VALUES (ch.agency_id, ch.sub_account_id, ch.community_id, ch.id, p_contact_id, left(nullif(trim(p_title), ''), 200), left(coalesce(p_body, ''), 10000), v_image)
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint

-- The team approves a waiting post: it goes up as the member's post, dated now. Admins and moderators only (the
-- community module plus "Moderate the community" or managing the account). Null when it's gone (approved or declined
-- already, or the member deleted it). Refused (22023) when the member can no longer post there.
CREATE FUNCTION app.community_approve_post(p_sub_account_id uuid, p_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.community_pending_posts; v_id uuid;
BEGIN
  IF NOT (app.has_module(p_sub_account_id, 'community')
    AND (app.can_manage_sub_account(p_sub_account_id) OR app.can(p_sub_account_id, 'community.moderate'))) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.community_pending_posts WHERE id = p_id AND sub_account_id = p_sub_account_id RETURNING * INTO r;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF NOT app.community_is_member(p_sub_account_id, r.author_contact_id, r.community_id)
    OR EXISTS (SELECT 1 FROM public.community_channels WHERE id = r.channel_id AND team_only) THEN
    RAISE EXCEPTION 'author can no longer post here' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.community_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, title, body, image_url)
  VALUES (r.agency_id, r.sub_account_id, r.community_id, r.channel_id, r.author_contact_id, r.title, r.body, r.image_url)
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_approve_post(uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.community_approve_post(uuid, uuid) TO authenticated;
--> statement-breakpoint

-- The portal: whether the space checks posts, and the member's own waiting posts there (newest first).
CREATE FUNCTION app.student_pending_posts(p_sub_account_id uuid, p_contact_id uuid, p_community_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'approval', coalesce((SELECT post_approval FROM public.communities WHERE id = p_community_id AND sub_account_id = p_sub_account_id), false),
    'posts', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', q.id, 'channel_id', q.channel_id, 'channel', ch.name, 'title', q.title,
        'body', q.body, 'image_url', q.image_url, 'created_at', q.created_at) ORDER BY q.created_at DESC)
      FROM public.community_pending_posts q JOIN public.community_channels ch ON ch.id = q.channel_id
      WHERE q.sub_account_id = p_sub_account_id AND q.community_id = p_community_id AND q.author_contact_id = p_contact_id), '[]'::jsonb))
  WHERE app.community_is_member(p_sub_account_id, p_contact_id, p_community_id);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_pending_posts(uuid, uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_pending_posts(uuid, uuid, uuid) TO app_service;
--> statement-breakpoint

-- A member deletes their own waiting post. The image address comes back so the server can remove the file
-- (null: nothing deleted; '': deleted, no image).
CREATE FUNCTION app.community_delete_own_pending(p_sub_account_id uuid, p_contact_id uuid, p_id uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_image text;
BEGIN
  DELETE FROM public.community_pending_posts WHERE id = p_id AND sub_account_id = p_sub_account_id AND author_contact_id = p_contact_id
  RETURNING coalesce(image_url, '') INTO v_image;
  RETURN v_image;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_delete_own_pending(uuid, uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.community_delete_own_pending(uuid, uuid, uuid) TO app_service;
