-- Row-level security, helper functions and triggers.
--
-- Rules of the road:
--   * Agency owner/staff: see and manage every sub-account in their agency.
--   * Sub-account admin: everything inside their sub-account.
--   * Sub-account user: only the modules listed in sub_account_members.modules.
--   * Nobody can read another tenant's rows, even if application code has a bug.
--
-- Helpers live in the private `app` schema (not exposed through Supabase's Data API) and are
-- SECURITY DEFINER so policies can read membership tables without recursive RLS checks.

CREATE SCHEMA IF NOT EXISTS app;
--> statement-breakpoint
REVOKE ALL ON SCHEMA app FROM public;
--> statement-breakpoint
GRANT USAGE ON SCHEMA app TO authenticated;
--> statement-breakpoint

-- ── Membership helpers ────────────────────────────────────────────────────────────────

CREATE FUNCTION app.is_agency_member(p_agency_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.agency_members m
    WHERE m.agency_id = p_agency_id AND m.user_id = auth.uid()
  );
$$;
--> statement-breakpoint

CREATE FUNCTION app.is_agency_owner(p_agency_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.agency_members m
    WHERE m.agency_id = p_agency_id AND m.user_id = auth.uid() AND m.role = 'owner'
  );
$$;
--> statement-breakpoint

CREATE FUNCTION app.is_sub_account_admin(p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.sub_account_members m
    WHERE m.sub_account_id = p_sub_account_id AND m.user_id = auth.uid() AND m.role = 'admin'
  );
$$;
--> statement-breakpoint

CREATE FUNCTION app.is_sub_account_member(p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.sub_account_members m
    WHERE m.sub_account_id = p_sub_account_id AND m.user_id = auth.uid()
  );
$$;
--> statement-breakpoint

-- Agency staff of the owning agency, or any member of the sub-account.
CREATE FUNCTION app.can_access_sub_account(p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.sub_accounts s
    JOIN public.agency_members am ON am.agency_id = s.agency_id
    WHERE s.id = p_sub_account_id AND am.user_id = auth.uid()
  ) OR EXISTS (
    SELECT 1 FROM public.sub_account_members m
    WHERE m.sub_account_id = p_sub_account_id AND m.user_id = auth.uid()
  );
$$;
--> statement-breakpoint

-- Agency staff and sub-account admins can manage the sub-account's settings and team.
CREATE FUNCTION app.can_manage_sub_account(p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.sub_accounts s
    JOIN public.agency_members am ON am.agency_id = s.agency_id
    WHERE s.id = p_sub_account_id AND am.user_id = auth.uid()
  ) OR app.is_sub_account_admin(p_sub_account_id);
$$;
--> statement-breakpoint

-- Per-module permission: agency staff and sub-account admins have every module.
CREATE FUNCTION app.has_module(p_sub_account_id uuid, p_module text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.can_manage_sub_account(p_sub_account_id) OR EXISTS (
    SELECT 1 FROM public.sub_account_members m
    WHERE m.sub_account_id = p_sub_account_id
      AND m.user_id = auth.uid()
      AND p_module = ANY (m.modules)
  );
$$;
--> statement-breakpoint

-- Sub-account users may see their agency's name and branding (for the white-label shell).
CREATE FUNCTION app.has_sub_account_in_agency(p_agency_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.sub_account_members m
    WHERE m.agency_id = p_agency_id AND m.user_id = auth.uid()
  );
$$;
--> statement-breakpoint

-- Can the current user see this person's profile (name/email)? Only if they share a tenant.
CREATE FUNCTION app.can_see_profile(p_user_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p_user_id = auth.uid()
  OR EXISTS (
    SELECT 1 FROM public.agency_members me
    WHERE me.user_id = auth.uid() AND (
      EXISTS (SELECT 1 FROM public.agency_members t WHERE t.agency_id = me.agency_id AND t.user_id = p_user_id)
      OR EXISTS (SELECT 1 FROM public.sub_account_members t WHERE t.agency_id = me.agency_id AND t.user_id = p_user_id)
    )
  )
  OR EXISTS (
    SELECT 1 FROM public.sub_account_members me
    WHERE me.user_id = auth.uid() AND (
      EXISTS (SELECT 1 FROM public.sub_account_members t WHERE t.sub_account_id = me.sub_account_id AND t.user_id = p_user_id)
      OR EXISTS (SELECT 1 FROM public.agency_members t WHERE t.agency_id = me.agency_id AND t.user_id = p_user_id)
    )
  );
$$;
--> statement-breakpoint

-- ── Actions that need to bypass RLS in a controlled way ──────────────────────────────

-- Creating an agency also makes the caller its owner, atomically.
CREATE FUNCTION app.create_agency(p_name text, p_slug text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_user uuid := auth.uid();
  v_agency uuid;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501';
  END IF;
  IF p_slug !~ '^[a-z0-9](?:[a-z0-9-]{1,46}[a-z0-9])$' THEN
    RAISE EXCEPTION 'invalid agency slug' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.agencies (name, slug) VALUES (trim(p_name), p_slug) RETURNING id INTO v_agency;
  INSERT INTO public.agency_members (agency_id, user_id, role) VALUES (v_agency, v_user, 'owner');
  RETURN v_agency;
END;
$$;
--> statement-breakpoint

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app FROM public;
--> statement-breakpoint
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO authenticated;
--> statement-breakpoint

-- ── Triggers ─────────────────────────────────────────────────────────────────────────

-- Profile row for every new Supabase auth user.
CREATE FUNCTION app.handle_new_user() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.profiles (id, email, full_name)
  VALUES (NEW.id, NEW.email, NEW.raw_user_meta_data ->> 'full_name')
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.handle_new_user() FROM public, authenticated;
--> statement-breakpoint
CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users
FOR EACH ROW EXECUTE FUNCTION app.handle_new_user();
--> statement-breakpoint

CREATE FUNCTION app.set_updated_at() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
--> statement-breakpoint

-- Generic audit trigger: one row per insert/update/delete, with changed column names.
CREATE FUNCTION app.audit_row() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r jsonb;
  o jsonb;
  v_agency uuid;
  v_sub uuid;
  v_meta jsonb := '{}'::jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN r := to_jsonb(OLD); ELSE r := to_jsonb(NEW); END IF;

  v_agency := COALESCE((r ->> 'agency_id')::uuid,
                       CASE WHEN TG_TABLE_NAME = 'agencies' THEN (r ->> 'id')::uuid END);
  v_sub := COALESCE((r ->> 'sub_account_id')::uuid,
                    CASE WHEN TG_TABLE_NAME = 'sub_accounts' THEN (r ->> 'id')::uuid END);

  IF TG_OP = 'UPDATE' THEN
    o := to_jsonb(OLD);
    SELECT jsonb_build_object('changed', COALESCE(jsonb_agg(n.key ORDER BY n.key), '[]'::jsonb))
      INTO v_meta
      FROM jsonb_each(r) n
     WHERE n.key NOT IN ('updated_at', 'search') AND n.value IS DISTINCT FROM o -> n.key;
    IF v_meta -> 'changed' = '[]'::jsonb THEN
      RETURN NULL;
    END IF;
  END IF;

  INSERT INTO public.audit_log (agency_id, sub_account_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (v_agency, v_sub, auth.uid(), lower(TG_OP), TG_TABLE_NAME,
          COALESCE(r ->> 'id', r ->> 'user_id')::uuid, v_meta);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.audit_row() FROM public, authenticated;
--> statement-breakpoint

-- An agency must always keep at least one owner (prevents locking everyone out).
CREATE FUNCTION app.ensure_agency_has_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.agencies a WHERE a.id = OLD.agency_id)
     AND NOT EXISTS (SELECT 1 FROM public.agency_members m WHERE m.agency_id = OLD.agency_id AND m.role = 'owner') THEN
    RAISE EXCEPTION 'an agency must keep at least one owner' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.ensure_agency_has_owner() FROM public, authenticated;
--> statement-breakpoint
CREATE TRIGGER agency_members_keep_owner AFTER UPDATE OR DELETE ON public.agency_members
FOR EACH ROW EXECUTE FUNCTION app.ensure_agency_has_owner();
--> statement-breakpoint

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['agencies', 'profiles', 'sub_accounts', 'contacts', 'contact_notes',
                           'pipelines', 'pipeline_stages', 'opportunities'] LOOP
    EXECUTE format('CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION app.set_updated_at()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['agencies', 'agency_members', 'sub_accounts', 'sub_account_members', 'contacts',
                           'contact_notes', 'pipelines', 'pipeline_stages', 'opportunities'] LOOP
    EXECUTE format('CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION app.audit_row()', t);
  END LOOP;
END;
$$;
--> statement-breakpoint

-- ── Enable RLS everywhere ────────────────────────────────────────────────────────────

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['agencies', 'profiles', 'agency_members', 'sub_accounts', 'sub_account_members',
                           'audit_log', 'contacts', 'contact_notes', 'pipelines', 'pipeline_stages', 'opportunities'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END;
$$;
--> statement-breakpoint

-- The audit log and profiles are only ever written by triggers.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.audit_log FROM anon, authenticated;
--> statement-breakpoint
REVOKE INSERT, DELETE, TRUNCATE ON public.profiles FROM anon, authenticated;
--> statement-breakpoint

-- ── Policies ─────────────────────────────────────────────────────────────────────────

-- agencies (created only through app.create_agency; deleted only by the platform)
CREATE POLICY agencies_select ON public.agencies FOR SELECT TO authenticated
  USING (app.is_agency_member(id) OR app.has_sub_account_in_agency(id));
--> statement-breakpoint
CREATE POLICY agencies_update ON public.agencies FOR UPDATE TO authenticated
  USING (app.is_agency_owner(id)) WITH CHECK (app.is_agency_owner(id));
--> statement-breakpoint

-- profiles
CREATE POLICY profiles_select ON public.profiles FOR SELECT TO authenticated
  USING (app.can_see_profile(id));
--> statement-breakpoint
CREATE POLICY profiles_update ON public.profiles FOR UPDATE TO authenticated
  USING (id = (SELECT auth.uid())) WITH CHECK (id = (SELECT auth.uid()));
--> statement-breakpoint

-- agency_members (owners manage the agency team)
CREATE POLICY agency_members_select ON public.agency_members FOR SELECT TO authenticated
  USING (app.is_agency_member(agency_id));
--> statement-breakpoint
CREATE POLICY agency_members_insert ON public.agency_members FOR INSERT TO authenticated
  WITH CHECK (app.is_agency_owner(agency_id));
--> statement-breakpoint
CREATE POLICY agency_members_update ON public.agency_members FOR UPDATE TO authenticated
  USING (app.is_agency_owner(agency_id)) WITH CHECK (app.is_agency_owner(agency_id));
--> statement-breakpoint
CREATE POLICY agency_members_delete ON public.agency_members FOR DELETE TO authenticated
  USING (app.is_agency_owner(agency_id));
--> statement-breakpoint

-- sub_accounts
-- Policies on sub_accounts use the row's own agency_id rather than looking the row up by id,
-- so they also pass for a row being inserted (INSERT ... RETURNING checks the SELECT policy).
CREATE POLICY sub_accounts_select ON public.sub_accounts FOR SELECT TO authenticated
  USING (app.is_agency_member(agency_id) OR app.is_sub_account_member(id));
--> statement-breakpoint
CREATE POLICY sub_accounts_insert ON public.sub_accounts FOR INSERT TO authenticated
  WITH CHECK (app.is_agency_member(agency_id));
--> statement-breakpoint
CREATE POLICY sub_accounts_update ON public.sub_accounts FOR UPDATE TO authenticated
  USING (app.is_agency_member(agency_id) OR app.is_sub_account_admin(id))
  WITH CHECK (app.is_agency_member(agency_id) OR app.is_sub_account_admin(id));
--> statement-breakpoint
CREATE POLICY sub_accounts_delete ON public.sub_accounts FOR DELETE TO authenticated
  USING (app.is_agency_owner(agency_id));
--> statement-breakpoint

-- sub_account_members
CREATE POLICY sub_account_members_select ON public.sub_account_members FOR SELECT TO authenticated
  USING (app.can_access_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY sub_account_members_insert ON public.sub_account_members FOR INSERT TO authenticated
  WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY sub_account_members_update ON public.sub_account_members FOR UPDATE TO authenticated
  USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY sub_account_members_delete ON public.sub_account_members FOR DELETE TO authenticated
  USING (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint

-- audit_log (read-only: agency staff see the whole agency, sub-account admins their sub-account)
CREATE POLICY audit_log_select ON public.audit_log FOR SELECT TO authenticated
  USING (app.is_agency_member(agency_id) OR (sub_account_id IS NOT NULL AND app.is_sub_account_admin(sub_account_id)));
--> statement-breakpoint

-- CRM: contacts and notes need the "contacts" module
CREATE POLICY contacts_all ON public.contacts FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'contacts')) WITH CHECK (app.has_module(sub_account_id, 'contacts'));
--> statement-breakpoint
CREATE POLICY contact_notes_all ON public.contact_notes FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'contacts')) WITH CHECK (app.has_module(sub_account_id, 'contacts'));
--> statement-breakpoint

-- Pipelines: anyone with the module can view; only managers change pipeline structure
CREATE POLICY pipelines_select ON public.pipelines FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'opportunities'));
--> statement-breakpoint
CREATE POLICY pipelines_write ON public.pipelines FOR ALL TO authenticated
  USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY pipeline_stages_select ON public.pipeline_stages FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'opportunities'));
--> statement-breakpoint
CREATE POLICY pipeline_stages_write ON public.pipeline_stages FOR ALL TO authenticated
  USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY opportunities_all ON public.opportunities FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'opportunities')) WITH CHECK (app.has_module(sub_account_id, 'opportunities'));
