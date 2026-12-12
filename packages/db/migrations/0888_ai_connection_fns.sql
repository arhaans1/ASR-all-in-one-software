-- One AI connection per client account (docs/AI-CONNECTION.md): Settings → AI holds the account's own keys
-- (ai_credentials); an agency's keys (agency_ai_keys, Agency → AI) are used by every client account that has none
-- of its own. Every AI feature now finds its key the same way: page and funnel writing and the other "with AI" helpers
-- (get_ai_credential), the "Ask AI" automation step, AI replies in Conversations, and the generators (where the
-- account's own key for a provider takes the agency's place).

-- Which key an account uses: its own (the named provider's, else the most recently saved), else its agency's.
-- Internal: only the SECURITY DEFINER functions below call it.
CREATE FUNCTION app.ai_key_resolve(p_sub_account_id uuid, p_provider text)
RETURNS TABLE (provider text, model text, encrypted_key text, source text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT x.provider, x.model, x.encrypted_key, x.source FROM (
    SELECT c.provider, c.model, c.encrypted_key, 'account'::text AS source, 0 AS rank, c.updated_at
    FROM public.ai_credentials c
    WHERE c.sub_account_id = p_sub_account_id AND (p_provider IS NULL OR c.provider = p_provider)
    UNION ALL
    SELECT k.provider, k.model, k.encrypted_key, 'agency'::text, 1, k.updated_at
    FROM public.agency_ai_keys k JOIN public.sub_accounts s ON s.agency_id = k.agency_id
    WHERE s.id = p_sub_account_id AND (p_provider IS NULL OR k.provider = p_provider)
  ) x
  ORDER BY x.rank, x.updated_at DESC
  LIMIT 1;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.ai_key_resolve(uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint

-- Page and funnel writing and the other "with AI" helpers. Same checks and columns as before; the model is null for an
-- agency key saved without one (the app uses the provider's default).
CREATE OR REPLACE FUNCTION app.get_ai_credential(p_sub_account_id uuid, p_provider text)
RETURNS TABLE (provider text, model text, encrypted_key text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.has_module(p_sub_account_id, 'funnels') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT r.provider, r.model, r.encrypted_key FROM app.ai_key_resolve(p_sub_account_id, p_provider) r;
END;
$$;
--> statement-breakpoint

-- Generators: the account's own key for the provider, else the agency's (same checks as before).
CREATE OR REPLACE FUNCTION app.get_agency_ai_key(p_sub_account_id uuid, p_provider text) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid;
BEGIN
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account_id;
  IF v_agency IS NULL OR NOT (app.can(p_sub_account_id, 'project_studio.generate') OR app.platform_sub_access(p_sub_account_id) OR app.can_agency(v_agency, 'ai_settings.manage')) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_provider IS NULL THEN RETURN NULL; END IF;
  RETURN (SELECT r.encrypted_key FROM app.ai_key_resolve(p_sub_account_id, p_provider) r);
END; $$;
--> statement-breakpoint

-- The agency's keys as a client account sees them on Settings → AI (provider, model and the last 4 characters; never
-- the key). Managers of the account only.
CREATE FUNCTION app.agency_ai_keys_for(p_sub_account_id uuid)
RETURNS TABLE (provider text, model text, key_hint text, updated_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.can_manage_sub_account(p_sub_account_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  RETURN QUERY SELECT k.provider, k.model, k.key_hint, k.updated_at
    FROM public.agency_ai_keys k JOIN public.sub_accounts s ON s.agency_id = k.agency_id
    WHERE s.id = p_sub_account_id ORDER BY k.updated_at DESC;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.agency_ai_keys_for(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.agency_ai_keys_for(uuid) TO authenticated;
--> statement-breakpoint

-- The model an agency key is used with in its client accounts (null = the provider's default).
CREATE FUNCTION app.set_agency_ai_model(p_agency_id uuid, p_provider text, p_model text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT (app.is_platform_owner() OR app.can_agency(p_agency_id, 'ai_settings.manage')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p_model IS NOT NULL AND (length(btrim(p_model)) NOT BETWEEN 2 AND 100 OR btrim(p_model) !~ '^[A-Za-z0-9_.:/-]+$') THEN
    RAISE EXCEPTION 'invalid' USING ERRCODE = '22023';
  END IF;
  UPDATE public.agency_ai_keys SET model = nullif(btrim(p_model), '') WHERE agency_id = p_agency_id AND provider = p_provider;
  IF NOT FOUND THEN RAISE EXCEPTION 'add the key first' USING ERRCODE = 'P0002'; END IF;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.set_agency_ai_model(uuid, text, text) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.set_agency_ai_model(uuid, text, text) TO authenticated;
--> statement-breakpoint
GRANT SELECT (model) ON public.agency_ai_keys TO authenticated;
--> statement-breakpoint

-- The "Ask AI" automation step.
CREATE OR REPLACE FUNCTION app.workflow_ai_context(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'provider', k.provider, 'model', k.model, 'encrypted_key', k.encrypted_key, 'plan', ag.plan,
    'ai_used', (SELECT coalesce(sum(u.quantity), 0) FROM public.usage_events u
                WHERE u.agency_id = e.agency_id AND u.meter = 'ai_requests'
                  AND u.occurred_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'),
    'answer', coalesce(e.context ->> 'aiAnswer', ''))
  FROM public.workflow_enrollments e
  JOIN public.agencies ag ON ag.id = e.agency_id
  LEFT JOIN LATERAL (SELECT r.provider, r.model, r.encrypted_key FROM app.ai_key_resolve(e.sub_account_id, NULL) r) k ON true
  WHERE e.id = p_id;
$$;
--> statement-breakpoint

-- AI replies in Conversations.
CREATE OR REPLACE FUNCTION app.conversation_ai_claim(p_limit int)
RETURNS TABLE (conversation_id uuid, agency_id uuid, sub_account_id uuid, channel text, to_address text, pending_at timestamptz,
  business text, contact_name text, settings jsonb, provider text, model text, encrypted_key text, plan text,
  ai_used bigint, whatsapp_used bigint, history jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_month timestamptz := date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT c.id, c.ai_pending_at AS was FROM public.conversations c
    WHERE c.ai_pending_at IS NOT NULL
    ORDER BY c.ai_pending_at
    LIMIT least(greatest(p_limit, 1), 50)
    FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE public.conversations c SET ai_pending_at = NULL
    FROM due WHERE c.id = due.id
    RETURNING c.id, c.agency_id, c.sub_account_id, c.contact_id, due.was
  )
  SELECT cl.id, cl.agency_id, cl.sub_account_id, last_in.channel,
    CASE WHEN last_in.channel IN ('whatsapp', 'whatsapp_qr') THEN ct.phone END,
    coalesce(cl.was, now()),
    sa.name, nullif(btrim(coalesce(ct.first_name, '') || ' ' || coalesce(ct.last_name, '')), ''),
    jsonb_build_object('name', s.name, 'instructions', s.instructions, 'knowledge', s.knowledge,
      'handoff_message', s.handoff_message, 'max_replies', s.max_replies),
    k.provider, k.model, k.encrypted_key, ag.plan,
    (SELECT coalesce(sum(u.quantity), 0)::bigint FROM public.usage_events u WHERE u.agency_id = cl.agency_id AND u.meter = 'ai_requests' AND u.occurred_at >= v_month),
    (SELECT coalesce(sum(u.quantity), 0)::bigint FROM public.usage_events u WHERE u.agency_id = cl.agency_id AND u.meter = 'whatsapp' AND u.occurred_at >= v_month),
    (SELECT coalesce(jsonb_agg(jsonb_build_object('d', h.direction, 'b', left(h.body, 1000), 'ai', h.origin IS NOT DISTINCT FROM 'ai') ORDER BY h.created_at), '[]'::jsonb)
     FROM (SELECT m.direction, m.body, m.origin, m.created_at FROM public.messages m
           WHERE m.conversation_id = cl.id AND m.direction IN ('inbound', 'outbound') AND m.channel <> 'email'
             AND m.status NOT IN ('failed', 'scheduled', 'cancelled') AND btrim(m.body) <> ''
           ORDER BY m.created_at DESC LIMIT 20) h)
  FROM claimed cl
  JOIN public.sub_accounts sa ON sa.id = cl.sub_account_id
  JOIN public.agencies ag ON ag.id = cl.agency_id
  JOIN public.contacts ct ON ct.id = cl.contact_id
  JOIN public.conversation_ai s ON s.sub_account_id = cl.sub_account_id AND s.enabled
  JOIN LATERAL (
    SELECT m.channel FROM public.messages m WHERE m.conversation_id = cl.id AND m.direction = 'inbound'
    ORDER BY m.created_at DESC LIMIT 1
  ) last_in ON last_in.channel = ANY (s.channels)
  -- The account's own key, else its agency's (Settings → AI).
  LEFT JOIN LATERAL (SELECT r.provider, r.model, r.encrypted_key FROM app.ai_key_resolve(cl.sub_account_id, NULL) r) k ON true
  -- Conversations locked or hidden since the message came in: nothing runs (docs/HIERARCHY.md); the team sees it.
  WHERE app.feature_state(cl.sub_account_id, 'conversations') = 'enabled';
END; $$;
--> statement-breakpoint

-- Generator jobs (the runner).
CREATE OR REPLACE FUNCTION app.ai_job_context(p_job_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE j record; s public.ai_skills;
BEGIN
  SELECT * INTO j FROM public.ai_jobs WHERE id = p_job_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'job not found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO s FROM public.ai_skills WHERE id = j.skill_id;
  RETURN jsonb_build_object(
    'job', to_jsonb(j),
    'account_name', (SELECT name FROM public.sub_accounts WHERE id = j.sub_account_id),
    'skill', CASE WHEN s.id IS NULL THEN NULL ELSE jsonb_build_object('slug', s.slug, 'version', s.version, 'title', s.title, 'prompt', s.system_prompt, 'references', s."references", 'storage_prefix', s.storage_prefix) END,
    'dependencies', coalesce((SELECT jsonb_agg(jsonb_build_object('slug', d.slug, 'version', d.version, 'prompt', d.system_prompt, 'references', d."references"))
       FROM unnest(coalesce(s.depends_on, '{}')) dep(slug) CROSS JOIN LATERAL (SELECT * FROM app.ai_skill_for(j.agency_id, dep.slug)) d WHERE d.id IS NOT NULL), '[]'::jsonb),
    -- The agency's keys, with the client account's own keys (Settings → AI) taking their place where it has one.
    'keys', coalesce((SELECT jsonb_object_agg(k.provider, k.encrypted_key) FROM public.agency_ai_keys k WHERE k.agency_id = j.agency_id), '{}'::jsonb)
      || coalesce((SELECT jsonb_object_agg(c.provider, c.encrypted_key) FROM public.ai_credentials c WHERE c.sub_account_id = j.sub_account_id), '{}'::jsonb),
    'routing', coalesce((SELECT jsonb_object_agg(r.job_type, jsonb_build_object('provider', r.provider, 'model', r.model)) FROM public.agency_ai_routing r WHERE r.agency_id = j.agency_id), '{}'::jsonb),
    'funnel', (SELECT jsonb_build_object('id', f.id, 'name', f.name, 'type', f.type, 'settings', f.settings, 'assets', f.assets,
        'steps', coalesce((SELECT jsonb_agg(jsonb_build_object('key', st.key, 'name', st.name, 'kind', st.kind, 'page_id', st.page_id) ORDER BY st.position) FROM public.funnel_steps st WHERE st.funnel_id = f.id), '[]'::jsonb))
      FROM public.funnels f WHERE f.id = j.funnel_id));
END; $$;
