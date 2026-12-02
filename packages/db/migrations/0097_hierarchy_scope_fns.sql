-- Hierarchy phase 2: memberships become the source of access; data scope (all / team / assigned)
-- on contacts, notes, deals, conversations, messages and appointments; permission settings and
-- agency custom roles through checked functions. See docs/HIERARCHY.md.

-- ── The existing helpers now read memberships (platform admins keep their access until phase 5) ──
CREATE OR REPLACE FUNCTION app.is_agency_member(p_agency_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.is_platform_admin() OR EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.agency_id = p_agency_id AND m.user_id = auth.uid() AND m.sub_account_id IS NULL AND m.status = 'active'
  );
$$;
--> statement-breakpoint
-- "Owner" checks (agency billing, transfer…) follow the billing permission.
CREATE OR REPLACE FUNCTION app.is_agency_owner(p_agency_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.is_platform_admin() OR app.can_agency(p_agency_id, 'billing.manage');
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.is_sub_account_member(p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.sub_account_id = p_sub_account_id AND m.user_id = auth.uid() AND m.status = 'active'
  );
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.is_sub_account_admin(p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.sub_account_id = p_sub_account_id AND m.user_id = auth.uid() AND m.status = 'active' AND app.membership_grants(m.id, 'settings.edit')
  );
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.has_sub_account_in_agency(p_agency_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.agency_id = p_agency_id AND m.user_id = auth.uid() AND m.sub_account_id IS NOT NULL AND m.status = 'active'
  );
$$;
--> statement-breakpoint
-- Managing a client account (settings, team, integrations…) = the "settings.edit" permission there.
CREATE OR REPLACE FUNCTION app.can_manage_sub_account(p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.is_platform_admin() OR app.can(p_sub_account_id, 'settings.edit');
$$;
--> statement-breakpoint
-- Opening a module = "<module>.view".
CREATE OR REPLACE FUNCTION app.has_module(p_sub_account_id uuid, p_module text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.is_platform_admin() OR app.can(p_sub_account_id, p_module || '.view');
$$;
--> statement-breakpoint

-- ── Data scope ─────────────────────────────────────────────────────────────────────────
-- contacts.owner_user_id now defaults to whoever creates the contact.
ALTER TABLE public.contacts ALTER COLUMN owner_user_id SET DEFAULT auth.uid();
--> statement-breakpoint

-- Whether the signed-in user may see a record that belongs to these people: scope "all"; or one of
-- them is the user ("assigned"); or one of them shares a team with the user ("team"). Platform
-- admins keep their access until phase 5.
CREATE FUNCTION app.scope_allows(p_sub_account_id uuid, p_users uuid[]) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN app.is_platform_admin() THEN true
    WHEN d.scope IS NULL THEN false
    WHEN d.scope = 'all' THEN true
    WHEN auth.uid() = ANY (p_users) THEN true
    WHEN d.scope = 'team' THEN EXISTS (
      SELECT 1 FROM public.team_members a JOIN public.team_members b ON b.team_id = a.team_id
      WHERE a.user_id = auth.uid() AND a.sub_account_id = p_sub_account_id AND b.user_id = ANY (p_users))
    ELSE false END
  FROM (SELECT app.data_scope(p_sub_account_id) AS scope) d;
$$;
--> statement-breakpoint
-- A contact's people: its owner and assignees.
CREATE FUNCTION app.contact_users(p_contact_id uuid) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT array_remove(array_agg(DISTINCT u), NULL) FROM (
    SELECT c.owner_user_id AS u FROM public.contacts c WHERE c.id = p_contact_id
    UNION ALL SELECT a.user_id FROM public.contact_assignees a WHERE a.contact_id = p_contact_id) x;
$$;
--> statement-breakpoint
CREATE FUNCTION app.contact_in_scope(p_sub_account_id uuid, p_contact_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN app.data_scope(p_sub_account_id) = 'all' OR app.is_platform_admin() THEN true
    ELSE app.scope_allows(p_sub_account_id, app.contact_users(p_contact_id)) END;
$$;
--> statement-breakpoint
-- A deal, conversation or appointment: its own person (owner / assignee) or its contact's people.
CREATE FUNCTION app.record_in_scope(p_sub_account_id uuid, p_owner_user_id uuid, p_contact_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN app.data_scope(p_sub_account_id) = 'all' OR app.is_platform_admin() THEN true
    ELSE app.scope_allows(p_sub_account_id, array_append(coalesce(app.contact_users(p_contact_id), '{}'::uuid[]), p_owner_user_id)) END;
$$;
--> statement-breakpoint
CREATE FUNCTION app.conversation_in_scope(p_conversation_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = p_conversation_id AND app.record_in_scope(c.sub_account_id, c.assigned_user_id, c.contact_id));
$$;
--> statement-breakpoint
-- in_scope from phase 1, now with teams.
CREATE OR REPLACE FUNCTION app.in_scope(p_sub_account_id uuid, p_module text, p_owner_user_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.data_scope(p_sub_account_id) IS NOT NULL AND app.scope_allows(p_sub_account_id, ARRAY[p_owner_user_id]);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.scope_allows(uuid, uuid[]), app.contact_users(uuid), app.contact_in_scope(uuid, uuid), app.record_in_scope(uuid, uuid, uuid), app.conversation_in_scope(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.contact_in_scope(uuid, uuid), app.record_in_scope(uuid, uuid, uuid), app.conversation_in_scope(uuid) TO authenticated;
--> statement-breakpoint

-- Scoped policies (adding a record needs only the module; the creator owns new contacts).
DROP POLICY contacts_all ON public.contacts;
--> statement-breakpoint
CREATE POLICY contacts_select ON public.contacts FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'contacts') AND app.contact_in_scope(sub_account_id, id));
--> statement-breakpoint
CREATE POLICY contacts_insert ON public.contacts FOR INSERT TO authenticated WITH CHECK (app.has_module(sub_account_id, 'contacts'));
--> statement-breakpoint
CREATE POLICY contacts_update ON public.contacts FOR UPDATE TO authenticated USING (app.has_module(sub_account_id, 'contacts') AND app.contact_in_scope(sub_account_id, id)) WITH CHECK (app.has_module(sub_account_id, 'contacts'));
--> statement-breakpoint
CREATE POLICY contacts_delete ON public.contacts FOR DELETE TO authenticated USING (app.has_module(sub_account_id, 'contacts') AND app.contact_in_scope(sub_account_id, id));
--> statement-breakpoint
DROP POLICY contact_notes_all ON public.contact_notes;
--> statement-breakpoint
CREATE POLICY contact_notes_all ON public.contact_notes FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'contacts') AND app.contact_in_scope(sub_account_id, contact_id))
  WITH CHECK (app.has_module(sub_account_id, 'contacts') AND app.contact_in_scope(sub_account_id, contact_id));
--> statement-breakpoint
DROP POLICY opportunities_all ON public.opportunities;
--> statement-breakpoint
CREATE POLICY opportunities_select ON public.opportunities FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'opportunities') AND app.record_in_scope(sub_account_id, owner_user_id, contact_id));
--> statement-breakpoint
CREATE POLICY opportunities_insert ON public.opportunities FOR INSERT TO authenticated WITH CHECK (app.has_module(sub_account_id, 'opportunities'));
--> statement-breakpoint
CREATE POLICY opportunities_update ON public.opportunities FOR UPDATE TO authenticated USING (app.has_module(sub_account_id, 'opportunities') AND app.record_in_scope(sub_account_id, owner_user_id, contact_id)) WITH CHECK (app.has_module(sub_account_id, 'opportunities'));
--> statement-breakpoint
CREATE POLICY opportunities_delete ON public.opportunities FOR DELETE TO authenticated USING (app.has_module(sub_account_id, 'opportunities') AND app.record_in_scope(sub_account_id, owner_user_id, contact_id));
--> statement-breakpoint
DROP POLICY conversations_rw ON public.conversations;
--> statement-breakpoint
CREATE POLICY conversations_select ON public.conversations FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'conversations') AND app.record_in_scope(sub_account_id, assigned_user_id, contact_id));
--> statement-breakpoint
CREATE POLICY conversations_insert ON public.conversations FOR INSERT TO authenticated WITH CHECK (app.has_module(sub_account_id, 'conversations'));
--> statement-breakpoint
CREATE POLICY conversations_update ON public.conversations FOR UPDATE TO authenticated USING (app.has_module(sub_account_id, 'conversations') AND app.record_in_scope(sub_account_id, assigned_user_id, contact_id)) WITH CHECK (app.has_module(sub_account_id, 'conversations'));
--> statement-breakpoint
CREATE POLICY conversations_delete ON public.conversations FOR DELETE TO authenticated USING (app.has_module(sub_account_id, 'conversations') AND app.record_in_scope(sub_account_id, assigned_user_id, contact_id));
--> statement-breakpoint
DROP POLICY messages_select ON public.messages;
--> statement-breakpoint
CREATE POLICY messages_select ON public.messages FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'conversations') AND app.conversation_in_scope(conversation_id));
--> statement-breakpoint
DROP POLICY messages_insert ON public.messages;
--> statement-breakpoint
CREATE POLICY messages_insert ON public.messages FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'conversations') AND app.conversation_in_scope(conversation_id) AND direction IN ('outbound', 'note') AND sent_by = auth.uid()
    AND status IN ('queued', 'sent'));
