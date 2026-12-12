-- Per-client switch for the agency's AI keys (docs/AI-CONNECTION.md). On Agency → AI settings the agency chooses which
-- client accounts may use its keys (sub_accounts.agency_ai, on by default). Where it is off, page and funnel writing,
-- the other "with AI" helpers, the "Ask AI" step and AI replies don't fall back to the agency's key; the account can
-- still add its own. Project Studio generators are the agency's own delivery work (generate is superadmin-only), so they
-- keep using the agency's keys either way.
-- A client account no longer sees the agency's key details (provider, model, last 4): only whether its agency's AI is
-- included (app.agency_ai_state).

-- Which key an account uses: its own (the named provider's, else the most recently saved), else its agency's when the
-- agency allows it for this account. Internal: only the SECURITY DEFINER functions call it.
CREATE OR REPLACE FUNCTION app.ai_key_resolve(p_sub_account_id uuid, p_provider text)
RETURNS TABLE (provider text, model text, encrypted_key text, source text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT x.provider, x.model, x.encrypted_key, x.source FROM (
    SELECT c.provider, c.model, c.encrypted_key, 'account'::text AS source, 0 AS rank, c.updated_at
    FROM public.ai_credentials c
    WHERE c.sub_account_id = p_sub_account_id AND (p_provider IS NULL OR c.provider = p_provider)
    UNION ALL
    SELECT k.provider, k.model, k.encrypted_key, 'agency'::text, 1, k.updated_at
    FROM public.agency_ai_keys k JOIN public.sub_accounts s ON s.agency_id = k.agency_id
    WHERE s.id = p_sub_account_id AND s.agency_ai AND (p_provider IS NULL OR k.provider = p_provider)
  ) x
  ORDER BY x.rank, x.updated_at DESC
  LIMIT 1;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.ai_key_resolve(uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint

-- Generators (Project Studio): the account's own key for the provider, else the agency's, whatever the switch says.
-- Same checks as before.
CREATE OR REPLACE FUNCTION app.get_agency_ai_key(p_sub_account_id uuid, p_provider text) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid;
BEGIN
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account_id;
  IF v_agency IS NULL OR NOT (app.can(p_sub_account_id, 'project_studio.generate') OR app.platform_sub_access(p_sub_account_id) OR app.can_agency(v_agency, 'ai_settings.manage')) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_provider IS NULL THEN RETURN NULL; END IF;
  RETURN coalesce(
    (SELECT c.encrypted_key FROM public.ai_credentials c WHERE c.sub_account_id = p_sub_account_id AND c.provider = p_provider),
    (SELECT k.encrypted_key FROM public.agency_ai_keys k WHERE k.agency_id = v_agency AND k.provider = p_provider));
END; $$;
--> statement-breakpoint

-- What a client account's Settings → AI shows about its agency's AI, without the key details:
-- 'included' (the agency has a key and allows it here), 'off' (the agency turned it off for this account) or 'none'
-- (the agency has no key). Managers of the account only.
CREATE FUNCTION app.agency_ai_state(p_sub_account_id uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record;
BEGIN
  IF NOT app.can_manage_sub_account(p_sub_account_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  SELECT sa.agency_id, sa.agency_ai INTO s FROM public.sub_accounts sa WHERE sa.id = p_sub_account_id;
  IF NOT EXISTS (SELECT 1 FROM public.agency_ai_keys k WHERE k.agency_id = s.agency_id) THEN RETURN 'none'; END IF;
  RETURN CASE WHEN s.agency_ai THEN 'included' ELSE 'off' END;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.agency_ai_state(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.agency_ai_state(uuid) TO authenticated;
--> statement-breakpoint

-- The agency's key details are no longer shown inside client accounts (app.agency_ai_state replaces this).
REVOKE EXECUTE ON FUNCTION app.agency_ai_keys_for(uuid) FROM authenticated;
--> statement-breakpoint

-- Agency → AI settings: whether a client account may use the agency's AI keys.
CREATE FUNCTION app.set_sub_account_agency_ai(p_sub_account_id uuid, p_on boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid;
BEGIN
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account_id FOR UPDATE;
  IF v_agency IS NULL OR NOT (app.is_platform_owner() OR app.can_agency(v_agency, 'ai_settings.manage')) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_on IS NULL THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  UPDATE public.sub_accounts SET agency_ai = p_on WHERE id = p_sub_account_id AND agency_ai IS DISTINCT FROM p_on;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.set_sub_account_agency_ai(uuid, boolean) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.set_sub_account_agency_ai(uuid, boolean) TO authenticated;
