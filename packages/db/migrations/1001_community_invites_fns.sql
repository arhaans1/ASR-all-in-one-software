-- Invite links (docs/COURSES.md "Invite links"). The team makes links for the main community or a group (not a
-- course's group: that comes with the course); anyone with a link joins it, whatever its "Who can join", until the
-- link is turned off, its date passes or its uses run out. A signed-out visitor enters their name and email (the
-- contact is found by email or added, source "Community: invite link") and gets a sign-in link; a signed-in member
-- joins with one click. Removed and blocked people, and the team's own portal identities, are never let in this way.
--
-- The team reads links under RLS (the Community module) and only account managers make, change and delete them (like
-- the community's other settings). The token comes from the database and `uses` is counted only here: a new link's
-- token, uses and maker are set by its trigger, and the team's update grants leave both out. Every function below is
-- for the portal's server (app_service). Additive: a new table (1000) with its policies, grants and triggers, and new
-- functions.

ALTER TABLE public.community_invites ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_invites_select ON public.community_invites FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_invites_insert ON public.community_invites FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'community') AND app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY community_invites_update ON public.community_invites FOR UPDATE TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND app.can_manage_sub_account(sub_account_id))
  WITH CHECK (app.has_module(sub_account_id, 'community') AND app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY community_invites_delete ON public.community_invites FOR DELETE TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
REVOKE ALL ON public.community_invites FROM anon;
--> statement-breakpoint
REVOKE UPDATE, TRUNCATE ON public.community_invites FROM authenticated;
--> statement-breakpoint
GRANT UPDATE (label, expires_at, max_uses, disabled_at) ON public.community_invites TO authenticated;
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_invites FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_invites FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint

-- Links only for the main community or a group without a course, in the same account. A new link always gets a
-- fresh token, no uses and the person who made it, whatever the insert says.
CREATE FUNCTION app.community_invite_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.communities c WHERE c.id = NEW.community_id AND c.sub_account_id = NEW.sub_account_id AND c.course_id IS NULL) THEN
    RAISE EXCEPTION 'a course''s group comes with the course' USING ERRCODE = '22023';
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.token := replace(gen_random_uuid()::text, '-', '');
    NEW.uses := 0;
    NEW.created_by := auth.uid();
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_invite_check() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER community_invite_check BEFORE INSERT OR UPDATE OF community_id ON public.community_invites
  FOR EACH ROW EXECUTE FUNCTION app.community_invite_check();
--> statement-breakpoint

