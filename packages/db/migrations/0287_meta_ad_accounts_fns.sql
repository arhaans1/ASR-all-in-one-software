-- Several Meta ad accounts per client account (docs/META_ADS.md "Several ad accounts"). Each linked ad account is a row
-- here with its own result settings and ad identity, read with the agency's connection or the client's own
-- (meta_ad_links keeps the client's own token, one per client account).
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.meta_ad_accounts FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.meta_ad_accounts FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.meta_ad_accounts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY meta_ad_accounts_select ON public.meta_ad_accounts FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'meta_ads'));
--> statement-breakpoint
CREATE POLICY meta_ad_accounts_write ON public.meta_ad_accounts FOR ALL TO authenticated
  USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
REVOKE ALL ON public.meta_ad_accounts FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.meta_ad_accounts TO authenticated;
--> statement-breakpoint

-- The existing single links, copied without loss: the ad account, its result settings and its ad identity. A link
-- made with the client's own token is a 'client' account; the others use the agency's connection.
INSERT INTO public.meta_ad_accounts (agency_id, sub_account_id, ad_account_id, account_name, source, result_type, result_events, campaign_filter,
  page_id, page_name, instagram_user_id, instagram_username, position, created_by, created_at)
SELECT l.agency_id, l.sub_account_id, l.ad_account_id, l.account_name, CASE WHEN l.encrypted_token IS NOT NULL THEN 'client' ELSE 'agency' END,
  l.result_type, l.result_events, l.campaign_filter, l.page_id, l.page_name, l.instagram_user_id, l.instagram_username, 0, l.created_by, l.created_at
FROM public.meta_ad_links l
WHERE l.ad_account_id IS NOT NULL
ON CONFLICT (sub_account_id, ad_account_id) DO NOTHING;
--> statement-breakpoint

-- The token for one linked ad account: the client's own ('client') or the agency's ('agency'), for people with the
-- Meta Ads module. token_source tells a Facebook Login token (proven with our app's secret) from a pasted one.
CREATE FUNCTION app.get_meta_account_credentials(p_sub_account_id uuid, p_source text)
RETURNS TABLE (encrypted_token text, encrypted_app_secret text, token_source text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.has_module(p_sub_account_id, 'meta_ads') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_source = 'client' THEN
    RETURN QUERY SELECT l.encrypted_token, NULL::text, l.token_source
      FROM public.meta_ad_links l WHERE l.sub_account_id = p_sub_account_id AND l.encrypted_token IS NOT NULL;
  ELSIF p_source = 'agency' THEN
    RETURN QUERY SELECT c.encrypted_token, c.encrypted_app_secret, NULL::text
      FROM public.meta_connections c JOIN public.sub_accounts s ON s.agency_id = c.agency_id
      WHERE s.id = p_sub_account_id;
  END IF;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_meta_account_credentials(uuid, text) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_meta_account_credentials(uuid, text) TO authenticated;
--> statement-breakpoint

-- Meta's data deletion / deauthorize callbacks: also unlink the ad accounts that were read with that person's
-- Facebook Login token (the launch records stay).
CREATE OR REPLACE FUNCTION app.social_meta_user_disconnect(p_user_id text) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE n int; m int;
BEGIN
  IF p_user_id IS NULL OR p_user_id !~ '^[0-9]{1,40}$' THEN RETURN 0; END IF;
  DELETE FROM public.social_accounts WHERE meta_user_id = p_user_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  DELETE FROM public.meta_ad_accounts a USING public.meta_ad_links l
   WHERE a.sub_account_id = l.sub_account_id AND a.source = 'client' AND l.meta_user_id = p_user_id;
  UPDATE public.meta_ad_links
     SET encrypted_token = NULL, token_hint = NULL, token_source = NULL, token_expires_at = NULL, meta_user_id = NULL,
         ad_account_id = NULL, account_name = NULL, page_id = NULL, page_name = NULL, instagram_user_id = NULL, instagram_username = NULL
   WHERE meta_user_id = p_user_id;
  GET DIAGNOSTICS m = ROW_COUNT;
  RETURN n + m;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.social_meta_user_disconnect(text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.social_meta_user_disconnect(text) TO app_service;
