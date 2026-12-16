-- "Connect Meta and link ad accounts" (agency_meta.connect), a sensitive agency permission (docs/META_ADS.md "Agency
-- view", "Who can use it"): connect or replace the agency's Meta connection (system user token or Connect with
-- Facebook), disconnect it, and link or unlink client accounts' ad accounts from the agency's Meta Ads page. The agency's
-- owners always can (app.is_agency_owner). Off for existing custom roles: agencies tick it on Roles.

-- 1. The key (permissions-catalog.ts) and the built-in Agency owner role.
INSERT INTO public.permissions (key, module, level, label, is_sensitive, superadmin_only) VALUES
  ('agency_meta.connect', 'agency_meta', 'agency', 'Connect Meta and link ad accounts', true, false)
ON CONFLICT (key) DO UPDATE SET module = excluded.module, level = excluded.level, label = excluded.label, is_sensitive = excluded.is_sensitive, superadmin_only = excluded.superadmin_only;
--> statement-breakpoint
INSERT INTO public.role_permissions (role_id, permission_key)
SELECT r.id, 'agency_meta.connect' FROM public.roles r WHERE r.is_system AND r.key = 'agency_owner'
ON CONFLICT DO NOTHING;
--> statement-breakpoint
UPDATE public.agency_role_edits e
SET permissions = (SELECT array_agg(DISTINCT x ORDER BY x) FROM unnest(e.permissions || ARRAY['agency_meta.connect']) x),
    base_permissions = (SELECT array_agg(DISTINCT x ORDER BY x) FROM unnest(e.base_permissions || ARRAY['agency_meta.connect']) x)
FROM public.roles r
WHERE r.id = e.role_id AND r.is_system AND r.key = 'agency_owner';
--> statement-breakpoint

-- 2. Who can: the agency's owners (and a support grant, as is_agency_owner), or an agency role with the permission.
CREATE FUNCTION app.can_agency_meta(p_agency_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.is_agency_owner(p_agency_id) OR app.can_agency(p_agency_id, 'agency_meta.connect');
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.can_agency_meta(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.can_agency_meta(uuid) TO authenticated;
--> statement-breakpoint

-- 3. The agency's connection, and its client accounts' ad accounts and own connections (so the agency can link,
-- unlink and disconnect them from its Meta Ads page). The account's own admins keep what they have.
ALTER POLICY meta_connections_write ON public.meta_connections
  USING (app.can_agency_meta(agency_id)) WITH CHECK (app.can_agency_meta(agency_id));
--> statement-breakpoint
ALTER POLICY meta_ad_accounts_write ON public.meta_ad_accounts
  USING (app.can_manage_sub_account(sub_account_id) OR app.can_agency_meta(agency_id))
  WITH CHECK (app.can_manage_sub_account(sub_account_id) OR app.can_agency_meta(agency_id));
--> statement-breakpoint
ALTER POLICY meta_ad_links_write ON public.meta_ad_links
  USING (app.can_manage_sub_account(sub_account_id) OR app.can_agency_meta(agency_id))
  WITH CHECK (app.can_manage_sub_account(sub_account_id) OR app.can_agency_meta(agency_id));
--> statement-breakpoint
GRANT SELECT (token_source, token_expires_at) ON public.meta_connections TO authenticated;
--> statement-breakpoint

-- 4. The agency's token and where it came from: a Connect with Facebook token is proven with our app's secret.
DROP FUNCTION app.get_agency_meta_credentials(uuid);
--> statement-breakpoint
CREATE FUNCTION app.get_agency_meta_credentials(p_agency_id uuid) RETURNS TABLE(encrypted_token text, encrypted_app_secret text, token_source text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.is_agency_member(p_agency_id) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT c.encrypted_token, c.encrypted_app_secret, c.token_source FROM public.meta_connections c WHERE c.agency_id = p_agency_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_agency_meta_credentials(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_agency_meta_credentials(uuid) TO authenticated;
--> statement-breakpoint
DROP FUNCTION app.get_meta_credentials(uuid);
--> statement-breakpoint
CREATE FUNCTION app.get_meta_credentials(p_sub_account_id uuid)
RETURNS TABLE (encrypted_token text, encrypted_app_secret text, source text, token_source text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.has_module(p_sub_account_id, 'meta_ads') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT l.encrypted_token, NULL::text, 'client'::text, l.token_source
    FROM public.meta_ad_links l WHERE l.sub_account_id = p_sub_account_id AND l.encrypted_token IS NOT NULL
    UNION ALL
    SELECT c.encrypted_token, c.encrypted_app_secret, 'agency'::text, c.token_source
    FROM public.meta_connections c JOIN public.sub_accounts s ON s.agency_id = c.agency_id
    WHERE s.id = p_sub_account_id
      AND NOT EXISTS (SELECT 1 FROM public.meta_ad_links l WHERE l.sub_account_id = p_sub_account_id AND l.encrypted_token IS NOT NULL)
    LIMIT 1;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_meta_credentials(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_meta_credentials(uuid) TO authenticated;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.get_meta_account_credentials(p_sub_account_id uuid, p_source text)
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
    RETURN QUERY SELECT c.encrypted_token, c.encrypted_app_secret, c.token_source
      FROM public.meta_connections c JOIN public.sub_accounts s ON s.agency_id = c.agency_id
      WHERE s.id = p_sub_account_id;
  END IF;
END;
$$;
--> statement-breakpoint

-- 5. Meta's data deletion and deauthorize callbacks: an agency connection made with that person's Facebook Login goes too.
CREATE OR REPLACE FUNCTION app.social_meta_user_disconnect(p_user_id text) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE n int; m int; k int;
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
  DELETE FROM public.meta_connections WHERE meta_user_id = p_user_id AND token_source = 'facebook_login';
  GET DIAGNOSTICS k = ROW_COUNT;
  RETURN n + m + k;
END; $$;
