-- "Remove member" and "Block from rejoining" (docs/COURSES.md "Remove a member").
--
-- app.remove_member takes a contact out of every course and every community and group in their account in one go,
-- whatever gave the access (payment, the team, an automation, a bundle, joining), ends a paused subscription's hold on
-- it so a later payment doesn't give it back, and drops their join requests. Nothing is refunded and no subscription is
-- cancelled. With p_block the contact is also blocked: the guard trigger below keeps any later grant from giving access
-- back until app.unblock_member. The team's own access (source 'team', docs/COURSES.md "Team in the portal") is never
-- touched: that follows their permissions in Settings → Team.

-- Only app.remove_member / app.unblock_member change the block (they set app.member_block).
CREATE FUNCTION app.contacts_block_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF coalesce(current_setting('app.member_block', true), '') = 'on' THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.portal_blocked_at IS NOT NULL OR NEW.portal_blocked_by IS NOT NULL THEN
      RAISE EXCEPTION 'contacts.portal_blocked_at is set by Remove member' USING ERRCODE = '42501';
    END IF;
  ELSIF NEW.portal_blocked_at IS DISTINCT FROM OLD.portal_blocked_at
     OR (NEW.portal_blocked_by IS DISTINCT FROM OLD.portal_blocked_by AND NEW.portal_blocked_by IS NOT NULL) THEN
    -- (portal_blocked_by may go null on its own: the profile's deletion.)
    RAISE EXCEPTION 'contacts.portal_blocked_at is set by Remove member' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.contacts_block_guard() FROM public;
--> statement-breakpoint
CREATE TRIGGER contacts_block_guard BEFORE INSERT OR UPDATE OF portal_blocked_at, portal_blocked_by ON public.contacts
FOR EACH ROW EXECUTE FUNCTION app.contacts_block_guard();
--> statement-breakpoint

-- A blocked contact gets no access. For the team (a signed-in person: the app or the MCP connector) it's an error they
-- see ("unblock them first"); for everything else (payments, automations, bundles, subscriptions paid again, the
-- portal) the row is kept but without access, so the purchase is still on record and nothing fails. The team's own
-- access is never held back.
CREATE FUNCTION app.member_access_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.status <> 'active' OR NEW.source = 'team' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'active' THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = NEW.contact_id AND c.portal_blocked_at IS NOT NULL) THEN RETURN NEW; END IF;
  IF auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'This person is blocked from your courses and community. Unblock them on their contact page first.' USING ERRCODE = 'P0B01';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    NEW.status := OLD.status;
  ELSE
    NEW.status := CASE TG_TABLE_NAME WHEN 'course_enrollments' THEN 'revoked' ELSE 'removed' END;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.member_access_guard() FROM public;
--> statement-breakpoint
CREATE TRIGGER member_access_guard BEFORE INSERT OR UPDATE OF status, source ON public.course_enrollments
FOR EACH ROW EXECUTE FUNCTION app.member_access_guard();
--> statement-breakpoint
CREATE TRIGGER member_access_guard BEFORE INSERT OR UPDATE OF status, source ON public.community_members
FOR EACH ROW EXECUTE FUNCTION app.member_access_guard();
--> statement-breakpoint

-- Join requests from a blocked contact are dropped (they have no access to ask from anyway).
CREATE FUNCTION app.join_request_block_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = NEW.contact_id AND c.portal_blocked_at IS NOT NULL) THEN RETURN NULL; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.join_request_block_guard() FROM public;
--> statement-breakpoint
CREATE TRIGGER join_request_block_guard BEFORE INSERT ON public.community_join_requests
FOR EACH ROW EXECUTE FUNCTION app.join_request_block_guard();
--> statement-breakpoint

CREATE FUNCTION app.assert_member_admin(p_sub_account_id uuid) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL OR p_sub_account_id IS NULL
     OR NOT (app.can(p_sub_account_id, 'courses.edit') AND app.can(p_sub_account_id, 'community.moderate')) THEN
    RAISE EXCEPTION 'Removing and blocking members needs "Edit courses and give access" and "Moderate the community" in this account.' USING ERRCODE = '42501';
  END IF;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.assert_member_admin(uuid) FROM public;
