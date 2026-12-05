-- Meta Ads launcher (docs/META_ADS.md "Launcher"): campaigns made from the app, created PAUSED in the client's ad account
-- through the Marketing API with the account's own Meta token (or the agency's), as the signed-in person.

-- ── Catalog: who may create and activate campaigns ───────────────────────────────────────────────────────────────
INSERT INTO public.permissions (key, module, level, label, is_sensitive, superadmin_only) VALUES
  ('meta_ads.launch', 'meta_ads', 'sub_account', 'Create and activate Meta ad campaigns', true, false)
ON CONFLICT (key) DO UPDATE SET module = excluded.module, level = excluded.level, label = excluded.label, is_sensitive = excluded.is_sensitive, superadmin_only = excluded.superadmin_only;
--> statement-breakpoint
INSERT INTO public.role_permissions (role_id, permission_key)
SELECT r.id, g.permission_key FROM (VALUES
  ('agency_owner', 'meta_ads.launch'), ('agency_admin', 'meta_ads.launch'), ('agency_manager', 'meta_ads.launch'),
  ('sub_owner', 'meta_ads.launch'), ('sub_admin', 'meta_ads.launch')
) AS g(role_key, permission_key) JOIN public.roles r ON r.key = g.role_key AND r.is_system AND r.agency_id IS NULL
ON CONFLICT DO NOTHING;
--> statement-breakpoint

-- ── Launch records ───────────────────────────────────────────────────────────────────────────────────────────────
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.meta_ad_launches FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OF status, payload, campaign_id, adset_id, creative_id, ad_id, error OR DELETE ON public.meta_ad_launches FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.meta_ad_launches ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.meta_ad_launches FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.meta_ad_launches TO authenticated;
--> statement-breakpoint
CREATE POLICY meta_ad_launches_select ON public.meta_ad_launches FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'meta_ads'));
--> statement-breakpoint
CREATE POLICY meta_ad_launches_insert ON public.meta_ad_launches FOR INSERT TO authenticated WITH CHECK (app.can(sub_account_id, 'meta_ads.launch'));
--> statement-breakpoint
CREATE POLICY meta_ad_launches_update ON public.meta_ad_launches FOR UPDATE TO authenticated
  USING (app.can(sub_account_id, 'meta_ads.launch')) WITH CHECK (app.can(sub_account_id, 'meta_ads.launch'));
--> statement-breakpoint
-- Only drafts (nothing created in Meta yet) can be deleted: a launched campaign keeps its record.
CREATE POLICY meta_ad_launches_delete ON public.meta_ad_launches FOR DELETE TO authenticated
  USING (app.can(sub_account_id, 'meta_ads.launch') AND campaign_id IS NULL);
--> statement-breakpoint

-- ── Connection: Facebook Login for Business ─────────────────────────────────────────────────────────────────────
-- The Page / Instagram identity and how the token was made are readable; the token and the Facebook user are not.
GRANT SELECT (token_source, token_expires_at, page_id, page_name, instagram_user_id, instagram_username) ON public.meta_ad_links TO authenticated;
--> statement-breakpoint

-- Meta's data deletion / deauthorize callbacks (docs/SOCIAL.md "Data deletion") also clear the ad-account token that
-- this Facebook user connected with Facebook Login (the link and its launch records stay; the token is removed).
CREATE OR REPLACE FUNCTION app.social_meta_user_disconnect(p_user_id text) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE n int; m int;
BEGIN
  IF p_user_id IS NULL OR p_user_id !~ '^[0-9]{1,40}$' THEN RETURN 0; END IF;
  DELETE FROM public.social_accounts WHERE meta_user_id = p_user_id;
  GET DIAGNOSTICS n = ROW_COUNT;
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
--> statement-breakpoint

-- The launcher's creatives come from the media library, so Meta Ads opens it too.
CREATE OR REPLACE FUNCTION app.media_can(p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p_sub_account_id IS NOT NULL AND (
    app.has_module(p_sub_account_id, 'project_studio') OR app.has_module(p_sub_account_id, 'funnels')
    OR app.has_module(p_sub_account_id, 'conversations') OR app.has_module(p_sub_account_id, 'automations')
    OR app.has_module(p_sub_account_id, 'social') OR app.has_module(p_sub_account_id, 'meta_ads'));
$$;
