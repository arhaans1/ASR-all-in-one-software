-- Roles and moderation in the member portal (docs/COMMUNITY.md "Roles and moderation"), Courses & Community Phase 1b.
--
-- Owner, admin and moderator. Without a row in community_roles (0937) the team's portal contacts (contacts.team_user_id,
-- 0925) get theirs from their access: the account's owner (or the agency's) is owner of the main community and every
-- group, everyone else with "Moderate the community" is admin, and other team contacts are just "team" (badge only).
-- A row overrides that for one community: the team makes a member a moderator of the main community or one group.
-- Owners, admins and moderators moderate in the portal (pin, delete posts and comments, approve or decline waiting
-- posts and join requests, close polls) through the app.student_mod_* functions below, which the portal calls with
-- app_service after the signed student session. Moderators can't remove the team's own posts or comments.
--
-- Additive: a new table's policies and triggers, new functions, and 0605's app.community_submit_post replaced (same
-- signature and grants) so owners, admins and moderators skip post approval.

ALTER TABLE public.community_roles ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_roles_select ON public.community_roles FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_roles_write ON public.community_roles FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')))
  WITH CHECK (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')));
--> statement-breakpoint
REVOKE ALL ON public.community_roles FROM anon;
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_roles FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_roles FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint

-- A contact's role in a community: 'owner', 'admin', 'moderator', 'team' (a team contact without moderation), or null
-- (a member). Internal: no grants.
CREATE FUNCTION app.community_role(p_community_id uuid, p_contact_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(
    (SELECT r.role FROM public.community_roles r WHERE r.community_id = p_community_id AND r.contact_id = p_contact_id),
    (SELECT CASE
       WHEN EXISTS (SELECT 1 FROM public.memberships m JOIN public.roles ro ON ro.id = m.role_id
                    WHERE m.user_id = ct.team_user_id AND m.agency_id = ct.agency_id AND m.status = 'active'
                      AND ((m.sub_account_id = ct.sub_account_id AND ro.key = 'sub_owner') OR (m.sub_account_id IS NULL AND ro.key = 'agency_owner')))
         THEN 'owner'
       WHEN app.user_can(ct.sub_account_id, ct.team_user_id, 'community.moderate') THEN 'admin'
       ELSE 'team' END
     FROM public.contacts ct JOIN public.communities cm ON cm.id = p_community_id AND cm.sub_account_id = ct.sub_account_id
     WHERE ct.id = p_contact_id AND ct.team_user_id IS NOT NULL));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_role(uuid, uuid) FROM public;
--> statement-breakpoint

-- The viewer's role when they can moderate this community (an active member who is owner, admin or moderator), else null.
CREATE FUNCTION app.community_moderator_role(p_sub_account_id uuid, p_contact_id uuid, p_community_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT r FROM (SELECT app.community_role(p_community_id, p_contact_id) AS r) x
  WHERE r IN ('owner', 'admin', 'moderator') AND app.community_is_member(p_sub_account_id, p_contact_id, p_community_id);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_moderator_role(uuid, uuid, uuid) FROM public;
--> statement-breakpoint

-- Whether the viewer may remove a post or comment by this author: owners and admins anything, moderators anything but
-- the team's (written in the app, or by a team contact or another owner or admin).
CREATE FUNCTION app.community_mod_can_remove(p_role text, p_community_id uuid, p_author_contact uuid, p_author_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p_role IN ('owner', 'admin')
    OR (p_role = 'moderator' AND p_author_user IS NULL
        AND coalesce(app.community_role(p_community_id, p_author_contact), 'member') IN ('member', 'moderator'));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_mod_can_remove(text, uuid, uuid, uuid) FROM public;
--> statement-breakpoint

-- Owners, admins and moderators post straight away in a space that checks posts (0605's function, otherwise unchanged).
CREATE OR REPLACE FUNCTION app.community_submit_post(p_sub_account_id uuid, p_contact_id uuid, p_channel_id uuid, p_title text, p_body text, p_image_url text) RETURNS jsonb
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
  IF v_approval AND app.community_moderator_role(p_sub_account_id, p_contact_id, ch.community_id) IS NULL THEN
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

-- The portal: the viewer's role in this community and the badges to show ({ contact_id: role } for everyone with a
-- role here). Null when the viewer isn't a member.
CREATE FUNCTION app.student_community_roles(p_sub_account_id uuid, p_contact_id uuid, p_community_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'me', app.community_moderator_role(p_sub_account_id, p_contact_id, p_community_id),
    'roles', coalesce((SELECT jsonb_object_agg(x.id, x.role) FROM (
      SELECT c.id, app.community_role(p_community_id, c.id) AS role FROM (
        SELECT r.contact_id AS id FROM public.community_roles r WHERE r.community_id = p_community_id
        UNION SELECT ct.id FROM public.contacts ct WHERE ct.sub_account_id = p_sub_account_id AND ct.team_user_id IS NOT NULL) c) x
      WHERE x.role IS NOT NULL), '{}'::jsonb))
  WHERE app.community_is_member(p_sub_account_id, p_contact_id, p_community_id);
$$;
--> statement-breakpoint

-- Pins or unpins a post. False when it's not there or the viewer can't moderate it.
CREATE FUNCTION app.student_mod_pin(p_sub_account_id uuid, p_contact_id uuid, p_post_id uuid, p_pinned boolean) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_community uuid;
BEGIN
  SELECT community_id INTO v_community FROM public.community_posts WHERE id = p_post_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND OR app.community_moderator_role(p_sub_account_id, p_contact_id, v_community) IS NULL THEN RETURN false; END IF;
  UPDATE public.community_posts SET pinned = coalesce(p_pinned, false) WHERE id = p_post_id;
  RETURN true;
END; $$;
--> statement-breakpoint

-- Deletes a post (with its comments). Returns its image address so the server can remove a member's upload
-- (null: nothing deleted; '': deleted, no image).
CREATE FUNCTION app.student_mod_delete_post(p_sub_account_id uuid, p_contact_id uuid, p_post_id uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE p public.community_posts; v_image text;
BEGIN
  SELECT * INTO p FROM public.community_posts WHERE id = p_post_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND OR NOT coalesce(app.community_mod_can_remove(app.community_moderator_role(p_sub_account_id, p_contact_id, p.community_id),
                                                            p.community_id, p.author_contact_id, p.author_user_id), false) THEN
    RETURN NULL;
  END IF;
  DELETE FROM public.community_posts WHERE id = p_post_id RETURNING coalesce(image_url, '') INTO v_image;
  RETURN v_image;
END; $$;
--> statement-breakpoint

CREATE FUNCTION app.student_mod_delete_comment(p_sub_account_id uuid, p_contact_id uuid, p_comment_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record;
BEGIN
  SELECT cc.author_contact_id, cc.author_user_id, p.community_id INTO c
  FROM public.community_comments cc JOIN public.community_posts p ON p.id = cc.post_id
  WHERE cc.id = p_comment_id AND cc.sub_account_id = p_sub_account_id;
  IF NOT FOUND OR NOT coalesce(app.community_mod_can_remove(app.community_moderator_role(p_sub_account_id, p_contact_id, c.community_id),
                                                            c.community_id, c.author_contact_id, c.author_user_id), false) THEN
    RETURN false;
  END IF;
  DELETE FROM public.community_comments WHERE id = p_comment_id;
  RETURN true;
END; $$;
--> statement-breakpoint

-- Closes (or opens again) a post's poll.
CREATE FUNCTION app.student_mod_close_poll(p_sub_account_id uuid, p_contact_id uuid, p_post_id uuid, p_closed boolean) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_community uuid;
BEGIN
  SELECT community_id INTO v_community FROM public.community_posts
  WHERE id = p_post_id AND sub_account_id = p_sub_account_id AND poll_options IS NOT NULL;
  IF NOT FOUND OR app.community_moderator_role(p_sub_account_id, p_contact_id, v_community) IS NULL THEN RETURN false; END IF;
  UPDATE public.community_posts SET poll_closed_at = CASE WHEN p_closed THEN now() END WHERE id = p_post_id;
  RETURN true;
END; $$;
--> statement-breakpoint

-- What waits for a moderator in this community: members' posts waiting for approval and requests to join, oldest
-- first. Null when the viewer can't moderate here.
CREATE FUNCTION app.student_mod_queue(p_sub_account_id uuid, p_contact_id uuid, p_community_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'posts', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', q.id, 'channel', ch.name, 'title', q.title, 'body', q.body, 'image_url', q.image_url,
        'created_at', q.created_at, 'author', app.community_author(q.author_contact_id, NULL)) ORDER BY q.created_at)
      FROM (SELECT * FROM public.community_pending_posts WHERE community_id = p_community_id AND sub_account_id = p_sub_account_id
            ORDER BY created_at LIMIT 100) q
      JOIN public.community_channels ch ON ch.id = q.channel_id), '[]'::jsonb),
    'requests', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', j.id, 'questions', j.questions, 'answers', j.answers, 'created_at', j.created_at,
        'author', app.community_author(j.contact_id, NULL)) ORDER BY j.created_at)
      FROM (SELECT * FROM public.community_join_requests WHERE community_id = p_community_id AND sub_account_id = p_sub_account_id
            ORDER BY created_at LIMIT 100) j), '[]'::jsonb))
  WHERE app.community_moderator_role(p_sub_account_id, p_contact_id, p_community_id) IS NOT NULL;
