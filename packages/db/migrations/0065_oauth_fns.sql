-- OAuth 2.1 for the MCP connector. People see and revoke their own app approvals; everything else
-- goes through server-only functions (app_service), except approving (the signed-in person).
ALTER TABLE public.oauth_clients ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.oauth_codes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.oauth_tokens ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.oauth_clients, public.oauth_codes, public.oauth_tokens FROM anon, authenticated;
--> statement-breakpoint
CREATE POLICY oauth_tokens_own ON public.oauth_tokens FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
--> statement-breakpoint
CREATE POLICY oauth_tokens_revoke ON public.oauth_tokens FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));
--> statement-breakpoint
GRANT SELECT (id, client_id, user_id, scope, created_at, last_used_at, revoked_at, refresh_expires_at), UPDATE (revoked_at) ON public.oauth_tokens TO authenticated;
--> statement-breakpoint

-- The consent page shows the app's name and checks the redirect address.
CREATE FUNCTION app.oauth_client_info(p_client_id text) RETURNS TABLE (name text, redirect_uris text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.name, c.redirect_uris FROM public.oauth_clients c WHERE c.id = p_client_id;
$$;
--> statement-breakpoint
-- Approving: a one-time code for the signed-in person (10 minutes), only to a registered redirect address.
CREATE FUNCTION app.oauth_create_code(p_code_hash text, p_client_id text, p_redirect_uri text, p_code_challenge text, p_scope text, p_resource text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_user uuid := auth.uid();
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.oauth_clients c WHERE c.id = p_client_id AND p_redirect_uri = ANY (c.redirect_uris)) THEN
    RAISE EXCEPTION 'unknown client or redirect' USING ERRCODE = '22023';
  END IF;
  IF p_code_challenge !~ '^[A-Za-z0-9_-]{43,128}$' THEN RAISE EXCEPTION 'bad code challenge' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, scope, resource, expires_at)
  VALUES (p_code_hash, p_client_id, v_user, p_redirect_uri, p_code_challenge, left(coalesce(p_scope, 'mcp'), 100), left(p_resource, 500), now() + interval '10 minutes');
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.oauth_register_client(p_id text, p_secret_hash text, p_name text, p_redirect_uris text[]) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.oauth_clients (id, secret_hash, name, redirect_uris) VALUES (p_id, p_secret_hash, left(p_name, 100), p_redirect_uris);
$$;
--> statement-breakpoint
CREATE FUNCTION app.oauth_client_secret(p_client_id text) RETURNS TABLE (secret_hash text, found boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.secret_hash, true FROM public.oauth_clients c WHERE c.id = p_client_id;
$$;
--> statement-breakpoint
-- Exchanging a code (once, unexpired, same client and redirect). The app then checks PKCE.
CREATE FUNCTION app.oauth_take_code(p_code_hash text, p_client_id text, p_redirect_uri text)
RETURNS TABLE (user_id uuid, code_challenge text, scope text, resource text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record;
BEGIN
  UPDATE public.oauth_codes o SET used_at = now()
  WHERE o.code_hash = p_code_hash AND o.used_at IS NULL AND o.expires_at > now() AND o.client_id = p_client_id AND o.redirect_uri = p_redirect_uri
  RETURNING o.* INTO c;
  IF c IS NULL THEN RETURN; END IF;
  RETURN QUERY SELECT c.user_id, c.code_challenge, c.scope, c.resource;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.oauth_issue_tokens(p_client_id text, p_user_id uuid, p_access_hash text, p_refresh_hash text, p_access_expires timestamptz, p_refresh_expires timestamptz, p_scope text) RETURNS uuid
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.oauth_tokens (client_id, user_id, access_hash, refresh_hash, access_expires_at, refresh_expires_at, scope)
  VALUES (p_client_id, p_user_id, p_access_hash, p_refresh_hash, p_access_expires, p_refresh_expires, p_scope)
  RETURNING id;
$$;
--> statement-breakpoint
-- Refresh: rotates both tokens (the old refresh token stops working). Null if unknown, expired or revoked.
CREATE FUNCTION app.oauth_refresh(p_refresh_hash text, p_client_id text, p_access_hash text, p_new_refresh_hash text, p_access_expires timestamptz, p_refresh_expires timestamptz)
RETURNS TABLE (user_id uuid, scope text)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.oauth_tokens t SET access_hash = p_access_hash, refresh_hash = p_new_refresh_hash, access_expires_at = p_access_expires, refresh_expires_at = p_refresh_expires
  WHERE t.refresh_hash = p_refresh_hash AND t.client_id = p_client_id AND t.revoked_at IS NULL AND t.refresh_expires_at > now()
  RETURNING t.user_id, t.scope;
$$;
--> statement-breakpoint
-- The MCP endpoint: who an access token acts as (unexpired, not revoked).
CREATE FUNCTION app.oauth_resolve_token(p_access_hash text) RETURNS TABLE (token_id uuid, user_id uuid, client_id text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE t record;
BEGIN
  SELECT o.id, o.user_id, o.client_id, o.last_used_at INTO t FROM public.oauth_tokens o
  WHERE o.access_hash = p_access_hash AND o.revoked_at IS NULL AND o.access_expires_at > now();
  IF NOT FOUND THEN RETURN; END IF;
  IF t.last_used_at IS NULL OR t.last_used_at < now() - interval '1 minute' THEN
    UPDATE public.oauth_tokens SET last_used_at = now() WHERE id = t.id;
  END IF;
  RETURN QUERY SELECT t.id, t.user_id, t.client_id;
END; $$;
--> statement-breakpoint
-- Revocation (RFC 7009) by either token.
CREATE FUNCTION app.oauth_revoke(p_hash text, p_client_id text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.oauth_tokens SET revoked_at = now() WHERE (access_hash = p_hash OR refresh_hash = p_hash) AND client_id = p_client_id AND revoked_at IS NULL;
$$;
--> statement-breakpoint
-- People's list of approved apps (names come from the client table, which they can't read directly).
CREATE FUNCTION app.my_oauth_apps() RETURNS TABLE (id uuid, client_name text, created_at timestamptz, last_used_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT t.id, c.name, t.created_at, t.last_used_at FROM public.oauth_tokens t JOIN public.oauth_clients c ON c.id = t.client_id
  WHERE t.user_id = auth.uid() AND t.revoked_at IS NULL AND t.refresh_expires_at > now()
  ORDER BY t.created_at DESC;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.oauth_client_info(text), app.oauth_create_code(text, text, text, text, text, text), app.oauth_register_client(text, text, text, text[]),
  app.oauth_client_secret(text), app.oauth_take_code(text, text, text), app.oauth_issue_tokens(text, uuid, text, text, timestamptz, timestamptz, text),
  app.oauth_refresh(text, text, text, text, timestamptz, timestamptz), app.oauth_resolve_token(text), app.oauth_revoke(text, text), app.my_oauth_apps() FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.oauth_client_info(text), app.oauth_create_code(text, text, text, text, text, text), app.my_oauth_apps() TO authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.oauth_client_info(text), app.oauth_register_client(text, text, text, text[]), app.oauth_client_secret(text), app.oauth_take_code(text, text, text),
  app.oauth_issue_tokens(text, uuid, text, text, timestamptz, timestamptz, text), app.oauth_refresh(text, text, text, text, timestamptz, timestamptz),
  app.oauth_resolve_token(text), app.oauth_revoke(text, text) TO app_service;
