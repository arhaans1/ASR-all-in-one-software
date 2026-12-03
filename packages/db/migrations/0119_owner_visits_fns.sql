-- Platform owner visits (Arhaan's decision; docs/HIERARCHY.md): the platform owner can open any
-- agency or client account at any time, without the agency granting support access. A visit is a
-- support_grants row of kind 'owner_visit', so every existing check (app.platform_access and the
-- helpers built on it) works unchanged. Its insert is written to the audit log with the owner as
-- the actor, in that agency's Activity, and changes made during the visit carry the owner as the
-- actor too. Other platform staff still need a grant. A visit lasts 4 hours; opening again starts a
-- new, separately logged visit.

CREATE FUNCTION app.owner_open(p_agency_id uuid, p_sub_account_id uuid, p_reason text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_id uuid;
BEGIN
  IF NOT app.is_platform_owner() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.agencies WHERE id = p_agency_id) THEN RAISE EXCEPTION 'that agency doesn''t exist' USING ERRCODE = '22023'; END IF;
  IF p_sub_account_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.sub_accounts WHERE id = p_sub_account_id AND agency_id = p_agency_id) THEN
    RAISE EXCEPTION 'that client account isn''t in this agency' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.support_grants (agency_id, sub_account_id, platform_user_id, reason, granted_by, expires_at, kind)
  VALUES (p_agency_id, p_sub_account_id, auth.uid(), coalesce(nullif(left(trim(coalesce(p_reason, '')), 500), ''), 'Platform owner visit'), auth.uid(),
    now() + interval '4 hours', 'owner_visit')
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- The owner ends one of their own visits early.
CREATE FUNCTION app.owner_close(p_grant_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.support_grants SET revoked_at = now(), revoked_by = auth.uid()
  WHERE id = p_grant_id AND platform_user_id = auth.uid() AND kind = 'owner_visit' AND revoked_at IS NULL;
END; $$;
--> statement-breakpoint
-- A client account's admins see owner visits to their own account, so its Activity can name them.
-- (The agency's own grants stay visible to the agency only.)
ALTER POLICY support_grants_select ON public.support_grants
  USING (app.is_agency_member(agency_id) OR platform_user_id = auth.uid()
    OR (kind = 'owner_visit' AND sub_account_id IS NOT NULL AND app.can_manage_sub_account(sub_account_id)));
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.owner_open(uuid, uuid, text), app.owner_close(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.owner_open(uuid, uuid, text), app.owner_close(uuid) TO authenticated;
