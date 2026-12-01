-- Meta connection: agency owners save it; members see that it exists (not the token).
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.meta_connections FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.meta_connections FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.meta_connections ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.meta_connections FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT (agency_id, token_hint, created_by, created_at, updated_at), INSERT, UPDATE, DELETE ON public.meta_connections TO authenticated;
--> statement-breakpoint
CREATE POLICY meta_connections_select ON public.meta_connections FOR SELECT TO authenticated
  USING (app.is_agency_member(agency_id) OR app.is_platform_admin());
--> statement-breakpoint
CREATE POLICY meta_connections_write ON public.meta_connections FOR ALL TO authenticated
  USING (app.is_agency_owner(agency_id) OR app.is_platform_admin()) WITH CHECK (app.is_agency_owner(agency_id) OR app.is_platform_admin());
--> statement-breakpoint

-- Ad account links: managers set them; anyone with the Meta Ads module sees them.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.meta_ad_links FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.meta_ad_links FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.meta_ad_links ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY meta_ad_links_select ON public.meta_ad_links FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'meta_ads'));
--> statement-breakpoint
CREATE POLICY meta_ad_links_write ON public.meta_ad_links FOR ALL TO authenticated
  USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint

-- The encrypted token of the account's agency, for people allowed to see its ad results.
-- The app decrypts it on the server; it never reaches the browser.
CREATE FUNCTION app.get_meta_credentials(p_sub_account_id uuid)
RETURNS TABLE (encrypted_token text, encrypted_app_secret text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.has_module(p_sub_account_id, 'meta_ads') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT c.encrypted_token, c.encrypted_app_secret
    FROM public.meta_connections c JOIN public.sub_accounts s ON s.agency_id = c.agency_id
    WHERE s.id = p_sub_account_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_meta_credentials(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_meta_credentials(uuid) TO authenticated;
