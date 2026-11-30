-- MCP access keys.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.api_tokens
FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
-- Not on every use (last_used_at): only creation, renaming, revoking and deletion.
CREATE TRIGGER audit AFTER INSERT OR DELETE OR UPDATE OF name, revoked_at ON public.api_tokens
FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.api_tokens ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Managers of the client account see and revoke its keys; you can only create keys for yourself.
CREATE POLICY api_tokens_select ON public.api_tokens FOR SELECT TO authenticated
  USING (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY api_tokens_insert ON public.api_tokens FOR INSERT TO authenticated
  WITH CHECK (app.can_manage_sub_account(sub_account_id) AND user_id = auth.uid());
--> statement-breakpoint
CREATE POLICY api_tokens_update ON public.api_tokens FOR UPDATE TO authenticated
  USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY api_tokens_delete ON public.api_tokens FOR DELETE TO authenticated
  USING (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
REVOKE ALL ON public.api_tokens FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT (id, agency_id, sub_account_id, user_id, name, last_used_at, revoked_at, created_at, updated_at),
  INSERT, DELETE ON public.api_tokens TO authenticated;
--> statement-breakpoint
GRANT UPDATE (revoked_at, name, updated_at) ON public.api_tokens TO authenticated;
--> statement-breakpoint

-- Looks up a key by its hash (called as anon by the MCP endpoint). Returns nothing for unknown
-- or revoked keys, or if the key's owner can no longer build pages in that client account.
CREATE FUNCTION app.resolve_api_token(p_token_hash text)
RETURNS TABLE (token_id uuid, user_id uuid, agency_id uuid, sub_account_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record;
BEGIN
  SELECT t.id, t.user_id, t.agency_id, t.sub_account_id INTO r
  FROM public.api_tokens t
  WHERE t.token_hash = p_token_hash AND t.revoked_at IS NULL;
  IF NOT FOUND THEN RETURN; END IF;

  -- Check the owner's current access as that user.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', r.user_id, 'role', 'authenticated')::text, true);
  IF NOT app.has_module(r.sub_account_id, 'funnels') THEN
    PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
    RETURN;
  END IF;
  PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);

  UPDATE public.api_tokens SET last_used_at = now()
  WHERE id = r.id AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute');
  RETURN QUERY SELECT r.id, r.user_id, r.agency_id, r.sub_account_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.resolve_api_token(text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.resolve_api_token(text) TO anon;
