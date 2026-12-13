ALTER TABLE "community_members" ADD COLUMN "invite_id" uuid;
--> statement-breakpoint

-- Which invite link a member joined by (docs/COURSES.md "Invite links"): shown on the space's Members tab and the
-- link's card. Additive: a new nullable column (above), its foreign key and index, a guard, and invite_admit now
-- records the link. Deleting a link keeps its members and clears the column.
ALTER TABLE public.community_members ADD CONSTRAINT community_members_invite_fk FOREIGN KEY (invite_id) REFERENCES public.community_invites(id) ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX community_members_invite_idx ON public.community_members (invite_id) WHERE invite_id IS NOT NULL;
--> statement-breakpoint

-- The team can write community_members (RLS): a link can only be one of the same space's own links.
CREATE FUNCTION app.community_member_invite_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.invite_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.community_invites i
    WHERE i.id = NEW.invite_id AND i.community_id = NEW.community_id AND i.sub_account_id = NEW.sub_account_id
  ) THEN
    RAISE EXCEPTION 'that invite link is for another space' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_member_invite_check() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER member_invite_check BEFORE INSERT OR UPDATE OF invite_id, community_id ON public.community_members
  FOR EACH ROW EXECUTE FUNCTION app.community_member_invite_check();
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.invite_admit(p_invite_id uuid, p_contact_id uuid) RETURNS text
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
  INSERT INTO public.community_members (agency_id, sub_account_id, community_id, contact_id, source, invite_id)
  VALUES (i.agency_id, i.sub_account_id, i.community_id, p_contact_id, 'invite', i.id)
  ON CONFLICT (community_id, contact_id) DO NOTHING;
  -- A join request waiting for the same space is answered by the link.
  DELETE FROM public.community_join_requests WHERE community_id = i.community_id AND contact_id = p_contact_id;
  UPDATE public.community_invites SET uses = uses + 1 WHERE id = i.id;
  RETURN 'joined';
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.invite_admit(uuid, uuid) FROM public, anon, authenticated;