--> statement-breakpoint
DROP POLICY appointments_all ON public.appointments;
--> statement-breakpoint
CREATE POLICY appointments_select ON public.appointments FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'calendars') AND app.record_in_scope(sub_account_id, assigned_user_id, contact_id));
--> statement-breakpoint
CREATE POLICY appointments_insert ON public.appointments FOR INSERT TO authenticated WITH CHECK (app.has_module(sub_account_id, 'calendars'));
--> statement-breakpoint
CREATE POLICY appointments_update ON public.appointments FOR UPDATE TO authenticated USING (app.has_module(sub_account_id, 'calendars') AND app.record_in_scope(sub_account_id, assigned_user_id, contact_id)) WITH CHECK (app.has_module(sub_account_id, 'calendars'));
--> statement-breakpoint
CREATE POLICY appointments_delete ON public.appointments FOR DELETE TO authenticated USING (app.has_module(sub_account_id, 'calendars') AND app.record_in_scope(sub_account_id, assigned_user_id, contact_id));
--> statement-breakpoint

-- ── New tables: teams, team members, contact assignees ─────────────────────────────────
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.teams FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.teams FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.team_members FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.contact_assignees FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.teams ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.team_members ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.contact_assignees ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY teams_select ON public.teams FOR SELECT TO authenticated USING (app.can(sub_account_id, 'users.view') OR app.is_platform_admin());
--> statement-breakpoint
CREATE POLICY teams_write ON public.teams FOR ALL TO authenticated USING (app.can(sub_account_id, 'users.manage_users') OR app.is_platform_admin()) WITH CHECK (app.can(sub_account_id, 'users.manage_users') OR app.is_platform_admin());
--> statement-breakpoint
CREATE POLICY team_members_select ON public.team_members FOR SELECT TO authenticated USING (app.can(sub_account_id, 'users.view') OR user_id = auth.uid() OR app.is_platform_admin());
--> statement-breakpoint
CREATE POLICY team_members_write ON public.team_members FOR ALL TO authenticated USING (app.can(sub_account_id, 'users.manage_users') OR app.is_platform_admin()) WITH CHECK (app.can(sub_account_id, 'users.manage_users') OR app.is_platform_admin());
--> statement-breakpoint
CREATE POLICY contact_assignees_select ON public.contact_assignees FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'contacts') AND (user_id = auth.uid() OR app.contact_in_scope(sub_account_id, contact_id)));
--> statement-breakpoint
CREATE POLICY contact_assignees_write ON public.contact_assignees FOR ALL TO authenticated
  USING ((app.can(sub_account_id, 'contacts.edit') OR app.is_platform_admin()) AND app.contact_in_scope(sub_account_id, contact_id))
  WITH CHECK ((app.can(sub_account_id, 'contacts.edit') OR app.is_platform_admin()) AND app.contact_in_scope(sub_account_id, contact_id));
