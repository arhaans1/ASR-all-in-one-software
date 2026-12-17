-- Community Phase 1 (docs/COMMUNITY.md "Tiers", "Channels", "Locked groups", "Upgrade pages", "Sidebar"; docs/PORTAL-THEME.md).
--
-- Additive: 1441's tables get their policies, triggers and checks; new functions; and, with the same signatures and
-- grants, app.grant_course, app.grant_community, app.community_feed_page, app.student_space and app.portal_look
-- return more (or keep a 'tier' source from blocking a later payment's).
--
-- Tiers: a member's effective tier in a portal is the highest-ranked active community_member_tiers row (a
-- subscription's only while its access isn't paused). app.tier_access(portal, contact) is the one place that says what
-- tiers open: every group and course granted by that tier or a lower one. app.sync_member_tier writes it as real
-- access, rows in course_enrollments and community_members with source 'tier', so every existing check (the portal,
-- lessons, community_is_member, the team's lists, MCP) keeps working unchanged. Tier access only ever adds: rows from
-- other sources are never touched, and a 'tier' row becomes the other source's when a payment, the team or an
-- automation grants the same course or group. Sync runs when a member's tier rows change (trigger), when other access
-- ends (so a tier still covering it gives it back), and for the whole portal after the team publishes tier changes
-- (app.resync_portal_tiers).
--
-- Payments: a paid order for a product in product_tier_access gives its tier (source payment, or subscription);
-- any refund of that order, partial or full, takes the tier away; a full refund of a tier product also takes away
-- what its payment gave (course and group of the product), so the member keeps the portal only through another grant.
-- Ending a subscription the way that already removes its access (app.set_subscription_state) removes its tier; a plan
-- change swaps the tier for the new plan's. Refunds of products without a tier behave exactly as before.

-- ── Channels ────────────────────────────────────────────────────────────────────────────────────────────────────
UPDATE public.community_channels SET posting_rule = 'team' WHERE team_only AND posting_rule <> 'team';
--> statement-breakpoint
ALTER TABLE public.community_channels ADD CONSTRAINT community_channels_pinned_post_fk FOREIGN KEY (pinned_post_id)
  REFERENCES public.community_posts(id) ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX community_posts_channel_created_idx ON public.community_posts USING btree (channel_id, created_at);
--> statement-breakpoint

-- team_only and posting_rule say the same thing for 'team': whichever one a write changed wins.
CREATE FUNCTION app.channel_rule_sync() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.team_only THEN NEW.posting_rule := 'team'; ELSIF NEW.posting_rule = 'team' THEN NEW.team_only := true; END IF;
  ELSIF NEW.posting_rule IS DISTINCT FROM OLD.posting_rule THEN
    NEW.team_only := NEW.posting_rule = 'team';
  ELSIF NEW.team_only IS DISTINCT FROM OLD.team_only THEN
    NEW.posting_rule := CASE WHEN NEW.team_only THEN 'team' WHEN NEW.posting_rule = 'team' THEN 'all' ELSE NEW.posting_rule END;
  END IF;
  -- A channel's pinned post is one of its own posts.
  IF NEW.pinned_post_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.pinned_post_id IS DISTINCT FROM OLD.pinned_post_id)
    AND NOT EXISTS (SELECT 1 FROM public.community_posts p WHERE p.id = NEW.pinned_post_id AND p.channel_id = NEW.id) THEN
    RAISE EXCEPTION 'the pinned post must be in this channel' USING ERRCODE = '22023';
  END IF;
  IF cardinality(NEW.post_tier_ids) > 0 AND EXISTS (
      SELECT 1 FROM unnest(NEW.post_tier_ids) x(id)
      WHERE NOT EXISTS (SELECT 1 FROM public.community_tiers t JOIN public.communities cm ON cm.id = NEW.community_id
                        WHERE t.id = x.id AND t.portal_id = cm.portal_id)) THEN
    RAISE EXCEPTION 'posting tiers must be tiers of this portal' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.channel_rule_sync() FROM public;
--> statement-breakpoint
CREATE TRIGGER channel_rule_sync BEFORE INSERT OR UPDATE ON public.community_channels
  FOR EACH ROW EXECUTE FUNCTION app.channel_rule_sync();
--> statement-breakpoint

-- ── Tier keys and same-portal checks ─────────────────────────────────────────────────────────────────────────────
-- Unique ranks per portal, checked at commit so a reorder can swap them.
ALTER TABLE public.community_tiers ADD CONSTRAINT community_tiers_rank_key UNIQUE (portal_id, rank) DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint

CREATE FUNCTION app.tier_link_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_portal uuid;
BEGIN
  SELECT portal_id INTO v_portal FROM public.community_tiers WHERE id = NEW.tier_id;
  IF TG_TABLE_NAME = 'community_tier_groups' THEN
    IF NOT EXISTS (SELECT 1 FROM public.communities cm WHERE cm.id = NEW.community_id AND cm.portal_id = v_portal AND cm.kind = 'group') THEN
      RAISE EXCEPTION 'a tier opens groups of its own portal' USING ERRCODE = '22023';
    END IF;
  ELSIF TG_TABLE_NAME = 'community_tier_courses' THEN
    IF NOT EXISTS (SELECT 1 FROM public.courses co WHERE co.id = NEW.course_id AND co.portal_id = v_portal) THEN
      RAISE EXCEPTION 'a tier opens courses of its own portal' USING ERRCODE = '22023';
    END IF;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.tier_link_check() FROM public;
--> statement-breakpoint
CREATE FUNCTION app.upgrade_page_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.community_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.communities cm WHERE cm.id = NEW.community_id AND cm.portal_id = NEW.portal_id AND cm.kind = 'group') THEN
    RAISE EXCEPTION 'an upgrade page is for a group of its portal' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.upgrade_page_check() FROM public;
--> statement-breakpoint
CREATE TRIGGER tier_link_check BEFORE INSERT OR UPDATE ON public.community_tier_groups FOR EACH ROW EXECUTE FUNCTION app.tier_link_check();
--> statement-breakpoint
CREATE TRIGGER tier_link_check BEFORE INSERT OR UPDATE ON public.community_tier_courses FOR EACH ROW EXECUTE FUNCTION app.tier_link_check();
--> statement-breakpoint
CREATE TRIGGER upgrade_page_check BEFORE INSERT OR UPDATE ON public.community_upgrade_pages FOR EACH ROW EXECUTE FUNCTION app.upgrade_page_check();
--> statement-breakpoint

