-- Meta Ads (read-only reporting through the Marketing API; nothing is ever written to Meta).

-- Agency connection: agency owners save it; members see that it exists (not the token).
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

-- Ad account links: the account's admins (and the agency) set them; anyone with the Meta Ads module
-- sees them. A client's own token is write-only through the API.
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
REVOKE ALL ON public.meta_ad_links FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT (id, agency_id, sub_account_id, ad_account_id, account_name, result_type, result_events, campaign_filter, token_hint, created_by, created_at, updated_at),
  INSERT, UPDATE, DELETE ON public.meta_ad_links TO authenticated;
--> statement-breakpoint

-- The token behind an account's ad results, for people allowed to see them: the client's own if
-- they saved one, else their agency's. The app decrypts it on the server; it never reaches the browser.
CREATE FUNCTION app.get_meta_credentials(p_sub_account_id uuid)
RETURNS TABLE (encrypted_token text, encrypted_app_secret text, source text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.has_module(p_sub_account_id, 'meta_ads') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT l.encrypted_token, NULL::text, 'client'::text
    FROM public.meta_ad_links l WHERE l.sub_account_id = p_sub_account_id AND l.encrypted_token IS NOT NULL
    UNION ALL
    SELECT c.encrypted_token, c.encrypted_app_secret, 'agency'::text
    FROM public.meta_connections c JOIN public.sub_accounts s ON s.agency_id = c.agency_id
    WHERE s.id = p_sub_account_id
      AND NOT EXISTS (SELECT 1 FROM public.meta_ad_links l WHERE l.sub_account_id = p_sub_account_id AND l.encrypted_token IS NOT NULL)
    LIMIT 1;
END;
$$;
--> statement-breakpoint
-- The agency's token, for its members linking clients' ad accounts on the agency page.
CREATE FUNCTION app.get_agency_meta_credentials(p_agency_id uuid)
RETURNS TABLE (encrypted_token text, encrypted_app_secret text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT (app.is_agency_member(p_agency_id) OR app.is_platform_admin()) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT c.encrypted_token, c.encrypted_app_secret FROM public.meta_connections c WHERE c.agency_id = p_agency_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_meta_credentials(uuid), app.get_agency_meta_credentials(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_meta_credentials(uuid), app.get_agency_meta_credentials(uuid) TO authenticated;
