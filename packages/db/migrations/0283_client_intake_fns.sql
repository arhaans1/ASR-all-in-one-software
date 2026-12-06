-- Client onboarding intake (docs/PROJECTS.md "Onboarding intake"): the client's answers in client_intake, and the logins they
-- share (domain registrar, payment gateway) sealed with APP_ENCRYPTION_KEY in client_intake_secrets. Clients can save a
-- login but never read it back: only agency staff with onboarding.view_secrets (agency owners and admins) can.

-- ── Catalog: who may read shared logins ───────────────────────────────────────────────────────────────────────────
-- An agency-level key: client-side roles can never hold it, and app.can() still answers it per client account.
INSERT INTO public.permissions (key, module, level, label, is_sensitive, superadmin_only) VALUES
  ('onboarding.view_secrets', 'onboarding', 'agency', 'See logins clients share in onboarding', true, false)
ON CONFLICT (key) DO UPDATE SET module = excluded.module, level = excluded.level, label = excluded.label, is_sensitive = excluded.is_sensitive, superadmin_only = excluded.superadmin_only;
--> statement-breakpoint
INSERT INTO public.role_permissions (role_id, permission_key)
SELECT r.id, g.permission_key FROM (VALUES
  ('agency_owner', 'onboarding.view_secrets'), ('agency_admin', 'onboarding.view_secrets')
) AS g(role_key, permission_key) JOIN public.roles r ON r.key = g.role_key AND r.is_system AND r.agency_id IS NULL
ON CONFLICT DO NOTHING;
--> statement-breakpoint

-- ── Answers ───────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.client_intake FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.client_intake FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.client_intake ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.client_intake FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.client_intake TO authenticated;
--> statement-breakpoint
-- The client (onboarding) and the team (projects) read it; the client fills it in, the team can correct it.
CREATE POLICY client_intake_select ON public.client_intake FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'onboarding') OR app.has_module(sub_account_id, 'projects'));
--> statement-breakpoint
CREATE POLICY client_intake_insert ON public.client_intake FOR INSERT TO authenticated
  WITH CHECK ((app.has_module(sub_account_id, 'onboarding') OR app.can(sub_account_id, 'projects.edit')) AND updated_by = (SELECT auth.uid()));
--> statement-breakpoint
CREATE POLICY client_intake_update ON public.client_intake FOR UPDATE TO authenticated
  USING (app.has_module(sub_account_id, 'onboarding') OR app.can(sub_account_id, 'projects.edit'))
  WITH CHECK ((app.has_module(sub_account_id, 'onboarding') OR app.can(sub_account_id, 'projects.edit')) AND updated_by = (SELECT auth.uid()));
--> statement-breakpoint
CREATE POLICY client_intake_delete ON public.client_intake FOR DELETE TO authenticated
  USING (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint

-- ── Shared logins ─────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.client_intake_secrets FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
-- The audit log records which columns changed, never their values.
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.client_intake_secrets FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.client_intake_secrets ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.client_intake_secrets FROM anon, authenticated;
--> statement-breakpoint
-- Reading only, and only with onboarding.view_secrets. Writes go through app.save_intake_secret.
GRANT SELECT ON public.client_intake_secrets TO authenticated;
--> statement-breakpoint
CREATE POLICY client_intake_secrets_select ON public.client_intake_secrets FOR SELECT TO authenticated
  USING (app.can(sub_account_id, 'onboarding.view_secrets'));
--> statement-breakpoint

-- Saves (or, with an empty value, removes) one sealed login. Anyone who can fill in the intake can save one; the value
-- is sealed by the app before it gets here and isn't returned.
CREATE FUNCTION app.save_intake_secret(p_sub_account_id uuid, p_kind text, p_sealed text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid;
BEGIN
  IF NOT (app.has_module(p_sub_account_id, 'onboarding') OR app.can(p_sub_account_id, 'projects.edit')) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('domain_login', 'domain_password', 'gateway_login', 'gateway_password', 'gateway_key_secret') THEN
    RAISE EXCEPTION 'unknown kind' USING ERRCODE = '22023';
  END IF;
  IF coalesce(p_sealed, '') = '' THEN
    DELETE FROM public.client_intake_secrets WHERE sub_account_id = p_sub_account_id AND kind = p_kind;
    RETURN;
  END IF;
  IF p_sealed !~ '^v1\.' OR length(p_sealed) > 4000 THEN RAISE EXCEPTION 'not sealed' USING ERRCODE = '22023'; END IF;
  SELECT s.agency_id INTO v_agency FROM public.sub_accounts s WHERE s.id = p_sub_account_id;
  INSERT INTO public.client_intake_secrets (agency_id, sub_account_id, kind, encrypted_value, updated_by)
  VALUES (v_agency, p_sub_account_id, p_kind, p_sealed, auth.uid())
  ON CONFLICT ON CONSTRAINT client_intake_secrets_kind_key DO UPDATE SET encrypted_value = excluded.encrypted_value, updated_by = excluded.updated_by;
END $$;
--> statement-breakpoint

-- Which logins are saved and when (never the values), so the form can show "saved" to the client and the team.
CREATE FUNCTION app.intake_secrets_saved(p_sub_account_id uuid) RETURNS TABLE (kind text, updated_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT (app.has_module(p_sub_account_id, 'onboarding') OR app.has_module(p_sub_account_id, 'projects')) THEN RETURN; END IF;
  RETURN QUERY SELECT s.kind, s.updated_at FROM public.client_intake_secrets s WHERE s.sub_account_id = p_sub_account_id ORDER BY s.kind;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.save_intake_secret(uuid, text, text), app.intake_secrets_saved(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.save_intake_secret(uuid, text, text), app.intake_secrets_saved(uuid) TO authenticated;