--> statement-breakpoint

-- "Remove member": returns how many courses and communities they lost, and whether they're now blocked.
CREATE FUNCTION app.remove_member(p_contact_id uuid, p_block boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record; v_courses int; v_communities int; v_blocked boolean;
BEGIN
  SELECT ct.id, ct.agency_id, ct.sub_account_id, ct.team_user_id, ct.portal_blocked_at INTO c FROM public.contacts ct WHERE ct.id = p_contact_id;
  PERFORM app.assert_member_admin(c.sub_account_id);
  IF coalesce(p_block, false) AND c.team_user_id IS NOT NULL THEN
    RAISE EXCEPTION 'This is someone on your team. Change their access in Settings → Team instead of blocking them.' USING ERRCODE = '22023';
  END IF;
  -- Counted before anything changes (a course's group follows its course).
  SELECT count(*) INTO v_communities FROM public.community_members WHERE contact_id = c.id AND source <> 'team' AND status = 'active';
  SELECT count(*) INTO v_courses FROM public.course_enrollments WHERE contact_id = c.id AND source <> 'team' AND status = 'active';
  UPDATE public.course_enrollments SET status = 'revoked', paused_subscription_id = NULL
  WHERE contact_id = c.id AND source <> 'team' AND (status = 'active' OR paused_subscription_id IS NOT NULL);
  UPDATE public.community_members SET status = 'removed', paused_subscription_id = NULL
  WHERE contact_id = c.id AND source <> 'team' AND (status = 'active' OR paused_subscription_id IS NOT NULL);
  DELETE FROM public.community_join_requests WHERE contact_id = c.id;
  v_blocked := c.portal_blocked_at IS NOT NULL;
  IF coalesce(p_block, false) AND NOT v_blocked THEN
    PERFORM set_config('app.member_block', 'on', true);
    UPDATE public.contacts SET portal_blocked_at = now(), portal_blocked_by = auth.uid() WHERE id = c.id;
    PERFORM set_config('app.member_block', 'off', true);
    v_blocked := true;
  END IF;
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body, author_user_id)
  VALUES (c.agency_id, c.sub_account_id, c.id,
    'Removed from courses and community: ' || v_courses || CASE WHEN v_courses = 1 THEN ' course' ELSE ' courses' END
      || ' and ' || v_communities || CASE WHEN v_communities = 1 THEN ' community or group' ELSE ' communities and groups' END || '. '
      || CASE WHEN coalesce(p_block, false) THEN 'Blocked from rejoining until someone unblocks them. ' ELSE '' END
      || 'Nothing was refunded.',
    auth.uid());
  RETURN jsonb_build_object('courses', v_courses, 'communities', v_communities, 'blocked', v_blocked);
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.remove_member(uuid, boolean) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.remove_member(uuid, boolean) TO authenticated;
--> statement-breakpoint

-- "Unblock": later purchases, automations and the team can give access again. Nothing is given back by itself.
CREATE FUNCTION app.unblock_member(p_contact_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record;
BEGIN
  SELECT ct.id, ct.agency_id, ct.sub_account_id, ct.portal_blocked_at INTO c FROM public.contacts ct WHERE ct.id = p_contact_id;
  PERFORM app.assert_member_admin(c.sub_account_id);
  IF c.portal_blocked_at IS NULL THEN RETURN false; END IF;
  PERFORM set_config('app.member_block', 'on', true);
  UPDATE public.contacts SET portal_blocked_at = NULL, portal_blocked_by = NULL WHERE id = c.id;
  PERFORM set_config('app.member_block', 'off', true);
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body, author_user_id)
  VALUES (c.agency_id, c.sub_account_id, c.id,
    'Unblocked from courses and community. Nothing was given back: access can be given again by the team, a purchase or an automation.', auth.uid());
  RETURN true;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.unblock_member(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.unblock_member(uuid) TO authenticated;
