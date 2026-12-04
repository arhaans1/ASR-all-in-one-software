-- Community: portal members can attach one image to a post (uploaded by the app's server, which checks
-- the signed student session, compresses the image and stores it under media/<account>/community/).
-- Moderators (agency staff, client-account admins, and staff with community.moderate) can delete any
-- post or comment and remove a post's image.

-- A member post with an optional image. The image must be one the server stored for this account.
CREATE FUNCTION app.community_create_post(p_sub_account_id uuid, p_contact_id uuid, p_channel_id uuid, p_title text, p_body text, p_image_url text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE ch record; v_id uuid; v_image text := nullif(trim(coalesce(p_image_url, '')), '');
BEGIN
  SELECT * INTO ch FROM public.community_channels WHERE id = p_channel_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND OR ch.team_only OR NOT app.community_is_member(p_sub_account_id, p_contact_id, ch.community_id) THEN RETURN NULL; END IF;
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
REVOKE ALL ON FUNCTION app.community_create_post(uuid, uuid, uuid, text, text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.community_create_post(uuid, uuid, uuid, text, text, text) TO app_service;
--> statement-breakpoint
-- Members delete their own posts; the image address comes back so the server can remove the file.
CREATE FUNCTION app.community_delete_own_post(p_sub_account_id uuid, p_contact_id uuid, p_id uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_image text;
BEGIN
  DELETE FROM public.community_posts WHERE id = p_id AND sub_account_id = p_sub_account_id AND author_contact_id = p_contact_id
  RETURNING coalesce(image_url, '') INTO v_image;
  RETURN v_image; -- null: nothing deleted; '': deleted, no image
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_delete_own_post(uuid, uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.community_delete_own_post(uuid, uuid, uuid) TO app_service;
--> statement-breakpoint
ALTER POLICY community_posts_update ON public.community_posts
  USING (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate') OR author_user_id = auth.uid());
--> statement-breakpoint
ALTER POLICY community_posts_delete ON public.community_posts
  USING (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate') OR author_user_id = auth.uid());
--> statement-breakpoint
ALTER POLICY community_comments_delete ON public.community_comments
  USING (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate') OR author_user_id = auth.uid());
--> statement-breakpoint
-- "Remove image" on a post (moderators, or the team member who wrote it).
GRANT UPDATE (image_url) ON public.community_posts TO authenticated;
