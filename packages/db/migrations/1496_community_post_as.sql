-- Community "Post as" and "Change author" (docs/COMMUNITY.md "Post as and changing authors").
--
-- • Post as: an account's owners and admins (app.can_manage_sub_account, with the Community module) may write a team
--   post, scheduled post or comment / reply as anyone on the account's team (app.is_account_person). Everyone else still
--   writes only as themselves; members (contacts) never reach these tables' team paths.
-- • Change author: owners and admins move one team post, comment / reply or scheduled post to another team member
--   (app.community_change_author), or every one of a person's in the account or one community
--   (app.community_transfer_posts, with a count-only preview). Only author_user_id changes: text, images, dates, pins,
--   likes, comments and schedules stay. Nothing is posted again, nobody is notified, and no points move (team authors
--   never earn points, and member posts can't change author). Every change is written to the account's activity log.
--
-- Additive: new permissive insert policies, a guard on scheduled posts' author, new functions.

-- ── Who may post as whom ────────────────────────────────────────────────────────────────────────────────────────
-- True when the signed-in person may write as p_user in this account: owners and admins with Community, and p_user
-- is on the account's team.
CREATE FUNCTION app.community_can_post_as(p_agency_id uuid, p_sub_account_id uuid, p_user_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p_user_id IS NOT NULL AND (SELECT auth.uid()) IS NOT NULL
    AND app.has_module(p_sub_account_id, 'community')
    AND app.can_manage_sub_account(p_sub_account_id)
    AND app.is_account_person(p_agency_id, p_sub_account_id, p_user_id);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_can_post_as(uuid, uuid, uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.community_can_post_as(uuid, uuid, uuid) TO authenticated;
--> statement-breakpoint

-- Team posts, comments and scheduled posts written as someone else on the team (owners and admins). The existing
-- policies still let everyone with Community write as themselves.
CREATE POLICY community_posts_insert_as ON public.community_posts FOR INSERT TO authenticated
  WITH CHECK (author_contact_id IS NULL AND comment_count = 0 AND like_count = 0
    AND app.community_can_post_as(agency_id, sub_account_id, author_user_id));
--> statement-breakpoint
CREATE POLICY community_comments_insert_as ON public.community_comments FOR INSERT TO authenticated
  WITH CHECK (author_contact_id IS NULL AND like_count = 0
    AND app.community_can_post_as(agency_id, sub_account_id, author_user_id));
--> statement-breakpoint
CREATE POLICY community_scheduled_posts_insert_as ON public.community_scheduled_posts FOR INSERT TO authenticated
  WITH CHECK (app.community_can_post_as(agency_id, sub_account_id, author_user_id));
--> statement-breakpoint

-- A scheduled post's author changes only to someone the person may post as (moderators and writers can still move
-- and edit it, but not hand it to someone else).
CREATE FUNCTION app.community_scheduled_author_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.author_user_id IS DISTINCT FROM OLD.author_user_id
     AND NOT app.community_can_post_as(NEW.agency_id, NEW.sub_account_id, NEW.author_user_id) THEN
    RAISE EXCEPTION 'only owners and admins can change who a post is by' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_scheduled_author_guard() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER author_guard BEFORE UPDATE OF author_user_id ON public.community_scheduled_posts FOR EACH ROW
  EXECUTE FUNCTION app.community_scheduled_author_guard();
--> statement-breakpoint

-- A team member's name for the activity log.
CREATE FUNCTION app.community_person_name(p_user_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((SELECT coalesce(nullif(btrim(p.full_name), ''), p.email) FROM public.profiles p WHERE p.id = p_user_id), 'Someone');
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_person_name(uuid) FROM public, anon, authenticated;
--> statement-breakpoint

-- ── One post, comment or scheduled post ─────────────────────────────────────────────────────────────────────────
-- p_kind: 'post', 'comment' (a comment or a reply) or 'scheduled'. Owners and admins with Community; p_to must be on
-- the account's team; only team-written items change author (a member's post stays theirs). Returns
-- {changed, from_user_id, to_user_id}; changed is false when it was already by p_to.
CREATE FUNCTION app.community_change_author(p_sub_account_id uuid, p_kind text, p_id uuid, p_to uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid; v_contact uuid; v_from uuid; v_community uuid; v_label text;
BEGIN
  IF NOT (app.has_module(p_sub_account_id, 'community') AND app.can_manage_sub_account(p_sub_account_id)) THEN
    RAISE EXCEPTION 'permission denied: only owners and admins can change who a post is by' USING ERRCODE = '42501';
  END IF;
  IF p_kind NOT IN ('post', 'comment', 'scheduled') THEN RAISE EXCEPTION 'unknown kind' USING ERRCODE = '22023'; END IF;
  SELECT s.agency_id INTO v_agency FROM public.sub_accounts s WHERE s.id = p_sub_account_id;
  IF p_to IS NULL OR NOT app.is_account_person(v_agency, p_sub_account_id, p_to) THEN
    RAISE EXCEPTION 'that person is not on this account''s team' USING ERRCODE = '22023';
  END IF;

  IF p_kind = 'post' THEN
    SELECT p.author_contact_id, p.author_user_id, p.community_id INTO v_contact, v_from, v_community
    FROM public.community_posts p WHERE p.id = p_id AND p.sub_account_id = p_sub_account_id FOR UPDATE;
  ELSIF p_kind = 'comment' THEN
    SELECT c.author_contact_id, c.author_user_id, p.community_id INTO v_contact, v_from, v_community
    FROM public.community_comments c JOIN public.community_posts p ON p.id = c.post_id
    WHERE c.id = p_id AND c.sub_account_id = p_sub_account_id FOR UPDATE OF c;
  ELSE
    SELECT NULL::uuid, s.author_user_id, s.community_id INTO v_contact, v_from, v_community
    FROM public.community_scheduled_posts s WHERE s.id = p_id AND s.sub_account_id = p_sub_account_id FOR UPDATE;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  IF v_contact IS NOT NULL THEN
    RAISE EXCEPTION 'only posts written by the team can change author' USING ERRCODE = '22023';
  END IF;
  IF v_from IS NOT DISTINCT FROM p_to THEN
    RETURN jsonb_build_object('changed', false, 'from_user_id', v_from, 'to_user_id', p_to);
  END IF;

  v_label := 'Author: ' || CASE WHEN v_from IS NULL THEN 'a removed team member' ELSE app.community_person_name(v_from) END
    || ' → ' || app.community_person_name(p_to);
  IF p_kind = 'post' THEN
    UPDATE public.community_posts SET author_user_id = p_to WHERE id = p_id;
  ELSIF p_kind = 'comment' THEN
    UPDATE public.community_comments SET author_user_id = p_to WHERE id = p_id;
  ELSE
    UPDATE public.community_scheduled_posts SET author_user_id = p_to WHERE id = p_id;
  END IF;

  IF p_kind = 'scheduled' THEN
    -- Its own audit trigger logged the update: add who it moved from and to.
    UPDATE public.audit_log a SET metadata = a.metadata || jsonb_build_object('label', v_label, 'from_user_id', v_from,
      'to_user_id', p_to, 'community_id', v_community)
    WHERE a.entity_type = 'community_scheduled_posts' AND a.entity_id = p_id AND a.action = 'update' AND a.created_at = now();
  ELSE
    INSERT INTO public.audit_log (agency_id, sub_account_id, actor_user_id, impersonator_user_id, action, entity_type, entity_id, metadata)
    VALUES (v_agency, p_sub_account_id, (SELECT auth.uid()), app.impersonator_id(), 'update',
      CASE p_kind WHEN 'post' THEN 'community_posts' ELSE 'community_comments' END, p_id,
      jsonb_build_object('changed', jsonb_build_array('author_user_id'), 'label', v_label, 'from_user_id', v_from,
        'to_user_id', p_to, 'community_id', v_community));
  END IF;
  RETURN jsonb_build_object('changed', true, 'from_user_id', v_from, 'to_user_id', p_to);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_change_author(uuid, text, uuid, uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.community_change_author(uuid, text, uuid, uuid) TO authenticated;
--> statement-breakpoint

-- ── Everything one person wrote ─────────────────────────────────────────────────────────────────────────────────
-- Moves p_from's team posts, comments / replies and scheduled posts to p_to, in the whole account or one community
-- (p_community_id). p_from may have left the team; p_to must be on it. With p_preview it only counts (exactly what a
-- transfer would move now). Returns {posts, replies, scheduled, moved}.
CREATE FUNCTION app.community_transfer_posts(p_sub_account_id uuid, p_from uuid, p_to uuid, p_community_id uuid DEFAULT NULL,
  p_preview boolean DEFAULT true) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid; v_posts int; v_replies int; v_scheduled int; v_label text;
BEGIN
  IF NOT (app.has_module(p_sub_account_id, 'community') AND app.can_manage_sub_account(p_sub_account_id)) THEN
    RAISE EXCEPTION 'permission denied: only owners and admins can transfer posts' USING ERRCODE = '42501';
  END IF;
  SELECT s.agency_id INTO v_agency FROM public.sub_accounts s WHERE s.id = p_sub_account_id;
  IF p_from IS NULL OR p_to IS NULL OR p_from = p_to THEN
    RAISE EXCEPTION 'pick two different team members' USING ERRCODE = '22023';
  END IF;
  IF NOT app.is_account_person(v_agency, p_sub_account_id, p_to) THEN
    RAISE EXCEPTION 'that person is not on this account''s team' USING ERRCODE = '22023';
  END IF;
  IF p_community_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.communities c WHERE c.id = p_community_id AND c.sub_account_id = p_sub_account_id) THEN
    RAISE EXCEPTION 'community not found' USING ERRCODE = 'P0002';
  END IF;
  -- One transfer per account at a time, so the preview's count and the move see the same rows.
  PERFORM pg_advisory_xact_lock(hashtextextended('community-transfer:' || p_sub_account_id::text, 0));

  SELECT count(*)::int INTO v_posts FROM public.community_posts p
  WHERE p.sub_account_id = p_sub_account_id AND p.author_user_id = p_from AND p.author_contact_id IS NULL
    AND (p_community_id IS NULL OR p.community_id = p_community_id);
  SELECT count(*)::int INTO v_replies FROM public.community_comments c JOIN public.community_posts p ON p.id = c.post_id
  WHERE c.sub_account_id = p_sub_account_id AND c.author_user_id = p_from AND c.author_contact_id IS NULL
    AND (p_community_id IS NULL OR p.community_id = p_community_id);
  SELECT count(*)::int INTO v_scheduled FROM public.community_scheduled_posts s
  WHERE s.sub_account_id = p_sub_account_id AND s.author_user_id = p_from
    AND (p_community_id IS NULL OR s.community_id = p_community_id);

  IF p_preview OR v_posts + v_replies + v_scheduled = 0 THEN
    RETURN jsonb_build_object('posts', v_posts, 'replies', v_replies, 'scheduled', v_scheduled, 'moved', false);
  END IF;

  UPDATE public.community_posts p SET author_user_id = p_to
  WHERE p.sub_account_id = p_sub_account_id AND p.author_user_id = p_from AND p.author_contact_id IS NULL
    AND (p_community_id IS NULL OR p.community_id = p_community_id);
  UPDATE public.community_comments c SET author_user_id = p_to FROM public.community_posts p
  WHERE p.id = c.post_id AND c.sub_account_id = p_sub_account_id AND c.author_user_id = p_from AND c.author_contact_id IS NULL
    AND (p_community_id IS NULL OR p.community_id = p_community_id);
  UPDATE public.community_scheduled_posts s SET author_user_id = p_to
  WHERE s.sub_account_id = p_sub_account_id AND s.author_user_id = p_from
    AND (p_community_id IS NULL OR s.community_id = p_community_id);

  v_label := app.community_person_name(p_from) || ' → ' || app.community_person_name(p_to) || ': '
    || v_posts || CASE WHEN v_posts = 1 THEN ' post, ' ELSE ' posts, ' END
    || v_replies || CASE WHEN v_replies = 1 THEN ' comment or reply, ' ELSE ' comments and replies, ' END
    || v_scheduled || CASE WHEN v_scheduled = 1 THEN ' scheduled post' ELSE ' scheduled posts' END
    || CASE WHEN p_community_id IS NULL THEN ' (whole account)'
       ELSE ' in ' || coalesce((SELECT c.name FROM public.communities c WHERE c.id = p_community_id), 'a community') END;
  -- The scheduled posts' own audit rows say whom they moved from and to.
  UPDATE public.audit_log a SET metadata = a.metadata || jsonb_build_object('label', 'Author: ' || app.community_person_name(p_from)
      || ' → ' || app.community_person_name(p_to), 'from_user_id', p_from, 'to_user_id', p_to)
  WHERE a.sub_account_id = p_sub_account_id AND a.entity_type = 'community_scheduled_posts' AND a.action = 'update'
    AND a.created_at = now() AND a.metadata -> 'changed' ? 'author_user_id';
  INSERT INTO public.audit_log (agency_id, sub_account_id, actor_user_id, impersonator_user_id, action, entity_type, entity_id, metadata)
  VALUES (v_agency, p_sub_account_id, (SELECT auth.uid()), app.impersonator_id(), 'update', 'community_author_transfers', p_community_id,
    jsonb_build_object('label', v_label, 'from_user_id', p_from, 'to_user_id', p_to, 'community_id', p_community_id,
      'posts', v_posts, 'replies', v_replies, 'scheduled', v_scheduled));
  RETURN jsonb_build_object('posts', v_posts, 'replies', v_replies, 'scheduled', v_scheduled, 'moved', true);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_transfer_posts(uuid, uuid, uuid, uuid, boolean) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.community_transfer_posts(uuid, uuid, uuid, uuid, boolean) TO authenticated;
