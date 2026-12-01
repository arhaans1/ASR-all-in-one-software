-- YouTube connections: admins connect, replace and remove; nobody reads the encrypted tokens back
-- through the API (the app gets them through app.get_youtube_connection on the server).
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.youtube_connections FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.youtube_connections FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.youtube_connections ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.youtube_connections FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT (id, agency_id, sub_account_id, channel_id, channel_title, last_error, connected_by, created_at, updated_at), INSERT, UPDATE, DELETE ON public.youtube_connections TO authenticated;
--> statement-breakpoint
CREATE POLICY youtube_connections_select ON public.youtube_connections FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'webinars'));
--> statement-breakpoint
CREATE POLICY youtube_connections_write ON public.youtube_connections FOR ALL TO authenticated
  USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
-- The encrypted tokens, for admins running a live webinar (the app decrypts them on the server).
CREATE FUNCTION app.get_youtube_connection(p_sub_account_id uuid)
RETURNS TABLE (id uuid, encrypted_refresh_token text, encrypted_access_token text, access_expires_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.can_manage_sub_account(p_sub_account_id) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT c.id, c.encrypted_refresh_token, c.encrypted_access_token, c.access_expires_at FROM public.youtube_connections c WHERE c.sub_account_id = p_sub_account_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_youtube_connection(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_youtube_connection(uuid) TO authenticated;