-- What the invite page shows for a link: the space (published only) and whether the link still works
-- ('ok', 'off', 'expired', 'used_up'). NULL when there's no such link in this account.
CREATE FUNCTION app.portal_invite(p_sub_account_id uuid, p_token text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'community_id', c.id, 'kind', c.kind, 'name', c.name, 'description', left(c.description, 500),
    'icon_url', c.icon_url, 'cover_url', c.cover_image_url,
    'state', CASE WHEN i.disabled_at IS NOT NULL THEN 'off'
                  WHEN i.expires_at IS NOT NULL AND i.expires_at <= now() THEN 'expired'
                  WHEN i.max_uses IS NOT NULL AND i.uses >= i.max_uses THEN 'used_up'
                  ELSE 'ok' END)
  FROM public.community_invites i
  JOIN public.communities c ON c.id = i.community_id AND c.status = 'published' AND c.course_id IS NULL
  JOIN public.sub_accounts s ON s.id = i.sub_account_id AND s.deleted_at IS NULL
  WHERE i.sub_account_id = p_sub_account_id AND i.token = p_token;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.portal_invite(uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.portal_invite(uuid, text) TO app_service;
--> statement-breakpoint

-- Lets a contact in by a link. Returns 'joined' (a new member: the link's uses go up by one), 'member' (already in:
-- nothing counted), 'closed' (removed or blocked, or a team identity) or 'invalid' (no such link, or it's off,
-- expired or used up). Not granted to anyone: called by the two functions below.
CREATE FUNCTION app.invite_admit(p_invite_id uuid, p_contact_id uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE i public.community_invites; v_status text;
BEGIN
  -- Locks the link so two people can't both take its last use.
  SELECT * INTO i FROM public.community_invites WHERE id = p_invite_id FOR UPDATE;
  IF NOT FOUND OR i.disabled_at IS NOT NULL OR (i.expires_at IS NOT NULL AND i.expires_at <= now())
     OR (i.max_uses IS NOT NULL AND i.uses >= i.max_uses)
     OR NOT EXISTS (SELECT 1 FROM public.communities c WHERE c.id = i.community_id AND c.status = 'published' AND c.course_id IS NULL) THEN
    RETURN 'invalid';
  END IF;
  IF EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = p_contact_id AND c.sub_account_id = i.sub_account_id
             AND (c.portal_blocked_at IS NOT NULL OR c.team_user_id IS NOT NULL)) THEN
    RETURN 'closed';
  END IF;
  SELECT status INTO v_status FROM public.community_members WHERE community_id = i.community_id AND contact_id = p_contact_id;
  IF v_status = 'removed' THEN
    RETURN 'closed';
  END IF;
  IF v_status = 'active' THEN
    RETURN 'member';
  END IF;
  INSERT INTO public.community_members (agency_id, sub_account_id, community_id, contact_id, source)
  VALUES (i.agency_id, i.sub_account_id, i.community_id, p_contact_id, 'invite')
  ON CONFLICT (community_id, contact_id) DO NOTHING;
  -- A join request waiting for the same space is answered by the link.
  DELETE FROM public.community_join_requests WHERE community_id = i.community_id AND contact_id = p_contact_id;
  UPDATE public.community_invites SET uses = uses + 1 WHERE id = i.id;
  RETURN 'joined';
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.invite_admit(uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint

-- A signed-out visitor joins by a link with their name and email. The contact is found by email, or added; an
-- existing contact's details are never changed by a visitor. The server emails a sign-in link for 'joined' and
-- 'member' and shows the same words for both.
CREATE FUNCTION app.portal_invite_join(p_sub_account_id uuid, p_token text, p_first_name text, p_last_name text, p_email text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE i public.community_invites; v_email text := nullif(lower(btrim(p_email)), ''); v_contact uuid; v_result text;
BEGIN
  IF v_email IS NULL OR v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' OR length(v_email) > 254 THEN
    RAISE EXCEPTION 'enter a valid email' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO i FROM public.community_invites WHERE sub_account_id = p_sub_account_id AND token = p_token;
  IF NOT FOUND OR (app.portal_invite(p_sub_account_id, p_token) ->> 'state') IS DISTINCT FROM 'ok' THEN
    RETURN 'invalid';
  END IF;
  v_contact := app.match_contact(p_sub_account_id, v_email, NULL);
  IF v_contact IS NULL THEN
    INSERT INTO public.contacts (agency_id, sub_account_id, first_name, last_name, email, source)
    VALUES (i.agency_id, p_sub_account_id, left(nullif(btrim(p_first_name), ''), 100), left(nullif(btrim(p_last_name), ''), 100), v_email, 'Community: invite link')
    RETURNING id INTO v_contact;
  END IF;
  v_result := app.invite_admit(i.id, v_contact);
  IF v_result = 'joined' AND EXISTS (SELECT 1 FROM public.communities c WHERE c.id = i.community_id AND c.kind = 'general') THEN
    PERFORM app.portal_about_count(p_sub_account_id, 'join');
  END IF;
  RETURN v_result;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.portal_invite_join(uuid, text, text, text, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.portal_invite_join(uuid, text, text, text, text) TO app_service;
--> statement-breakpoint

-- A signed-in member joins by a link (after the signed student session).
CREATE FUNCTION app.student_invite_join(p_sub_account_id uuid, p_contact_id uuid, p_token text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_id uuid;
BEGIN
  SELECT id INTO v_id FROM public.community_invites WHERE sub_account_id = p_sub_account_id AND token = p_token;
  IF v_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.contacts WHERE id = p_contact_id AND sub_account_id = p_sub_account_id) THEN
    RETURN 'invalid';
  END IF;
  RETURN app.invite_admit(v_id, p_contact_id);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_invite_join(uuid, uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_invite_join(uuid, uuid, text) TO app_service;