$$;
--> statement-breakpoint

-- Approves or declines a waiting post, as app.community_approve_post does for the team. Returns { ok, post_id } or,
-- for a decline, { ok, image_url } (the server removes the member's upload); null when it's gone or not theirs to
-- decide. Refused (22023) when the member can no longer post there.
CREATE FUNCTION app.student_mod_decide_post(p_sub_account_id uuid, p_contact_id uuid, p_pending_id uuid, p_approve boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.community_pending_posts; v_id uuid;
BEGIN
  SELECT * INTO r FROM public.community_pending_posts WHERE id = p_pending_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND OR app.community_moderator_role(p_sub_account_id, p_contact_id, r.community_id) IS NULL THEN RETURN NULL; END IF;
  DELETE FROM public.community_pending_posts WHERE id = p_pending_id;
  IF NOT p_approve THEN RETURN jsonb_build_object('ok', true, 'image_url', coalesce(r.image_url, '')); END IF;
  IF NOT app.community_is_member(p_sub_account_id, r.author_contact_id, r.community_id)
    OR EXISTS (SELECT 1 FROM public.community_channels WHERE id = r.channel_id AND team_only) THEN
    RAISE EXCEPTION 'author can no longer post here' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.community_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, title, body, image_url)
  VALUES (r.agency_id, r.sub_account_id, r.community_id, r.channel_id, r.author_contact_id, r.title, r.body, r.image_url)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('ok', true, 'post_id', v_id);
END; $$;
--> statement-breakpoint

-- Approves or declines a request to join, as app.community_approve_join does for the team. False when it's gone or
-- not theirs to decide.
CREATE FUNCTION app.student_mod_decide_join(p_sub_account_id uuid, p_contact_id uuid, p_request_id uuid, p_approve boolean) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.community_join_requests;
BEGIN
  SELECT * INTO r FROM public.community_join_requests WHERE id = p_request_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND OR app.community_moderator_role(p_sub_account_id, p_contact_id, r.community_id) IS NULL THEN RETURN false; END IF;
  DELETE FROM public.community_join_requests WHERE id = p_request_id;
  IF p_approve THEN
    INSERT INTO public.community_members (agency_id, sub_account_id, community_id, contact_id, source)
    VALUES (r.agency_id, r.sub_account_id, r.community_id, r.contact_id, 'join')
    ON CONFLICT (community_id, contact_id) DO UPDATE SET status = 'active', updated_at = now();
  END IF;
  RETURN true;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_community_roles(uuid, uuid, uuid), app.student_mod_pin(uuid, uuid, uuid, boolean),
  app.student_mod_delete_post(uuid, uuid, uuid), app.student_mod_delete_comment(uuid, uuid, uuid),
  app.student_mod_close_poll(uuid, uuid, uuid, boolean), app.student_mod_queue(uuid, uuid, uuid),
  app.student_mod_decide_post(uuid, uuid, uuid, boolean), app.student_mod_decide_join(uuid, uuid, uuid, boolean) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_community_roles(uuid, uuid, uuid), app.student_mod_pin(uuid, uuid, uuid, boolean),
  app.student_mod_delete_post(uuid, uuid, uuid), app.student_mod_delete_comment(uuid, uuid, uuid),
  app.student_mod_close_poll(uuid, uuid, uuid, boolean), app.student_mod_queue(uuid, uuid, uuid),
  app.student_mod_decide_post(uuid, uuid, uuid, boolean), app.student_mod_decide_join(uuid, uuid, uuid, boolean) TO app_service;