-- ── Row-level security ───────────────────────────────────────────────────────────────────────────────────────────
-- The team's: read with Community or Courses; change with those and managing the account (as communities and
-- portal_settings). Members' tiers: also with "Edit courses and give access" (courses.edit), as course access.
ALTER TABLE public.community_tiers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_tiers_select ON public.community_tiers FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community') OR app.has_module(sub_account_id, 'courses'));
--> statement-breakpoint
CREATE POLICY community_tiers_write ON public.community_tiers FOR ALL TO authenticated
  USING ((app.has_module(sub_account_id, 'community') OR app.has_module(sub_account_id, 'courses')) AND app.can_manage_sub_account(sub_account_id))
  WITH CHECK ((app.has_module(sub_account_id, 'community') OR app.has_module(sub_account_id, 'courses')) AND app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
ALTER TABLE public.community_tier_groups ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_tier_groups_select ON public.community_tier_groups FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community') OR app.has_module(sub_account_id, 'courses'));
--> statement-breakpoint
CREATE POLICY community_tier_groups_write ON public.community_tier_groups FOR ALL TO authenticated
  USING ((app.has_module(sub_account_id, 'community') OR app.has_module(sub_account_id, 'courses')) AND app.can_manage_sub_account(sub_account_id))
  WITH CHECK ((app.has_module(sub_account_id, 'community') OR app.has_module(sub_account_id, 'courses')) AND app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
ALTER TABLE public.community_tier_courses ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_tier_courses_select ON public.community_tier_courses FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community') OR app.has_module(sub_account_id, 'courses'));
--> statement-breakpoint
CREATE POLICY community_tier_courses_write ON public.community_tier_courses FOR ALL TO authenticated
  USING ((app.has_module(sub_account_id, 'community') OR app.has_module(sub_account_id, 'courses')) AND app.can_manage_sub_account(sub_account_id))
  WITH CHECK ((app.has_module(sub_account_id, 'community') OR app.has_module(sub_account_id, 'courses')) AND app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
ALTER TABLE public.community_member_tiers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_member_tiers_select ON public.community_member_tiers FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community') OR app.has_module(sub_account_id, 'courses'));
--> statement-breakpoint
CREATE POLICY community_member_tiers_write ON public.community_member_tiers FOR ALL TO authenticated
  USING ((app.has_module(sub_account_id, 'community') OR app.has_module(sub_account_id, 'courses'))
    AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'courses.edit')))
  WITH CHECK ((app.has_module(sub_account_id, 'community') OR app.has_module(sub_account_id, 'courses'))
    AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'courses.edit')));
--> statement-breakpoint
ALTER TABLE public.product_tier_access ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY product_tier_access_select ON public.product_tier_access FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'payments') OR app.has_module(sub_account_id, 'community') OR app.has_module(sub_account_id, 'courses'));
--> statement-breakpoint
CREATE POLICY product_tier_access_write ON public.product_tier_access FOR ALL TO authenticated
  USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