--> statement-breakpoint
REVOKE UPDATE, TRUNCATE ON public.team_members, public.contact_assignees FROM anon, authenticated;
--> statement-breakpoint

-- ── Permission settings (checked; no direct writes to memberships or roles) ──────────────
CREATE FUNCTION app.is_platform_owner() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = auth.uid() AND a.role = 'owner');
$$;
--> statement-breakpoint
-- The highest role rank the signed-in user holds in an agency (agency-wide) or one sub-account.
CREATE FUNCTION app.actor_rank(p_agency_id uuid, p_sub_account_id uuid) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN app.is_platform_owner() THEN 100000 ELSE coalesce(max(r.rank), 0) END
  FROM public.memberships m JOIN public.roles r ON r.id = m.role_id
  WHERE m.user_id = auth.uid() AND m.agency_id = p_agency_id AND m.status = 'active'
    AND (m.sub_account_id IS NULL OR m.sub_account_id = p_sub_account_id);
$$;
--> statement-breakpoint
-- Whether the signed-in user holds a key where the membership lives (you can only give what you have).
CREATE FUNCTION app.actor_holds(p_agency_id uuid, p_sub_account_id uuid, p_key text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.is_platform_owner() AND (NOT p.superadmin_only OR EXISTS (SELECT 1 FROM public.agency_superadmin_keys k WHERE k.agency_id = p_agency_id AND k.permission_key = p.key))
    OR CASE WHEN p_sub_account_id IS NOT NULL THEN app.can(p_sub_account_id, p_key)
            WHEN p.level = 'agency' THEN app.can_agency(p_agency_id, p_key)
            ELSE EXISTS (SELECT 1 FROM public.memberships m WHERE m.user_id = auth.uid() AND m.agency_id = p_agency_id AND m.sub_account_id IS NULL AND m.status = 'active'
                         AND app.membership_grants(m.id, p_key)
                         AND (NOT p.superadmin_only OR EXISTS (SELECT 1 FROM public.agency_superadmin_keys k WHERE k.agency_id = p_agency_id AND k.permission_key = p.key))) END
  FROM public.permissions p WHERE p.key = p_key;
$$;
--> statement-breakpoint
-- May the signed-in user change this membership? They manage the place (team.manage agency-wide,
-- users.manage_users in a sub-account), it isn't their own, and it doesn't outrank them.
CREATE FUNCTION app.can_manage_membership(p_membership_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.is_platform_owner() OR (
    m.user_id <> auth.uid()
    AND CASE WHEN m.sub_account_id IS NULL THEN app.can_agency(m.agency_id, 'team.manage')
             ELSE app.can(m.sub_account_id, 'users.manage_users') OR app.can_agency(m.agency_id, 'team.manage') END
    AND r.rank <= app.actor_rank(m.agency_id, m.sub_account_id))
  FROM public.memberships m JOIN public.roles r ON r.id = m.role_id WHERE m.id = p_membership_id;
$$;
--> statement-breakpoint

-- Set someone's role, data scope and status.
CREATE FUNCTION app.set_membership(p_membership_id uuid, p_role_id uuid, p_data_scope text, p_status text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE m record; r record;
BEGIN
  SELECT * INTO m FROM public.memberships WHERE id = p_membership_id;
  IF NOT FOUND OR NOT coalesce(app.can_manage_membership(p_membership_id), false) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  SELECT * INTO r FROM public.roles WHERE id = p_role_id AND (agency_id IS NULL OR agency_id = m.agency_id);
  IF NOT FOUND OR r.level = 'platform' OR (m.sub_account_id IS NULL AND r.level <> 'agency') THEN RAISE EXCEPTION 'that role can''t be used here' USING ERRCODE = '22023'; END IF;
  IF r.rank > app.actor_rank(m.agency_id, m.sub_account_id) THEN RAISE EXCEPTION 'you can''t give a role above your own' USING ERRCODE = '42501'; END IF;
  IF p_data_scope NOT IN ('all', 'team', 'assigned') OR p_status NOT IN ('active', 'suspended') THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  UPDATE public.memberships SET role_id = p_role_id, data_scope = p_data_scope, status = p_status WHERE id = p_membership_id;
END; $$;
--> statement-breakpoint

-- Allow, deny, or clear (p_effect null) one permission for one membership.
CREATE FUNCTION app.set_membership_override(p_membership_id uuid, p_key text, p_effect text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE m record; p record;
BEGIN
  SELECT * INTO m FROM public.memberships WHERE id = p_membership_id;
  IF NOT FOUND OR NOT coalesce(app.can_manage_membership(p_membership_id), false) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  SELECT * INTO p FROM public.permissions WHERE key = p_key;
  IF NOT FOUND OR p.level = 'platform' OR (m.sub_account_id IS NOT NULL AND p.level <> 'sub_account') THEN RAISE EXCEPTION 'unknown permission' USING ERRCODE = '22023'; END IF;
  IF p_effect IS NULL THEN
    DELETE FROM public.membership_overrides WHERE membership_id = p_membership_id AND permission_key = p_key;
    RETURN;
  END IF;
  IF p_effect NOT IN ('allow', 'deny') THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  IF p_effect = 'allow' THEN
    IF p.superadmin_only AND NOT EXISTS (SELECT 1 FROM public.agency_superadmin_keys k WHERE k.agency_id = m.agency_id AND k.permission_key = p_key) THEN
      RAISE EXCEPTION 'only the platform owner can switch this on for your agency' USING ERRCODE = '42501';
    END IF;
    IF NOT coalesce(app.actor_holds(m.agency_id, m.sub_account_id, p_key), false) THEN RAISE EXCEPTION 'you can''t give a permission you don''t have' USING ERRCODE = '42501'; END IF;
  END IF;
  INSERT INTO public.membership_overrides (membership_id, permission_key, effect) VALUES (p_membership_id, p_key, p_effect)
  ON CONFLICT (membership_id, permission_key) DO UPDATE SET effect = excluded.effect;
END; $$;
--> statement-breakpoint

-- Copy role, data scope and overrides from one membership to another (same kind of place).
CREATE FUNCTION app.copy_membership_permissions(p_from uuid, p_to uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE f record; t record; o record;
BEGIN
  SELECT * INTO f FROM public.memberships WHERE id = p_from;
  SELECT * INTO t FROM public.memberships WHERE id = p_to;
  IF f.id IS NULL OR t.id IS NULL OR f.agency_id <> t.agency_id OR (f.sub_account_id IS NULL) <> (t.sub_account_id IS NULL) THEN RAISE EXCEPTION 'pick someone in the same kind of place' USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.memberships v WHERE v.id = p_from AND (v.user_id = auth.uid() OR app.can_manage_membership(v.id) OR app.is_agency_member(v.agency_id))) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  PERFORM app.set_membership(p_to, f.role_id, f.data_scope, t.status);
  DELETE FROM public.membership_overrides WHERE membership_id = p_to;
  FOR o IN SELECT * FROM public.membership_overrides WHERE membership_id = p_from LOOP
    PERFORM app.set_membership_override(p_to, o.permission_key, o.effect);
  END LOOP;
END; $$;
--> statement-breakpoint

-- Give agency staff a role in one client account (assigned accounts), or take it away (p_role_id null).
CREATE FUNCTION app.assign_staff(p_agency_id uuid, p_user_id uuid, p_sub_account_id uuid, p_role_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; v_id uuid;
BEGIN
  IF NOT (app.is_platform_owner() OR app.can_agency(p_agency_id, 'team.manage')) OR p_user_id = auth.uid() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = p_sub_account_id AND s.agency_id = p_agency_id) THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.agency_members a WHERE a.agency_id = p_agency_id AND a.user_id = p_user_id) THEN RAISE EXCEPTION 'they need to join the agency team first' USING ERRCODE = '22023'; END IF;
  IF p_role_id IS NULL THEN
    DELETE FROM public.memberships m WHERE m.agency_id = p_agency_id AND m.user_id = p_user_id AND m.sub_account_id = p_sub_account_id
      AND (SELECT r2.level FROM public.roles r2 WHERE r2.id = m.role_id) = 'agency';
    RETURN;
  END IF;
  SELECT * INTO r FROM public.roles WHERE id = p_role_id AND level = 'agency' AND (agency_id IS NULL OR agency_id = p_agency_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'pick an agency role' USING ERRCODE = '22023'; END IF;
  IF r.rank > app.actor_rank(p_agency_id, NULL) THEN RAISE EXCEPTION 'you can''t give a role above your own' USING ERRCODE = '42501'; END IF;
  INSERT INTO public.memberships (user_id, agency_id, sub_account_id, role_id, data_scope)
  VALUES (p_user_id, p_agency_id, p_sub_account_id, p_role_id, 'all')
  ON CONFLICT ON CONSTRAINT memberships_user_place_key DO UPDATE SET role_id = excluded.role_id;
END; $$;
--> statement-breakpoint

-- Stop an agency member working across all client accounts (keep only their assigned ones), or restore it.
CREATE FUNCTION app.set_agency_wide(p_agency_id uuid, p_user_id uuid, p_role_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record;
BEGIN
  IF NOT (app.is_platform_owner() OR app.can_agency(p_agency_id, 'team.manage')) OR p_user_id = auth.uid() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.agency_members a WHERE a.agency_id = p_agency_id AND a.user_id = p_user_id) THEN RAISE EXCEPTION 'not on the agency team' USING ERRCODE = 'P0002'; END IF;
  IF p_role_id IS NULL THEN
    IF EXISTS (SELECT 1 FROM public.memberships m JOIN public.roles r2 ON r2.id = m.role_id WHERE m.agency_id = p_agency_id AND m.user_id = p_user_id AND m.sub_account_id IS NULL AND r2.rank > app.actor_rank(p_agency_id, NULL)) THEN
      RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
    END IF;
    DELETE FROM public.memberships WHERE agency_id = p_agency_id AND user_id = p_user_id AND sub_account_id IS NULL;
    RETURN;
  END IF;
  SELECT * INTO r FROM public.roles WHERE id = p_role_id AND level = 'agency' AND (agency_id IS NULL OR agency_id = p_agency_id);
  IF NOT FOUND OR r.rank > app.actor_rank(p_agency_id, NULL) THEN RAISE EXCEPTION 'you can''t give that role' USING ERRCODE = '42501'; END IF;
  INSERT INTO public.memberships (user_id, agency_id, sub_account_id, role_id, data_scope) VALUES (p_user_id, p_agency_id, NULL, p_role_id, 'all')
  ON CONFLICT ON CONSTRAINT memberships_user_place_key DO UPDATE SET role_id = excluded.role_id;
END; $$;
--> statement-breakpoint

-- ── Agency custom roles ────────────────────────────────────────────────────────────────
CREATE FUNCTION app.create_role(p_agency_id uuid, p_name text, p_clone_from uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE src record; v_id uuid;
BEGIN
  IF NOT (app.is_platform_owner() OR app.can_agency(p_agency_id, 'team.manage')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  SELECT * INTO src FROM public.roles WHERE id = p_clone_from AND level <> 'platform' AND (agency_id IS NULL OR agency_id = p_agency_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'pick a role to start from' USING ERRCODE = '22023'; END IF;
  IF length(trim(coalesce(p_name, ''))) = 0 OR length(p_name) > 60 THEN RAISE EXCEPTION 'name the role' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.roles (level, agency_id, name, is_system, cloned_from, rank)
  VALUES (src.level, p_agency_id, trim(p_name), false, src.id, least(src.rank, app.actor_rank(p_agency_id, NULL)))
  RETURNING id INTO v_id;
  INSERT INTO public.role_permissions (role_id, permission_key) SELECT v_id, rp.permission_key FROM public.role_permissions rp WHERE rp.role_id = src.id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.update_role(p_role_id uuid, p_name text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record;
BEGIN
  SELECT * INTO r FROM public.roles WHERE id = p_role_id AND NOT is_system;
  IF NOT FOUND OR NOT (app.is_platform_owner() OR app.can_agency(r.agency_id, 'team.manage')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF length(trim(coalesce(p_name, ''))) = 0 OR length(p_name) > 60 THEN RAISE EXCEPTION 'name the role' USING ERRCODE = '22023'; END IF;
  UPDATE public.roles SET name = trim(p_name) WHERE id = p_role_id;
END; $$;
--> statement-breakpoint
-- Turn one permission on or off in a custom role (applies to everyone who holds it).
CREATE FUNCTION app.set_role_permission(p_role_id uuid, p_key text, p_on boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; p record;
BEGIN
  SELECT * INTO r FROM public.roles WHERE id = p_role_id AND NOT is_system;
  IF NOT FOUND OR NOT (app.is_platform_owner() OR app.can_agency(r.agency_id, 'team.manage')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  SELECT * INTO p FROM public.permissions WHERE key = p_key;
  IF NOT FOUND OR p.level = 'platform' OR (r.level = 'sub_account' AND p.level <> 'sub_account') THEN RAISE EXCEPTION 'that permission doesn''t fit this role' USING ERRCODE = '22023'; END IF;
  IF NOT p_on THEN
    DELETE FROM public.role_permissions WHERE role_id = p_role_id AND permission_key = p_key;
    RETURN;
  END IF;
  IF p.superadmin_only AND NOT EXISTS (SELECT 1 FROM public.agency_superadmin_keys k WHERE k.agency_id = r.agency_id AND k.permission_key = p_key) THEN
    RAISE EXCEPTION 'only the platform owner can switch this on for your agency' USING ERRCODE = '42501';
  END IF;
  IF NOT coalesce(app.actor_holds(r.agency_id, NULL, p_key), false) THEN RAISE EXCEPTION 'you can''t give a permission you don''t have' USING ERRCODE = '42501'; END IF;
  INSERT INTO public.role_permissions (role_id, permission_key) VALUES (p_role_id, p_key) ON CONFLICT DO NOTHING;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.delete_role(p_role_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record;
BEGIN
  SELECT * INTO r FROM public.roles WHERE id = p_role_id AND NOT is_system;
  IF NOT FOUND OR NOT (app.is_platform_owner() OR app.can_agency(r.agency_id, 'team.manage')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF EXISTS (SELECT 1 FROM public.memberships WHERE role_id = p_role_id) THEN RAISE EXCEPTION 'move everyone off this role first' USING ERRCODE = '23503'; END IF;
  DELETE FROM public.roles WHERE id = p_role_id;
END; $$;
--> statement-breakpoint

-- ── Platform owner: switch a super-admin-only permission on or off for an agency ──────────
CREATE FUNCTION app.set_agency_superadmin_key(p_agency_id uuid, p_key text, p_on boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.is_platform_owner() THEN RAISE EXCEPTION 'only the platform owner can do this' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.permissions WHERE key = p_key AND superadmin_only) THEN RAISE EXCEPTION 'not a super-admin-only permission' USING ERRCODE = '22023'; END IF;
  IF p_on THEN
    INSERT INTO public.agency_superadmin_keys (agency_id, permission_key, enabled_by) VALUES (p_agency_id, p_key, auth.uid()) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.agency_superadmin_keys WHERE agency_id = p_agency_id AND permission_key = p_key;
  END IF;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.is_platform_owner(), app.actor_rank(uuid, uuid), app.actor_holds(uuid, uuid, text), app.can_manage_membership(uuid),
  app.set_membership(uuid, uuid, text, text), app.set_membership_override(uuid, text, text), app.copy_membership_permissions(uuid, uuid),
  app.assign_staff(uuid, uuid, uuid, uuid), app.set_agency_wide(uuid, uuid, uuid), app.create_role(uuid, text, uuid), app.update_role(uuid, text),
  app.set_role_permission(uuid, text, boolean), app.delete_role(uuid), app.set_agency_superadmin_key(uuid, text, boolean) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.is_platform_owner(), app.can_manage_membership(uuid),
  app.set_membership(uuid, uuid, text, text), app.set_membership_override(uuid, text, text), app.copy_membership_permissions(uuid, uuid),
  app.assign_staff(uuid, uuid, uuid, uuid), app.set_agency_wide(uuid, uuid, uuid), app.create_role(uuid, text, uuid), app.update_role(uuid, text),
  app.set_role_permission(uuid, text, boolean), app.delete_role(uuid), app.set_agency_superadmin_key(uuid, text, boolean) TO authenticated;
--> statement-breakpoint

-- Removing someone from the agency team removes all their memberships in it (assigned accounts too).
CREATE OR REPLACE FUNCTION app.sync_agency_member() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_role uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM public.memberships m WHERE m.user_id = OLD.user_id AND m.agency_id = OLD.agency_id
      AND (m.sub_account_id IS NULL OR (SELECT r.level FROM public.roles r WHERE r.id = m.role_id) = 'agency');
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.role IS NOT DISTINCT FROM OLD.role THEN RETURN NULL; END IF;
  v_role := app.system_role_id(CASE WHEN NEW.role = 'owner' THEN 'agency_owner' ELSE 'agency_admin' END);
  INSERT INTO public.memberships (user_id, agency_id, sub_account_id, role_id, data_scope)
  VALUES (NEW.user_id, NEW.agency_id, NULL, v_role, 'all')
  ON CONFLICT ON CONSTRAINT memberships_user_place_key DO UPDATE SET role_id = excluded.role_id
    WHERE public.memberships.role_id IN (app.system_role_id('agency_owner'), app.system_role_id('agency_admin'));
  RETURN NULL;
END; $$;
--> statement-breakpoint
-- Legacy edits (role, modules) still sync for system roles; settings made in the permissions editor
-- are kept unless the legacy row itself changes.
CREATE OR REPLACE FUNCTION app.sync_sub_account_member() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_role uuid; v_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM public.memberships WHERE user_id = OLD.user_id AND agency_id = OLD.agency_id AND sub_account_id = OLD.sub_account_id;
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.role IS NOT DISTINCT FROM OLD.role AND NEW.modules IS NOT DISTINCT FROM OLD.modules THEN RETURN NULL; END IF;
  v_role := app.system_role_id(CASE WHEN NEW.role = 'admin' THEN 'sub_admin' ELSE 'sub_member' END);
  INSERT INTO public.memberships (user_id, agency_id, sub_account_id, role_id, data_scope)
  VALUES (NEW.user_id, NEW.agency_id, NEW.sub_account_id, v_role, 'all')
  ON CONFLICT ON CONSTRAINT memberships_user_place_key DO UPDATE SET role_id = excluded.role_id
    WHERE public.memberships.role_id IN (app.system_role_id('sub_admin'), app.system_role_id('sub_member'))
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN RETURN NULL; END IF;
  DELETE FROM public.membership_overrides o WHERE o.membership_id = v_id AND o.effect = 'allow';
  IF NEW.role = 'user' THEN
    INSERT INTO public.membership_overrides (membership_id, permission_key, effect)
    SELECT v_id, p.key, 'allow' FROM public.permissions p
    WHERE p.level = 'sub_account' AND p.module = ANY (NEW.modules) AND NOT p.is_sensitive
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END; $$;
