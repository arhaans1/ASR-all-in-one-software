-- Hierarchy phase 5: support grants, "log in as" (impersonation) and the real actor in the audit
-- log. Platform staff lose their blanket access to tenant data: they see an agency or a client
-- account only while it has granted them access. See docs/HIERARCHY.md.

-- ── Support grants ─────────────────────────────────────────────────────────────────────
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.support_grants FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.support_grants FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.impersonation_sessions FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.support_grants ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.impersonation_sessions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.support_grants, public.impersonation_sessions FROM anon, authenticated;
--> statement-breakpoint
ALTER TABLE public.support_grants ADD CONSTRAINT support_grants_expiry_check CHECK (expires_at > created_at);
--> statement-breakpoint

-- Platform staff may see this agency (p_sub_account_id null: agency-level data) or this client
-- account: an active grant names them and covers it.
CREATE FUNCTION app.platform_access(p_agency_id uuid, p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.is_platform_admin() AND EXISTS (
    SELECT 1 FROM public.support_grants g
    WHERE g.platform_user_id = auth.uid() AND g.agency_id = p_agency_id AND g.revoked_at IS NULL AND g.expires_at > now()
      AND (g.sub_account_id IS NULL OR g.sub_account_id = p_sub_account_id));
$$;
--> statement-breakpoint
CREATE FUNCTION app.platform_sub_access(p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((SELECT app.platform_access(s.agency_id, s.id) FROM public.sub_accounts s WHERE s.id = p_sub_account_id), false);
$$;
--> statement-breakpoint

CREATE POLICY support_grants_select ON public.support_grants FOR SELECT TO authenticated USING (app.is_agency_member(agency_id) OR platform_user_id = auth.uid());
--> statement-breakpoint
CREATE POLICY impersonation_sessions_select ON public.impersonation_sessions FOR SELECT TO authenticated
  USING (impersonator_user_id = auth.uid() OR app.can_agency(agency_id, 'team.manage'));
--> statement-breakpoint

-- Agency owners and admins grant, extend and revoke. Revoking takes effect on the next request.
CREATE FUNCTION app.grant_support(p_agency_id uuid, p_platform_user_id uuid, p_sub_account_id uuid, p_hours int, p_reason text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_id uuid;
BEGIN
  IF NOT app.can_agency(p_agency_id, 'team.manage') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.platform_admins WHERE user_id = p_platform_user_id) THEN RAISE EXCEPTION 'pick someone from the platform team' USING ERRCODE = '22023'; END IF;
  IF p_sub_account_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.sub_accounts WHERE id = p_sub_account_id AND agency_id = p_agency_id) THEN RAISE EXCEPTION 'pick one of your client accounts' USING ERRCODE = '22023'; END IF;
  IF p_hours IS NULL OR p_hours < 1 OR p_hours > 720 THEN RAISE EXCEPTION 'access lasts 1 hour to 30 days' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.support_grants (agency_id, sub_account_id, platform_user_id, reason, granted_by, expires_at)
  VALUES (p_agency_id, p_sub_account_id, p_platform_user_id, nullif(left(trim(coalesce(p_reason, '')), 500), ''), auth.uid(), now() + make_interval(hours => p_hours))
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.extend_support_grant(p_grant_id uuid, p_hours int) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE g record;
BEGIN
  SELECT * INTO g FROM public.support_grants WHERE id = p_grant_id;
  IF NOT FOUND OR NOT app.can_agency(g.agency_id, 'team.manage') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF g.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'that access was revoked; grant it again' USING ERRCODE = '22023'; END IF;
  IF p_hours IS NULL OR p_hours < 1 OR p_hours > 720 THEN RAISE EXCEPTION 'access lasts 1 hour to 30 days' USING ERRCODE = '22023'; END IF;
  UPDATE public.support_grants SET expires_at = greatest(expires_at, now()) + make_interval(hours => p_hours) WHERE id = p_grant_id;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.revoke_support_grant(p_grant_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE g record;
BEGIN
  SELECT * INTO g FROM public.support_grants WHERE id = p_grant_id;
  IF NOT FOUND OR NOT app.can_agency(g.agency_id, 'team.manage') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  UPDATE public.support_grants SET revoked_at = coalesce(revoked_at, now()), revoked_by = coalesce(revoked_by, auth.uid()) WHERE id = p_grant_id;
END; $$;
--> statement-breakpoint
-- The platform team, for the agency's grant form.
CREATE FUNCTION app.list_platform_staff(p_agency_id uuid) RETURNS TABLE (user_id uuid, name text, email text, role text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.can_agency(p_agency_id, 'team.manage') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  RETURN QUERY SELECT a.user_id, coalesce(p.full_name, p.email), p.email, a.role FROM public.platform_admins a JOIN public.profiles p ON p.id = a.user_id ORDER BY 2;
END; $$;
--> statement-breakpoint
-- Platform staff: where they currently have access.
CREATE FUNCTION app.my_support_grants() RETURNS TABLE (id uuid, agency_id uuid, agency_name text, sub_account_id uuid, sub_account_name text, reason text, expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT g.id, g.agency_id, a.name, g.sub_account_id, s.name, g.reason, g.expires_at
  FROM public.support_grants g JOIN public.agencies a ON a.id = g.agency_id LEFT JOIN public.sub_accounts s ON s.id = g.sub_account_id
  WHERE g.platform_user_id = auth.uid() AND g.revoked_at IS NULL AND g.expires_at > now() ORDER BY g.expires_at;
$$;
--> statement-breakpoint
-- Platform console: every agency with its size (metadata, not tenant data).
CREATE FUNCTION app.platform_agencies() RETURNS TABLE (id uuid, name text, slug text, plan text, created_at timestamptz, sub_accounts int, members int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.is_platform_admin() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  RETURN QUERY SELECT a.id, a.name, a.slug, a.plan, a.created_at,
    (SELECT count(*)::int FROM public.sub_accounts s WHERE s.agency_id = a.id),
    (SELECT count(*)::int FROM public.agency_members m WHERE m.agency_id = a.id)
  FROM public.agencies a ORDER BY a.name;
END; $$;
--> statement-breakpoint

-- ── Platform staff: from blanket access to grants ──────────────────────────────────────
CREATE OR REPLACE FUNCTION app.is_agency_member(p_agency_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.platform_access(p_agency_id, NULL) OR EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.agency_id = p_agency_id AND m.user_id = auth.uid() AND m.sub_account_id IS NULL AND m.status = 'active'
  );
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.is_agency_owner(p_agency_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.platform_access(p_agency_id, NULL) OR app.can_agency(p_agency_id, 'billing.manage');
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.can_access_sub_account(p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.sub_accounts s
    WHERE s.id = p_sub_account_id AND app.is_agency_member(s.agency_id)
  ) OR app.is_sub_account_member(p_sub_account_id) OR app.platform_sub_access(p_sub_account_id);
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.can_manage_sub_account(p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.platform_sub_access(p_sub_account_id) OR app.can(p_sub_account_id, 'settings.edit');
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.has_module(p_sub_account_id uuid, p_module text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT (app.platform_sub_access(p_sub_account_id) AND app.key_features_enabled(p_sub_account_id, p_module || '.view', p_module)) OR app.can(p_sub_account_id, p_module || '.view');
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.scope_allows(p_sub_account_id uuid, p_users uuid[]) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN app.platform_sub_access(p_sub_account_id) THEN true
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
CREATE OR REPLACE FUNCTION app.contact_in_scope(p_sub_account_id uuid, p_contact_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN app.data_scope(p_sub_account_id) = 'all' OR app.platform_sub_access(p_sub_account_id) THEN true
    ELSE app.scope_allows(p_sub_account_id, app.contact_users(p_contact_id)) END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.record_in_scope(p_sub_account_id uuid, p_owner_user_id uuid, p_contact_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN app.data_scope(p_sub_account_id) = 'all' OR app.platform_sub_access(p_sub_account_id) THEN true
    ELSE app.scope_allows(p_sub_account_id, array_append(coalesce(app.contact_users(p_contact_id), '{}'::uuid[]), p_owner_user_id)) END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.get_agency_meta_credentials(p_agency_id uuid) RETURNS TABLE(encrypted_token text, encrypted_app_secret text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.is_agency_member(p_agency_id) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT c.encrypted_token, c.encrypted_app_secret FROM public.meta_connections c WHERE c.agency_id = p_agency_id;
END;
$$;
--> statement-breakpoint
ALTER POLICY meta_connections_select ON public.meta_connections USING (app.is_agency_member(agency_id));
--> statement-breakpoint
ALTER POLICY meta_connections_write ON public.meta_connections USING (app.is_agency_owner(agency_id)) WITH CHECK (app.is_agency_owner(agency_id));
--> statement-breakpoint
ALTER POLICY team_chat_select ON public.team_chat_messages USING (app.is_agency_member(agency_id));
--> statement-breakpoint
ALTER POLICY team_notes_all ON public.team_notes USING (app.is_agency_member(agency_id)) WITH CHECK (app.is_agency_member(agency_id));
--> statement-breakpoint
ALTER POLICY team_tasks_select ON public.team_tasks
  USING ((app.is_agency_member(agency_id) AND ((board_user_id = (SELECT auth.uid())) OR app.is_agency_owner(agency_id))));
--> statement-breakpoint
ALTER POLICY teams_select ON public.teams USING (app.can(sub_account_id, 'users.view') OR app.platform_sub_access(sub_account_id));
--> statement-breakpoint
ALTER POLICY teams_write ON public.teams USING (app.can(sub_account_id, 'users.manage_users') OR app.platform_sub_access(sub_account_id))
  WITH CHECK (app.can(sub_account_id, 'users.manage_users') OR app.platform_sub_access(sub_account_id));
--> statement-breakpoint
ALTER POLICY team_members_select ON public.team_members USING (app.can(sub_account_id, 'users.view') OR user_id = auth.uid() OR app.platform_sub_access(sub_account_id));
--> statement-breakpoint
ALTER POLICY team_members_write ON public.team_members USING (app.can(sub_account_id, 'users.manage_users') OR app.platform_sub_access(sub_account_id))
  WITH CHECK (app.can(sub_account_id, 'users.manage_users') OR app.platform_sub_access(sub_account_id));
--> statement-breakpoint
ALTER POLICY contact_assignees_write ON public.contact_assignees
  USING ((app.can(sub_account_id, 'contacts.edit') OR app.platform_sub_access(sub_account_id)) AND app.contact_in_scope(sub_account_id, contact_id))
  WITH CHECK ((app.can(sub_account_id, 'contacts.edit') OR app.platform_sub_access(sub_account_id)) AND app.contact_in_scope(sub_account_id, contact_id));
--> statement-breakpoint
-- Agency names and the platform's own settings for an agency stay visible to platform staff
-- (needed to run the platform); a granted client account is readable by its grantee.
ALTER POLICY agencies_select ON public.agencies USING (app.is_agency_member(id) OR app.has_sub_account_in_agency(id) OR app.is_platform_admin());
--> statement-breakpoint
ALTER POLICY sub_accounts_select ON public.sub_accounts USING (app.is_agency_member(agency_id) OR app.is_sub_account_member(id) OR app.platform_sub_access(id));
--> statement-breakpoint
ALTER POLICY agency_feature_overrides_select ON public.agency_feature_overrides USING (app.is_agency_member(agency_id) OR app.is_platform_admin());
--> statement-breakpoint
-- Running the platform: create an agency and invite its owner, and see its plan usage (counts only).
ALTER POLICY invitations_insert ON public.invitations
  WITH CHECK (
    invited_by = (SELECT auth.uid()) AND (
      (sub_account_id IS NULL AND app.is_agency_owner(agency_id))
      OR (sub_account_id IS NULL AND agency_role = 'owner' AND app.is_platform_admin())
      OR (sub_account_id IS NOT NULL AND app.can_manage_sub_account(sub_account_id))
    )
  );
--> statement-breakpoint
ALTER POLICY invitations_select ON public.invitations
  USING (
    (sub_account_id IS NULL AND app.is_agency_member(agency_id))
    OR (sub_account_id IS NULL AND agency_role = 'owner' AND invited_by = (SELECT auth.uid()) AND app.is_platform_admin())
    OR (sub_account_id IS NOT NULL AND app.can_manage_sub_account(sub_account_id))
  );
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.agency_usage(p_agency_id uuid, p_since timestamptz) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE result jsonb;
BEGIN
  IF NOT (app.is_agency_member(p_agency_id) OR app.has_sub_account_in_agency(p_agency_id) OR app.is_platform_admin()) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT jsonb_build_object(
    'plan', (SELECT plan FROM public.agencies WHERE id = p_agency_id),
    'sub_accounts', (SELECT count(*) FROM public.sub_accounts WHERE agency_id = p_agency_id),
    'contacts', (SELECT count(*) FROM public.contacts WHERE agency_id = p_agency_id),
    'seats', (SELECT count(*) FROM (
                SELECT user_id FROM public.agency_members WHERE agency_id = p_agency_id
                UNION SELECT user_id FROM public.sub_account_members WHERE agency_id = p_agency_id) u),
    'pending_invites', (SELECT count(*) FROM public.invitations
                        WHERE agency_id = p_agency_id AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()),
    'metered', coalesce((SELECT jsonb_object_agg(meter, total) FROM (
                SELECT meter, sum(quantity) AS total FROM public.usage_events
                WHERE agency_id = p_agency_id AND occurred_at >= p_since GROUP BY meter) m), '{}'::jsonb)
  ) INTO result;
  RETURN result;
END;
$$;
--> statement-breakpoint

-- ── Log in as ──────────────────────────────────────────────────────────────────────────
-- The impersonator for this request: claims carry the session id ("imp"), and it counts only
-- while that session is live, belongs to this target, and the impersonator may still do it.
CREATE FUNCTION app.impersonator_id() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.impersonator_user_id FROM public.impersonation_sessions s
  WHERE s.id = (CASE WHEN coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'imp', '') ~ '^[0-9a-f-]{36}$'
                     THEN (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'imp')::uuid END)
    AND s.target_user_id = auth.uid() AND s.ended_at IS NULL AND s.expires_at > now();
$$;
--> statement-breakpoint
-- Called by the server at the start of every impersonated request: no live session, no request.
CREATE FUNCTION app.assert_impersonation() RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF app.impersonator_id() IS NULL THEN RAISE EXCEPTION 'that "log in as" session has ended' USING ERRCODE = '42501'; END IF;
END; $$;
--> statement-breakpoint
-- Start: needs users.impersonate in the client account (a super-admin-only key the platform owner
-- switches on per agency), and the target must be on that account's team and rank below you.
CREATE FUNCTION app.start_impersonation(p_sub_account_id uuid, p_target_user_id uuid, p_reason text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid; v_target_rank int; v_id uuid;
BEGIN
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account_id;
  IF v_agency IS NULL OR NOT app.can(p_sub_account_id, 'users.impersonate') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p_target_user_id = auth.uid() OR EXISTS (SELECT 1 FROM public.platform_admins WHERE user_id = p_target_user_id) THEN
    RAISE EXCEPTION 'you can''t log in as this person' USING ERRCODE = '42501';
  END IF;
  SELECT max(r.rank) INTO v_target_rank FROM public.memberships m JOIN public.roles r ON r.id = m.role_id
  WHERE m.user_id = p_target_user_id AND m.agency_id = v_agency AND m.status = 'active' AND (m.sub_account_id = p_sub_account_id OR m.sub_account_id IS NULL);
  IF v_target_rank IS NULL OR NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.user_id = p_target_user_id AND m.sub_account_id = p_sub_account_id AND m.status = 'active') THEN
    RAISE EXCEPTION 'they''re not on this account''s team' USING ERRCODE = '22023';
  END IF;
  IF v_target_rank >= app.actor_rank(v_agency, p_sub_account_id) THEN RAISE EXCEPTION 'you can only log in as someone below your role' USING ERRCODE = '42501'; END IF;
  -- One live session per person.
  UPDATE public.impersonation_sessions SET ended_at = now(), ended_reason = 'replaced' WHERE impersonator_user_id = auth.uid() AND ended_at IS NULL;
  INSERT INTO public.impersonation_sessions (agency_id, sub_account_id, impersonator_user_id, target_user_id, reason, expires_at)
  VALUES (v_agency, p_sub_account_id, auth.uid(), p_target_user_id, nullif(left(trim(coalesce(p_reason, '')), 500), ''), now() + interval '1 hour')
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- Each request (as the real person): who they're viewing as, if the session is still live and they
-- still hold the permission. Otherwise the session ends.
CREATE FUNCTION app.resolve_impersonation(p_session_id uuid)
RETURNS TABLE (target_user_id uuid, target_name text, target_email text, sub_account_id uuid, expires_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record;
BEGIN
  SELECT * INTO s FROM public.impersonation_sessions x WHERE x.id = p_session_id AND x.impersonator_user_id = auth.uid() AND x.ended_at IS NULL;
  IF NOT FOUND THEN RETURN; END IF;
  IF s.expires_at <= now() OR NOT app.can(s.sub_account_id, 'users.impersonate') THEN
    UPDATE public.impersonation_sessions SET ended_at = now(), ended_reason = CASE WHEN s.expires_at <= now() THEN 'expired' ELSE 'permission removed' END WHERE id = s.id;
    RETURN;
  END IF;
  RETURN QUERY SELECT s.target_user_id, coalesce(p.full_name, p.email), p.email, s.sub_account_id, s.expires_at FROM public.profiles p WHERE p.id = s.target_user_id;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.end_impersonation(p_session_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_sub uuid;
BEGIN
  UPDATE public.impersonation_sessions SET ended_at = now(), ended_reason = 'exit'
  WHERE id = p_session_id AND impersonator_user_id = auth.uid() AND ended_at IS NULL
  RETURNING sub_account_id INTO v_sub;
  RETURN v_sub;
END; $$;
--> statement-breakpoint

-- ── The audit log records the real actor ───────────────────────────────────────────────
CREATE OR REPLACE FUNCTION app.audit_row() RETURNS trigger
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

  INSERT INTO public.audit_log (agency_id, sub_account_id, actor_user_id, impersonator_user_id, action, entity_type, entity_id, metadata)
  VALUES (v_agency, v_sub, auth.uid(), app.impersonator_id(), lower(TG_OP), TG_TABLE_NAME,
          COALESCE(r ->> 'id', r ->> 'user_id')::uuid, v_meta);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE INDEX audit_log_impersonator_idx ON public.audit_log (impersonator_user_id) WHERE impersonator_user_id IS NOT NULL;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.platform_access(uuid, uuid), app.platform_sub_access(uuid), app.grant_support(uuid, uuid, uuid, int, text), app.extend_support_grant(uuid, int),
  app.revoke_support_grant(uuid), app.list_platform_staff(uuid), app.my_support_grants(), app.platform_agencies(), app.impersonator_id(), app.assert_impersonation(),
  app.start_impersonation(uuid, uuid, text), app.resolve_impersonation(uuid), app.end_impersonation(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.platform_access(uuid, uuid), app.platform_sub_access(uuid), app.grant_support(uuid, uuid, uuid, int, text), app.extend_support_grant(uuid, int),
  app.revoke_support_grant(uuid), app.list_platform_staff(uuid), app.my_support_grants(), app.platform_agencies(), app.impersonator_id(), app.assert_impersonation(),
  app.start_impersonation(uuid, uuid, text), app.resolve_impersonation(uuid), app.end_impersonation(uuid) TO authenticated;