ALTER TABLE public.community_upgrade_pages ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_upgrade_pages_select ON public.community_upgrade_pages FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community') OR app.has_module(sub_account_id, 'courses'));
--> statement-breakpoint
CREATE POLICY community_upgrade_pages_write ON public.community_upgrade_pages FOR ALL TO authenticated
  USING ((app.has_module(sub_account_id, 'community') OR app.has_module(sub_account_id, 'courses')) AND app.can_manage_sub_account(sub_account_id))
  WITH CHECK ((app.has_module(sub_account_id, 'community') OR app.has_module(sub_account_id, 'courses')) AND app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
ALTER TABLE public.portal_sidebar_links ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY portal_sidebar_links_select ON public.portal_sidebar_links FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community') OR app.has_module(sub_account_id, 'courses'));
--> statement-breakpoint
CREATE POLICY portal_sidebar_links_write ON public.portal_sidebar_links FOR ALL TO authenticated
  USING ((app.has_module(sub_account_id, 'community') OR app.has_module(sub_account_id, 'courses')) AND app.can_manage_sub_account(sub_account_id))
  WITH CHECK ((app.has_module(sub_account_id, 'community') OR app.has_module(sub_account_id, 'courses')) AND app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
ALTER TABLE public.portal_drafts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY portal_drafts_select ON public.portal_drafts FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community') OR app.has_module(sub_account_id, 'courses'));
--> statement-breakpoint
CREATE POLICY portal_drafts_write ON public.portal_drafts FOR ALL TO authenticated
  USING ((app.has_module(sub_account_id, 'community') OR app.has_module(sub_account_id, 'courses')) AND app.can_manage_sub_account(sub_account_id))
  WITH CHECK ((app.has_module(sub_account_id, 'community') OR app.has_module(sub_account_id, 'courses')) AND app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
-- Members' reads and mutes: written only by the portal's functions (app_service); the team can read them.
ALTER TABLE public.community_channel_reads ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_channel_reads_select ON public.community_channel_reads FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
ALTER TABLE public.community_channel_mutes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_channel_mutes_select ON public.community_channel_mutes FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
REVOKE ALL ON public.community_tiers, public.community_tier_groups, public.community_tier_courses, public.community_member_tiers,
  public.product_tier_access, public.community_upgrade_pages, public.portal_sidebar_links, public.portal_drafts,
  public.community_channel_reads, public.community_channel_mutes FROM anon;
--> statement-breakpoint
-- Audit (reads and mutes are members' own, like likes: not audited) and updated_at.
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_tiers FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_tier_groups FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_tier_courses FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_member_tiers FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.product_tier_access FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_upgrade_pages FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.portal_sidebar_links FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.portal_drafts FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_tiers FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_member_tiers FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_upgrade_pages FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.portal_sidebar_links FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.portal_drafts FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint

-- ── Tier access ──────────────────────────────────────────────────────────────────────────────────────────────────
-- The member's effective tier in a portal: the highest-ranked active one (a subscription's only while its access isn't
-- paused for a failed payment). Internal.
CREATE FUNCTION app.member_tier(p_portal uuid, p_contact uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT t.id FROM public.community_member_tiers m
  JOIN public.community_tiers t ON t.id = m.tier_id
  LEFT JOIN public.subscriptions s ON s.id = m.subscription_id
  WHERE m.portal_id = p_portal AND m.contact_id = p_contact AND m.status = 'active' AND s.access_paused_at IS NULL
  ORDER BY t.rank DESC LIMIT 1;
$$;
--> statement-breakpoint
-- What tiers open for the member in the portal: the groups and courses of their effective tier and every lower one.
-- The one place tier access is decided (sync, the portal and the team's reads all use it). Internal.
CREATE FUNCTION app.tier_access(p_portal uuid, p_contact uuid) RETURNS TABLE (kind text, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH eff AS (SELECT t.rank FROM public.community_tiers t WHERE t.id = app.member_tier(p_portal, p_contact)),
  tiers AS (SELECT t.id FROM eff JOIN public.community_tiers t ON t.portal_id = p_portal AND t.rank <= eff.rank)
  SELECT 'group'::text, g.community_id FROM tiers JOIN public.community_tier_groups g ON g.tier_id = tiers.id
  UNION
  SELECT 'course'::text, c.course_id FROM tiers JOIN public.community_tier_courses c ON c.tier_id = tiers.id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.member_tier(uuid, uuid), app.tier_access(uuid, uuid) FROM public;
--> statement-breakpoint

-- Writes tier access as real access: adds what tiers open (source 'tier'; never touching an active row from another
-- source) and takes away 'tier' rows tiers no longer open. Internal (triggers and app.resync_portal_tiers).
CREATE FUNCTION app.sync_member_tier(p_portal uuid, p_contact uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record;
BEGIN
  SELECT ct.id, ct.agency_id, ct.sub_account_id INTO c FROM public.contacts ct
  JOIN public.portals p ON p.id = p_portal AND p.sub_account_id = ct.sub_account_id
  WHERE ct.id = p_contact;
  IF NOT FOUND THEN RETURN; END IF;
  INSERT INTO public.course_enrollments (agency_id, sub_account_id, course_id, contact_id, source)
  SELECT c.agency_id, c.sub_account_id, a.id, p_contact, 'tier' FROM app.tier_access(p_portal, p_contact) a WHERE a.kind = 'course'
  ON CONFLICT (course_id, contact_id) DO UPDATE SET status = 'active', source = 'tier', paused_subscription_id = NULL
    WHERE public.course_enrollments.status <> 'active';
  UPDATE public.course_enrollments e SET status = 'revoked'
  WHERE e.contact_id = p_contact AND e.source = 'tier' AND e.status = 'active'
    AND e.course_id IN (SELECT co.id FROM public.courses co WHERE co.portal_id = p_portal)
    AND e.course_id NOT IN (SELECT a.id FROM app.tier_access(p_portal, p_contact) a WHERE a.kind = 'course');

  INSERT INTO public.community_members (agency_id, sub_account_id, community_id, contact_id, source)
  SELECT c.agency_id, c.sub_account_id, a.id, p_contact, 'tier' FROM app.tier_access(p_portal, p_contact) a WHERE a.kind = 'group'
  ON CONFLICT (community_id, contact_id) DO UPDATE SET status = 'active', source = 'tier', paused_subscription_id = NULL
    WHERE public.community_members.status <> 'active';
  UPDATE public.community_members m SET status = 'removed'
  WHERE m.contact_id = p_contact AND m.source = 'tier' AND m.status = 'active'
    AND m.community_id IN (SELECT cm.id FROM public.communities cm WHERE cm.portal_id = p_portal)
    AND m.community_id NOT IN (SELECT a.id FROM app.tier_access(p_portal, p_contact) a WHERE a.kind = 'group');
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.sync_member_tier(uuid, uuid) FROM public;
--> statement-breakpoint

-- A member's tier rows changed: their access follows.
CREATE FUNCTION app.on_member_tier() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM app.sync_member_tier(OLD.portal_id, OLD.contact_id);
    RETURN OLD;
  END IF;
  PERFORM app.sync_member_tier(NEW.portal_id, NEW.contact_id);
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_member_tier() FROM public;
--> statement-breakpoint
-- revoked_at follows status.
CREATE FUNCTION app.member_tier_stamp() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.status = 'revoked' AND OLD.status = 'active' THEN NEW.revoked_at := coalesce(NEW.revoked_at, now());
  ELSIF NEW.status = 'active' THEN NEW.revoked_at := NULL; END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.member_tier_stamp() FROM public;
--> statement-breakpoint
CREATE TRIGGER member_tier_stamp BEFORE UPDATE OF status ON public.community_member_tiers
  FOR EACH ROW EXECUTE FUNCTION app.member_tier_stamp();
--> statement-breakpoint
CREATE TRIGGER member_tier_sync AFTER INSERT OR UPDATE OF status, tier_id OR DELETE ON public.community_member_tiers
  FOR EACH ROW EXECUTE FUNCTION app.on_member_tier();
--> statement-breakpoint

-- Other access ended (a refund, the team, a subscription): a tier that still covers it gives it back.
CREATE FUNCTION app.on_access_ended() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_portal uuid;
BEGIN
  IF TG_TABLE_NAME = 'course_enrollments' THEN
    SELECT portal_id INTO v_portal FROM public.courses WHERE id = NEW.course_id;
  ELSE
    SELECT portal_id INTO v_portal FROM public.communities WHERE id = NEW.community_id;
  END IF;
  IF v_portal IS NOT NULL AND EXISTS (SELECT 1 FROM public.community_member_tiers m
      WHERE m.portal_id = v_portal AND m.contact_id = NEW.contact_id AND m.status = 'active') THEN
    PERFORM app.sync_member_tier(v_portal, NEW.contact_id);
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_access_ended() FROM public;
--> statement-breakpoint
CREATE TRIGGER tier_access_ended AFTER UPDATE OF status ON public.course_enrollments
  FOR EACH ROW WHEN (OLD.status = 'active' AND NEW.status <> 'active' AND NEW.source <> 'tier') EXECUTE FUNCTION app.on_access_ended();
--> statement-breakpoint
CREATE TRIGGER tier_access_ended AFTER UPDATE OF status ON public.community_members
  FOR EACH ROW WHEN (OLD.status = 'active' AND NEW.status <> 'active' AND NEW.source <> 'tier') EXECUTE FUNCTION app.on_access_ended();
--> statement-breakpoint

-- After the team publishes tier changes: everyone in the portal with a tier (or tier access) gets what tiers open now.
CREATE FUNCTION app.resync_portal_tiers(p_portal uuid) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_sub uuid; r record; v_n int := 0;
BEGIN
  SELECT sub_account_id INTO v_sub FROM public.portals WHERE id = p_portal;
  IF v_sub IS NULL OR NOT ((app.has_module(v_sub, 'community') OR app.has_module(v_sub, 'courses'))
      AND (app.can_manage_sub_account(v_sub) OR app.can(v_sub, 'courses.edit'))) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  FOR r IN
    SELECT m.contact_id FROM public.community_member_tiers m WHERE m.portal_id = p_portal
    UNION SELECT e.contact_id FROM public.course_enrollments e JOIN public.courses co ON co.id = e.course_id
      WHERE co.portal_id = p_portal AND e.source = 'tier' AND e.status = 'active'
    UNION SELECT cmm.contact_id FROM public.community_members cmm JOIN public.communities cm ON cm.id = cmm.community_id
      WHERE cm.portal_id = p_portal AND cmm.source = 'tier' AND cmm.status = 'active'
  LOOP
    PERFORM app.sync_member_tier(p_portal, r.contact_id);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.resync_portal_tiers(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.resync_portal_tiers(uuid) TO authenticated;
--> statement-breakpoint

-- The team's read of one member's tier (MCP get_member_tier, the Members page): their effective tier, every tier row
-- and what tiers open for them. Null without Community or Courses.
CREATE FUNCTION app.member_tier_info(p_portal uuid, p_contact uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'tier', (SELECT jsonb_build_object('id', t.id, 'name', t.name, 'rank', t.rank) FROM public.community_tiers t WHERE t.id = app.member_tier(p_portal, p_contact)),
    'grants', coalesce((SELECT jsonb_agg(jsonb_build_object('id', m.id, 'tier_id', m.tier_id, 'tier', t.name, 'rank', t.rank, 'source', m.source,
        'status', m.status, 'order_id', m.order_id, 'subscription_id', m.subscription_id, 'granted_at', m.granted_at, 'revoked_at', m.revoked_at)
        ORDER BY m.granted_at DESC)
      FROM public.community_member_tiers m JOIN public.community_tiers t ON t.id = m.tier_id
      WHERE m.portal_id = p_portal AND m.contact_id = p_contact), '[]'::jsonb),
    'groups', coalesce((SELECT jsonb_agg(a.id) FROM app.tier_access(p_portal, p_contact) a WHERE a.kind = 'group'), '[]'::jsonb),
    'courses', coalesce((SELECT jsonb_agg(a.id) FROM app.tier_access(p_portal, p_contact) a WHERE a.kind = 'course'), '[]'::jsonb))
  FROM public.portals p
  WHERE p.id = p_portal AND (app.has_module(p.sub_account_id, 'community') OR app.has_module(p.sub_account_id, 'courses'));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.member_tier_info(uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.member_tier_info(uuid, uuid) TO authenticated, app_service;
--> statement-breakpoint

-- A later grant from a payment, the team, an automation, a group or a bundle takes over a 'tier' row, so it stays when
-- the tier goes (same signatures and behaviour otherwise; latest: 0933 and 0038).
CREATE OR REPLACE FUNCTION app.grant_course(p_course_id uuid, p_contact_id uuid, p_source text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record; v_id uuid;
BEGIN
  SELECT co.id, co.agency_id, co.sub_account_id INTO c FROM public.courses co
  JOIN public.contacts ct ON ct.id = p_contact_id AND ct.sub_account_id = co.sub_account_id
  WHERE co.id = p_course_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO public.course_enrollments (agency_id, sub_account_id, course_id, contact_id, source)
  VALUES (c.agency_id, c.sub_account_id, c.id, p_contact_id, p_source)
  ON CONFLICT (course_id, contact_id) DO UPDATE SET status = 'active',
    source = CASE WHEN public.course_enrollments.source IN ('bundle', 'team', 'group', 'tier') THEN EXCLUDED.source ELSE public.course_enrollments.source END
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.grant_community(p_community_id uuid, p_contact_id uuid, p_source text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record; v_id uuid;
BEGIN
  SELECT co.id, co.agency_id, co.sub_account_id INTO c FROM public.communities co
  JOIN public.contacts ct ON ct.id = p_contact_id AND ct.sub_account_id = co.sub_account_id
  WHERE co.id = p_community_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO public.community_members (agency_id, sub_account_id, community_id, contact_id, source)
  VALUES (c.agency_id, c.sub_account_id, c.id, p_contact_id, p_source)
  ON CONFLICT (community_id, contact_id) DO UPDATE SET status = 'active',
    source = CASE WHEN public.community_members.source = 'tier' THEN EXCLUDED.source ELSE public.community_members.source END
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint

-- ── Payments, refunds and subscriptions ──────────────────────────────────────────────────────────────────────────
CREATE FUNCTION app.tier_on_order() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; v_products uuid[];
BEGIN
  IF NEW.contact_id IS NULL THEN RETURN NULL; END IF;
  v_products := array_remove(ARRAY[NEW.product_id, NEW.bump_product_id], NULL);
  -- Paid: the tier of the product (and of the order bump).
  IF NEW.status = 'paid' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'paid') THEN
    FOR r IN SELECT pta.tier_id, t.portal_id FROM public.product_tier_access pta JOIN public.community_tiers t ON t.id = pta.tier_id
             WHERE pta.product_id = ANY (v_products) AND pta.sub_account_id = NEW.sub_account_id LOOP
      IF NOT EXISTS (SELECT 1 FROM public.community_member_tiers m WHERE m.contact_id = NEW.contact_id AND m.tier_id = r.tier_id AND m.status = 'active'
          AND (m.order_id = NEW.id OR (NEW.subscription_id IS NOT NULL AND m.subscription_id = NEW.subscription_id))) THEN
        INSERT INTO public.community_member_tiers (agency_id, sub_account_id, portal_id, contact_id, tier_id, source, order_id, subscription_id)
        VALUES (NEW.agency_id, NEW.sub_account_id, r.portal_id, NEW.contact_id, r.tier_id,
          CASE WHEN NEW.subscription_id IS NULL THEN 'payment' ELSE 'subscription' END, NEW.id, NEW.subscription_id);
      END IF;
    END LOOP;
  END IF;
  -- Refunded, in part or in full: the tier this order (or its subscription) gave goes.
  IF TG_OP = 'UPDATE' AND NEW.refunded_amount > OLD.refunded_amount THEN
    UPDATE public.community_member_tiers m SET status = 'revoked', revoked_at = now()
    WHERE m.contact_id = NEW.contact_id AND m.status = 'active'
      AND (m.order_id = NEW.id OR (NEW.subscription_id IS NOT NULL AND m.subscription_id = NEW.subscription_id));
    -- In full, for a tier product: what its payment gave goes too, so the portal stays only through another grant.
    IF NEW.status = 'refunded' AND OLD.status <> 'refunded'
      AND EXISTS (SELECT 1 FROM public.product_tier_access pta WHERE pta.product_id = ANY (v_products)) THEN
      UPDATE public.course_enrollments e SET status = 'revoked'
      WHERE e.contact_id = NEW.contact_id AND e.source = 'payment' AND e.status = 'active'
        AND e.course_id IN (SELECT p.course_id FROM public.products p JOIN public.product_tier_access pta ON pta.product_id = p.id
                            WHERE p.id = ANY (v_products) AND p.course_id IS NOT NULL);
      UPDATE public.community_members m SET status = 'removed'
      WHERE m.contact_id = NEW.contact_id AND m.source = 'payment' AND m.status = 'active'
        AND m.community_id IN (SELECT p.community_id FROM public.products p JOIN public.product_tier_access pta ON pta.product_id = p.id
                               WHERE p.id = ANY (v_products) AND p.community_id IS NOT NULL);
    END IF;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.tier_on_order() FROM public;
--> statement-breakpoint
CREATE TRIGGER tier_on_order AFTER INSERT OR UPDATE OF status, refunded_amount ON public.orders
  FOR EACH ROW EXECUTE FUNCTION app.tier_on_order();
--> statement-breakpoint

CREATE FUNCTION app.tier_on_subscription() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_tier uuid; v_portal uuid; r record;
BEGIN
  IF NEW.contact_id IS NULL THEN RETURN NULL; END IF;
  IF NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM 'cancelled' AND (NEW.end_revokes_access OR NEW.paid_count = 0) THEN
    -- Ended the way that removes its access (app.set_subscription_state): its tier goes too.
    UPDATE public.community_member_tiers SET status = 'revoked', revoked_at = now() WHERE subscription_id = NEW.id AND status = 'active';
  ELSIF NEW.product_id IS DISTINCT FROM OLD.product_id AND NEW.status IN ('active', 'past_due') THEN
    -- A plan change: the new plan's tier (if any) replaces the old one's.
    SELECT pta.tier_id, t.portal_id INTO v_tier, v_portal FROM public.product_tier_access pta JOIN public.community_tiers t ON t.id = pta.tier_id
    WHERE pta.product_id = NEW.product_id;
    UPDATE public.community_member_tiers SET status = 'revoked', revoked_at = now()
    WHERE subscription_id = NEW.id AND status = 'active' AND tier_id IS DISTINCT FROM v_tier;
    IF v_tier IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.community_member_tiers
        WHERE subscription_id = NEW.id AND tier_id = v_tier AND status = 'active') THEN
      INSERT INTO public.community_member_tiers (agency_id, sub_account_id, portal_id, contact_id, tier_id, source, subscription_id)
      VALUES (NEW.agency_id, NEW.sub_account_id, v_portal, NEW.contact_id, v_tier, 'subscription', NEW.id);
    END IF;
  ELSIF NEW.access_paused_at IS DISTINCT FROM OLD.access_paused_at THEN
    -- A failed payment paused (or a payment restored) access: the tier counts again only once it's paid.
    FOR r IN SELECT DISTINCT m.portal_id FROM public.community_member_tiers m WHERE m.subscription_id = NEW.id AND m.status = 'active' LOOP
      PERFORM app.sync_member_tier(r.portal_id, NEW.contact_id);
    END LOOP;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.tier_on_subscription() FROM public;
--> statement-breakpoint
CREATE TRIGGER tier_on_subscription AFTER UPDATE OF status, product_id, access_paused_at ON public.subscriptions
  FOR EACH ROW EXECUTE FUNCTION app.tier_on_subscription();
--> statement-breakpoint

-- ── Posting rules, read-only channels ────────────────────────────────────────────────────────────────────────────
-- Whether a member may start a post in a channel: owners, admins, moderators and the team's own contacts always (except
-- where team_only already turns members' posting off in the posting functions); otherwise not in a read-only channel
-- or a team channel, and in a tier channel only from the lowest listed tier up.
CREATE FUNCTION app.channel_can_post(p_sub_account_id uuid, p_contact_id uuid, p_channel_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN app.community_moderator_role(p_sub_account_id, p_contact_id, ch.community_id) IS NOT NULL THEN true
    WHEN EXISTS (SELECT 1 FROM public.contacts ct WHERE ct.id = p_contact_id AND ct.team_user_id IS NOT NULL) THEN true
    WHEN ch.read_only OR ch.posting_rule = 'team' THEN false
    WHEN ch.posting_rule = 'tier' THEN coalesce((
      SELECT mine.rank >= min(t.rank) FROM public.community_tiers t
      CROSS JOIN (SELECT t2.rank FROM public.community_tiers t2 WHERE t2.id = app.member_tier(cm.portal_id, p_contact_id)) mine
      WHERE t.id = ANY (ch.post_tier_ids) GROUP BY mine.rank), false)
    ELSE true END
  FROM public.community_channels ch JOIN public.communities cm ON cm.id = ch.community_id
  WHERE ch.id = p_channel_id AND ch.sub_account_id = p_sub_account_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.channel_can_post(uuid, uuid, uuid) FROM public;
--> statement-breakpoint
-- Enforced on every way a member's post or comment is written (posting, posts waiting for approval, approving them).
CREATE FUNCTION app.check_channel_post() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_channel uuid; v_read_only boolean;
BEGIN
  IF NEW.author_contact_id IS NULL THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'community_comments' THEN
    SELECT ch.id, ch.read_only INTO v_channel, v_read_only FROM public.community_posts p JOIN public.community_channels ch ON ch.id = p.channel_id
    WHERE p.id = NEW.post_id;
    IF v_read_only AND app.community_moderator_role(NEW.sub_account_id, NEW.author_contact_id,
        (SELECT community_id FROM public.community_channels WHERE id = v_channel)) IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.contacts ct WHERE ct.id = NEW.author_contact_id AND ct.team_user_id IS NOT NULL) THEN
      RAISE EXCEPTION 'this channel is read-only' USING ERRCODE = '22023';
    END IF;
  -- No channel, or one outside the account (NULL): the foreign keys and policies decide.
  ELSIF app.channel_can_post(NEW.sub_account_id, NEW.author_contact_id, NEW.channel_id) IS FALSE THEN
    RAISE EXCEPTION 'you can''t post in this channel' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.check_channel_post() FROM public;
--> statement-breakpoint
CREATE TRIGGER check_channel_post BEFORE INSERT ON public.community_posts FOR EACH ROW EXECUTE FUNCTION app.check_channel_post();
--> statement-breakpoint
CREATE TRIGGER check_channel_post BEFORE INSERT ON public.community_pending_posts FOR EACH ROW EXECUTE FUNCTION app.check_channel_post();
--> statement-breakpoint
CREATE TRIGGER check_channel_post BEFORE INSERT ON public.community_comments FOR EACH ROW EXECUTE FUNCTION app.check_channel_post();
--> statement-breakpoint

-- ── Channel reads, unread counts and mutes (the portal, app_service after the signed student session) ────────────
CREATE FUNCTION app.student_channel_read(p_sub_account_id uuid, p_contact_id uuid, p_channel_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE ch record;
BEGIN
  SELECT * INTO ch FROM public.community_channels WHERE id = p_channel_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND OR NOT app.community_is_member(p_sub_account_id, p_contact_id, ch.community_id) THEN RETURN false; END IF;
  INSERT INTO public.community_channel_reads (agency_id, sub_account_id, contact_id, channel_id)
  VALUES (ch.agency_id, ch.sub_account_id, p_contact_id, ch.id)
  ON CONFLICT (contact_id, channel_id) DO UPDATE SET last_read_at = now();
  RETURN true;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.student_channel_mute(p_sub_account_id uuid, p_contact_id uuid, p_channel_id uuid, p_muted boolean) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE ch record;
BEGIN
  SELECT * INTO ch FROM public.community_channels WHERE id = p_channel_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND OR NOT app.community_is_member(p_sub_account_id, p_contact_id, ch.community_id) THEN RETURN NULL; END IF;
  IF p_muted THEN
    INSERT INTO public.community_channel_mutes (agency_id, sub_account_id, contact_id, channel_id)
    VALUES (ch.agency_id, ch.sub_account_id, p_contact_id, ch.id) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.community_channel_mutes WHERE contact_id = p_contact_id AND channel_id = ch.id;
  END IF;
  RETURN p_muted;
END; $$;
--> statement-breakpoint
-- Unread posts by others, per channel, in the main community and every group of the portal the member can open
-- ({ community: { channel: n } }, n at most 99; muted channels left out). Before a member first opens a channel, the
-- last 7 days count.
CREATE FUNCTION app.student_channel_unread(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_object_agg(x.community_id, x.channels), '{}'::jsonb) FROM (
    SELECT ch.community_id, jsonb_object_agg(ch.id, n.unread) AS channels
    FROM public.communities cm
    JOIN public.community_channels ch ON ch.community_id = cm.id
    LEFT JOIN public.community_channel_reads r ON r.channel_id = ch.id AND r.contact_id = p_contact_id
    CROSS JOIN LATERAL (SELECT count(*)::int AS unread FROM (
      SELECT 1 FROM public.community_posts p
      WHERE p.channel_id = ch.id AND p.created_at > coalesce(r.last_read_at, now() - interval '7 days')
        AND p.author_contact_id IS DISTINCT FROM p_contact_id LIMIT 99) q) n
    WHERE cm.sub_account_id = p_sub_account_id AND cm.status = 'published' AND app.in_portal(cm.portal_id)
      AND NOT EXISTS (SELECT 1 FROM public.community_channel_mutes mu WHERE mu.channel_id = ch.id AND mu.contact_id = p_contact_id)
      AND n.unread > 0
      AND app.community_is_member(p_sub_account_id, p_contact_id, cm.id)
    GROUP BY ch.community_id) x;
$$;
--> statement-breakpoint
-- A channel's Info panel: its description, who can see it (the community's members) and whether the member muted it.
CREATE FUNCTION app.student_channel_info(p_sub_account_id uuid, p_contact_id uuid, p_channel_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', ch.id, 'name', ch.name, 'emoji', ch.emoji, 'icon', ch.icon, 'description', ch.description,
    'posting_rule', ch.posting_rule, 'read_only', ch.read_only, 'read_only_note', ch.read_only_note,
    'members', app.community_member_count(cm.id),
    'muted', EXISTS (SELECT 1 FROM public.community_channel_mutes mu WHERE mu.channel_id = ch.id AND mu.contact_id = p_contact_id),
    'people', coalesce((SELECT jsonb_agg(jsonb_build_object('contact_id', c.id,
        'name', coalesce(nullif(trim(concat_ws(' ', c.first_name, left(c.last_name, 1))), ''), 'Member'), 'team', x.team) ORDER BY x.team DESC, c.first_name)
      FROM (SELECT pp.contact_id, pp.team FROM app.portal_people_of(cm.sub_account_id, cm.portal_id) pp
            WHERE cm.kind = 'general' OR app.community_is_member(cm.sub_account_id, pp.contact_id, cm.id) LIMIT 60) x
      JOIN public.contacts c ON c.id = x.contact_id), '[]'::jsonb))
  FROM public.community_channels ch JOIN public.communities cm ON cm.id = ch.community_id
  WHERE ch.id = p_channel_id AND ch.sub_account_id = p_sub_account_id AND app.community_is_member(p_sub_account_id, p_contact_id, cm.id);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_channel_read(uuid, uuid, uuid), app.student_channel_mute(uuid, uuid, uuid, boolean),
  app.student_channel_unread(uuid, uuid), app.student_channel_info(uuid, uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_channel_read(uuid, uuid, uuid), app.student_channel_mute(uuid, uuid, uuid, boolean),
  app.student_channel_unread(uuid, uuid), app.student_channel_info(uuid, uuid, uuid) TO app_service;
--> statement-breakpoint

-- ── Tier badges and upgrade pages in the portal ──────────────────────────────────────────────────────────────────
-- The tier badge of each of these people in the portal ({ contact: { name, label, color, icon, image_url, rank } });
-- people without a tier are left out.
CREATE FUNCTION app.student_tier_badges(p_sub_account_id uuid, p_contact_ids uuid[]) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_object_agg(x.contact_id, jsonb_build_object('tier_id', t.id, 'name', t.name, 'label', coalesce(nullif(btrim(t.badge_label), ''), t.name),
      'color', t.badge_color, 'icon', t.badge_icon, 'image_url', t.badge_image_url, 'rank', t.rank)), '{}'::jsonb)
  FROM (SELECT DISTINCT u.id AS contact_id, app.member_tier(app.portal_or_first(p_sub_account_id), u.id) AS tier_id
        FROM unnest(p_contact_ids[1:500]) u(id)) x
  JOIN public.community_tiers t ON t.id = x.tier_id AND t.sub_account_id = p_sub_account_id;
$$;
--> statement-breakpoint
-- Products whose tier (or a higher one) opens this group, as access offers, cheapest first.
CREATE FUNCTION app.tier_offers(p_community_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(x.j ORDER BY x.amount, x.name), '[]'::jsonb) FROM (
    SELECT p.amount, p.name, jsonb_build_object('product_id', p.id, 'name', p.name, 'amount', p.amount, 'currency', p.currency,
      'billing', p.billing, 'interval', p.billing_interval, 'interval_count', p.billing_interval_count,
      'instalment_count', p.instalment_count, 'trial_days', p.trial_days, 'tier', t.name) AS j
    FROM public.communities cm
    JOIN public.community_tiers t ON t.portal_id = cm.portal_id
    JOIN public.product_tier_access pta ON pta.tier_id = t.id
    JOIN public.products p ON p.id = pta.product_id AND p.status = 'active'
    WHERE cm.id = p_community_id
      AND t.rank >= (SELECT min(t2.rank) FROM public.community_tier_groups g JOIN public.community_tiers t2 ON t2.id = g.tier_id WHERE g.community_id = cm.id)
      AND EXISTS (SELECT 1 FROM public.payment_accounts pa WHERE pa.sub_account_id = p.sub_account_id AND pa.provider = p.provider)
    ORDER BY p.amount, p.name LIMIT 6) x;
$$;
--> statement-breakpoint
-- A group's Upgrade page for a member (docs/COMMUNITY.md "Upgrade pages"): the group's own page, else the portal's
-- default (null: none yet, the portal makes one from the group), what's on sale for it and whether they already have
-- it. Never any of the group's posts, channels or members. Null for a group they can't see (a hidden locked group).
CREATE FUNCTION app.student_upgrade_page(p_sub_account_id uuid, p_contact_id uuid, p_community_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'community', jsonb_build_object('id', cm.id, 'name', cm.name, 'description', cm.description, 'cover_image_url', cm.cover_image_url,
      'icon_url', cm.icon_url, 'members', app.community_member_count(cm.id)),
    'access', a.access,
    'page', (SELECT jsonb_build_object('content', u.content, 'html', u.html, 'css', u.css, 'default', u.community_id IS NULL)
      FROM public.community_upgrade_pages u WHERE u.portal_id = cm.portal_id AND (u.community_id = cm.id OR u.community_id IS NULL)
      ORDER BY u.community_id NULLS LAST LIMIT 1),
    'offers', CASE WHEN a.access THEN '[]'::jsonb ELSE app.access_offers(p_sub_account_id, cm.course_id, cm.id) || app.tier_offers(cm.id) END)
  FROM public.communities cm
  CROSS JOIN LATERAL (SELECT app.community_is_member(p_sub_account_id, p_contact_id, cm.id) AS access) a
  WHERE cm.id = p_community_id AND cm.sub_account_id = p_sub_account_id AND cm.kind = 'group' AND cm.status = 'published'
    AND app.in_portal(cm.portal_id)
    AND (cm.course_id IS NULL OR EXISTS (SELECT 1 FROM public.courses gc WHERE gc.id = cm.course_id AND gc.status = 'published'))
    AND (a.access OR cm.locked_visibility = 'show');
$$;
--> statement-breakpoint
-- The portal's top-bar tabs, sidebar links and promo card (published only), signed in.
CREATE FUNCTION app.portal_shell(p_sub_account_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'menu_tabs', coalesce((SELECT ps.menu_tabs FROM public.portal_settings ps WHERE ps.portal_id = app.portal_or_first(p_sub_account_id) AND ps.sub_account_id = p_sub_account_id), '[]'::jsonb),
    'promo', (SELECT ps.sidebar_promo FROM public.portal_settings ps WHERE ps.portal_id = app.portal_or_first(p_sub_account_id) AND ps.sub_account_id = p_sub_account_id),
    'links', coalesce((SELECT jsonb_agg(jsonb_build_object('id', l.id, 'label', l.label, 'url', l.url, 'icon', l.icon, 'open_in_new_tab', l.open_in_new_tab)
        ORDER BY l.position, l.created_at)
      FROM public.portal_sidebar_links l WHERE l.portal_id = app.portal_or_first(p_sub_account_id) AND l.sub_account_id = p_sub_account_id), '[]'::jsonb));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_tier_badges(uuid, uuid[]), app.tier_offers(uuid), app.student_upgrade_page(uuid, uuid, uuid),
  app.portal_shell(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_tier_badges(uuid, uuid[]), app.student_upgrade_page(uuid, uuid, uuid), app.portal_shell(uuid) TO app_service;
--> statement-breakpoint

-- ── The portal's feed and space, with the new fields (same signatures and grants; latest 1156 and 1418) ─────────
CREATE OR REPLACE FUNCTION app.community_feed_page(p_sub_account_id uuid, p_contact_id uuid, p_community_id uuid, p_channel_id uuid, p_sort text, p_offset int, p_limit int) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH o AS (
    SELECT CASE WHEN p_sort IN ('top', 'active') THEN p_sort ELSE 'new' END AS sort,
      least(greatest(coalesce(p_offset, 0), 0), 10000) AS off,
      least(greatest(coalesce(p_limit, 1), 1), 100) AS lim
  ), ranked AS (
    SELECT p.*, k.active_at, row_number() OVER (ORDER BY k.pin DESC NULLS LAST, k.likes DESC NULLS LAST, k.comments DESC NULLS LAST,
      k.active_at DESC NULLS LAST, p.created_at DESC, p.id DESC) AS n
    FROM o, public.community_posts p
    CROSS JOIN LATERAL (SELECT CASE WHEN o.sort <> 'top' THEN p.pinned END AS pin,
      CASE WHEN o.sort = 'top' THEN p.like_count END AS likes,
      CASE WHEN o.sort = 'top' THEN p.comment_count END AS comments,
      CASE WHEN o.sort = 'active' THEN greatest(p.created_at, (SELECT max(c.created_at) FROM public.community_comments c WHERE c.post_id = p.id)) END AS active_at) k
    WHERE p.community_id = p_community_id AND (p_channel_id IS NULL OR p.channel_id = p_channel_id)
  ), page AS (
    SELECT r.*, r.n - o.off AS rn FROM ranked r, o WHERE r.n > o.off AND r.n <= o.off + o.lim + 1
  )
  SELECT CASE WHEN NOT app.community_is_member(p_sub_account_id, p_contact_id, p_community_id) THEN NULL ELSE jsonb_build_object(
    'community', (SELECT jsonb_build_object('id', id, 'name', name, 'description', description, 'cover_image_url', cover_image_url, 'icon_url', icon_url) FROM public.communities WHERE id = p_community_id),
    'channels', coalesce((SELECT jsonb_agg(jsonb_build_object('id', id, 'name', name, 'team_only', team_only, 'emoji', emoji,
        'icon', icon, 'description', description, 'posting_rule', posting_rule, 'read_only', read_only, 'read_only_note', read_only_note,
        'can_post', NOT team_only AND coalesce(app.channel_can_post(p_sub_account_id, p_contact_id, id), false)) ORDER BY position, created_at)
      FROM public.community_channels WHERE community_id = p_community_id), '[]'::jsonb),
    'pinned_post', (SELECT jsonb_build_object('id', p.id, 'channel_id', p.channel_id, 'title', p.title, 'body', left(p.body, 600), 'image_url', p.image_url,
        'created_at', p.created_at, 'author', app.community_author(p.author_contact_id, p.author_user_id))
      FROM public.community_channels ch JOIN public.community_posts p ON p.id = ch.pinned_post_id
      WHERE ch.id = p_channel_id AND ch.community_id = p_community_id),
    'sort', o.sort,
    'offset', o.off,
    'has_more', EXISTS (SELECT 1 FROM page WHERE page.rn > o.lim),
    'posts', coalesce((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'channel_id', p.channel_id, 'title', p.title, 'body', p.body, 'image_url', p.image_url, 'pinned', p.pinned,
        'comment_count', p.comment_count, 'like_count', p.like_count, 'created_at', p.created_at, 'edited_at', p.edited_at, 'active_at', p.active_at,
        'liked', EXISTS (SELECT 1 FROM public.community_likes l WHERE l.post_id = p.id AND l.contact_id = p_contact_id),
        'mine', coalesce(p.author_contact_id = p_contact_id, false),
        'author', app.community_author(p.author_contact_id, p.author_user_id)) ORDER BY p.rn) FROM page p WHERE p.rn <= o.lim), '[]'::jsonb)) END
  FROM o;
$$;
--> statement-breakpoint
-- A community's channels for the portal's sidebar (id, name, emoji, icon), in order. Internal: student_space only
-- calls it for communities the member can open.
CREATE FUNCTION app.space_channels(p_community_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', ch.id, 'name', ch.name, 'emoji', ch.emoji, 'icon', ch.icon) ORDER BY ch.position, ch.created_at), '[]'::jsonb)
  FROM public.community_channels ch WHERE ch.community_id = p_community_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.space_channels(uuid) FROM public;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.student_space(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'general', (SELECT jsonb_build_object('id', cm.id, 'name', cm.name, 'description', cm.description, 'icon_url', cm.icon_url,
        'access', app.community_is_member(p_sub_account_id, p_contact_id, cm.id), 'members', app.community_member_count(cm.id),
        'channels', CASE WHEN app.community_is_member(p_sub_account_id, p_contact_id, cm.id) THEN app.space_channels(cm.id) ELSE '[]'::jsonb END)
      FROM public.communities cm WHERE cm.sub_account_id = p_sub_account_id AND cm.portal_id = app.portal_or_first(p_sub_account_id)
        AND cm.kind = 'general' AND cm.status = 'published'),
    'groups', coalesce((SELECT jsonb_agg(g.j ORDER BY g.position, g.created_at) FROM (
      SELECT cm.position, cm.created_at, jsonb_build_object('id', cm.id, 'name', cm.name, 'description', cm.description,
        'cover_image_url', cm.cover_image_url, 'icon_url', cm.icon_url, 'course_id', cm.course_id, 'members', app.community_member_count(cm.id),
        'access', a.access, 'locked_visibility', cm.locked_visibility,
        -- A locked group's channels are never listed.
        'channels', CASE WHEN a.access THEN app.space_channels(cm.id) ELSE '[]'::jsonb END,
        'offers', CASE WHEN a.access THEN '[]'::jsonb
                       ELSE app.access_offers(p_sub_account_id, cm.course_id, cm.id) || app.tier_offers(cm.id) END) AS j
      FROM public.communities cm
      CROSS JOIN LATERAL (SELECT app.community_is_member(p_sub_account_id, p_contact_id, cm.id) AS access) a
      WHERE cm.sub_account_id = p_sub_account_id AND cm.kind = 'group' AND cm.status = 'published' AND app.in_portal(cm.portal_id)
        -- A course's group shows once the course is published.
        AND (cm.course_id IS NULL OR EXISTS (SELECT 1 FROM public.courses gc WHERE gc.id = cm.course_id AND gc.status = 'published'))
        -- A hidden locked group isn't there at all for members who can't open it.
        AND (a.access OR cm.locked_visibility = 'show')) g), '[]'::jsonb),
    'courses', coalesce((SELECT jsonb_agg(c.j ORDER BY c.has DESC, c.created_at) FROM (
      SELECT (e.id IS NOT NULL) AS has, co.created_at, jsonb_build_object('id', co.id, 'status', co.status, 'title', co.title, 'description', co.description,
        'cover_image_url', co.cover_image_url, 'access', e.id IS NOT NULL,
        'group_id', (SELECT id FROM public.communities g WHERE g.course_id = co.id AND g.status = 'published'),
        'lessons', (SELECT count(*) FROM public.course_lessons l WHERE l.course_id = co.id),
        'completed', CASE WHEN e.id IS NULL THEN 0 ELSE (SELECT count(*) FROM public.lesson_progress p WHERE p.enrollment_id = e.id) END,
        'offers', CASE WHEN e.id IS NULL THEN app.access_offers(p_sub_account_id, co.id, NULL) ELSE '[]'::jsonb END) AS j
      FROM public.courses co
      LEFT JOIN public.course_enrollments e ON e.course_id = co.id AND e.contact_id = p_contact_id AND e.status = 'active'
      WHERE co.sub_account_id = p_sub_account_id AND app.in_portal(co.portal_id) AND app.course_visible(co.status, e.source)) c), '[]'::jsonb),
    'tier', (SELECT jsonb_build_object('id', t.id, 'name', t.name, 'label', coalesce(nullif(btrim(t.badge_label), ''), t.name), 'color', t.badge_color,
        'icon', t.badge_icon, 'image_url', t.badge_image_url, 'rank', t.rank)
      FROM public.community_tiers t WHERE t.id = app.member_tier(app.portal_or_first(p_sub_account_id), p_contact_id)));
$$;
--> statement-breakpoint

-- The portal's look, now with its theme (latest 1418; same signature and grants).
CREATE OR REPLACE FUNCTION app.portal_look(p_sub_account_id uuid, p_fallback_only boolean DEFAULT false) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'name', coalesce(nullif(btrim(p.portal_name), ''), nullif(btrim(k.business_name), ''), s.name),
    'tagline', coalesce(nullif(btrim(p.tagline), ''), nullif(btrim(k.tagline), '')),
    'logo_url', coalesce(p.logo_url,
      CASE WHEN btrim(t.logo_url) ~* '^https?://' THEN btrim(t.logo_url) END,
      CASE WHEN btrim(a.branding ->> 'logoUrl') ~* '^https?://' THEN btrim(a.branding ->> 'logoUrl') END),
    'logo_dark_url', coalesce(p.logo_dark_url, CASE WHEN btrim(t.logo_url_dark) ~* '^https://' THEN btrim(t.logo_url_dark) END),
    'icon_url', p.icon_url,
    'cover_url', p.cover_url,
    'welcome_banner_url', p.welcome_banner_url,
    'login_background_url', p.login_background_url,
    'og_image_url', p.og_image_url,
    'brand_color', coalesce(p.brand_color,
      CASE WHEN k.colors[1] ~ '^#[0-9a-f]{6}$' THEN k.colors[1] END,
      CASE WHEN lower(a.branding ->> 'primaryColor') ~ '^#[0-9a-f]{6}$' THEN lower(a.branding ->> 'primaryColor') END),
    'accent_color', coalesce(p.accent_color, CASE WHEN k.colors[2] ~ '^#[0-9a-f]{6}$' THEN k.colors[2] END),
    'default_theme', coalesce(p.default_theme, 'light'),
    'font', p.font,
    'theme', p.theme,
    'member_alias', nullif(btrim(p.member_alias), ''),
    'team_alias', nullif(btrim(p.team_alias), ''),
    'welcome_message', nullif(btrim(p.welcome_message), ''),
    'privacy_url', k.privacy_url,
    'terms_url', k.terms_url)
  FROM public.sub_accounts s
  JOIN public.agencies a ON a.id = s.agency_id
  LEFT JOIN public.portal_settings p ON p.portal_id = app.portal_or_first(s.id) AND p.sub_account_id = s.id AND NOT p_fallback_only
  LEFT JOIN public.tax_profiles t ON t.sub_account_id = s.id
  LEFT JOIN public.brand_kits k ON k.sub_account_id = s.id
  WHERE s.id = p_sub_account_id AND s.deleted_at IS NULL;
$$;
