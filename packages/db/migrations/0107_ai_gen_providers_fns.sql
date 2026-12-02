-- AI generators, PR A: agency provider keys (encrypted by the app), model routing, a versioned
-- price book, per-call usage with real cost, and monthly budget caps per client account (warn at
-- 80%, stop at 100%). See docs/AI-GENERATORS.md.

-- ── Seed: the platform's prices (USD; per million tokens, or per image) ───────────────────
INSERT INTO public.ai_price_book (agency_id, provider, model, version, input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_write_per_mtok, per_image, batch_multiplier) VALUES
  (NULL, 'anthropic', 'claude-sonnet-5-5', 1, 2, 10, 0.10, 2.50, '{}', 0.5),
  (NULL, 'anthropic', 'claude-opus-5-5', 1, 4, 20, 0.20, 5.00, '{}', 0.5),
  (NULL, 'xai', 'grok-imagine-image-2.0', 1, 0, 0, 0, 0, '{"low": 0.04, "medium": 0.04, "high": 0.08}', 1),
  (NULL, 'openai', 'gpt-image-2.6', 1, 0, 0, 0, 0, '{"low": 0.015, "medium": 0.03, "high": 0.05}', 0.5)
ON CONFLICT ON CONSTRAINT ai_price_book_version_key DO NOTHING;
--> statement-breakpoint

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.agency_ai_keys FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.agency_ai_routing FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.ai_budgets FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.agency_ai_keys FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.agency_ai_routing FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.ai_price_book FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.ai_usage_events FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.ai_budgets FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.agency_ai_keys ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.agency_ai_routing ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.ai_price_book ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.ai_usage_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.ai_budgets ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.agency_ai_keys, public.agency_ai_routing, public.ai_price_book, public.ai_usage_events, public.ai_budgets FROM anon, authenticated;
--> statement-breakpoint
-- The encrypted key is never readable through the API roles; the server fetches it through app.get_agency_ai_key().
REVOKE SELECT ON public.agency_ai_keys FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT (id, agency_id, provider, key_hint, created_by, created_at, updated_at) ON public.agency_ai_keys TO authenticated;
--> statement-breakpoint
GRANT DELETE ON public.agency_ai_keys TO authenticated;
--> statement-breakpoint
CREATE POLICY agency_ai_keys_select ON public.agency_ai_keys FOR SELECT TO authenticated USING (app.is_agency_member(agency_id));
--> statement-breakpoint
CREATE POLICY agency_ai_keys_remove ON public.agency_ai_keys FOR DELETE TO authenticated USING (app.can_agency(agency_id, 'ai_settings.manage'));
--> statement-breakpoint
CREATE POLICY agency_ai_routing_select ON public.agency_ai_routing FOR SELECT TO authenticated USING (app.is_agency_member(agency_id) OR app.has_sub_account_in_agency(agency_id));
--> statement-breakpoint
CREATE POLICY ai_price_book_select ON public.ai_price_book FOR SELECT TO authenticated USING (agency_id IS NULL OR app.is_agency_member(agency_id));
--> statement-breakpoint
CREATE POLICY ai_usage_events_select ON public.ai_usage_events FOR SELECT TO authenticated
  USING (app.is_agency_member(agency_id) OR app.can(sub_account_id, 'project_studio.view'));
--> statement-breakpoint
CREATE POLICY ai_budgets_select ON public.ai_budgets FOR SELECT TO authenticated
  USING (app.is_agency_member(agency_id) OR app.can(sub_account_id, 'project_studio.view'));
--> statement-breakpoint

-- ── Keys, routing, prices (agency owners: ai_settings.manage) ──────────────────────────────
CREATE FUNCTION app.save_agency_ai_key(p_agency_id uuid, p_provider text, p_encrypted text, p_hint text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT (app.is_platform_owner() OR app.can_agency(p_agency_id, 'ai_settings.manage')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p_provider NOT IN ('anthropic', 'openai', 'xai', 'openrouter') OR coalesce(p_encrypted, '') !~ '^v1\.' THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.agency_ai_keys (agency_id, provider, encrypted_key, key_hint, created_by) VALUES (p_agency_id, p_provider, p_encrypted, left(coalesce(p_hint, ''), 8), auth.uid())
  ON CONFLICT ON CONSTRAINT agency_ai_keys_provider_key DO UPDATE SET encrypted_key = excluded.encrypted_key, key_hint = excluded.key_hint, created_by = excluded.created_by;
END; $$;
--> statement-breakpoint
-- For the server running a generator: the agency's encrypted key for this client account.
-- Needs project_studio.generate there (or AI settings for the agency, to test a key).
CREATE FUNCTION app.get_agency_ai_key(p_sub_account_id uuid, p_provider text) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid;
BEGIN
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account_id;
  IF v_agency IS NULL OR NOT (app.can(p_sub_account_id, 'project_studio.generate') OR app.platform_sub_access(p_sub_account_id) OR app.can_agency(v_agency, 'ai_settings.manage')) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN (SELECT k.encrypted_key FROM public.agency_ai_keys k WHERE k.agency_id = v_agency AND k.provider = p_provider);
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.set_ai_routing(p_agency_id uuid, p_job_type text, p_provider text, p_model text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT (app.is_platform_owner() OR app.can_agency(p_agency_id, 'ai_settings.manage')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p_job_type NOT IN ('copy', 'page_build', 'image', 'vision_qa') OR p_provider NOT IN ('anthropic', 'openai', 'xai', 'openrouter') OR length(trim(coalesce(p_model, ''))) NOT BETWEEN 2 AND 100 THEN
    RAISE EXCEPTION 'invalid' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.agency_ai_routing (agency_id, job_type, provider, model) VALUES (p_agency_id, p_job_type, p_provider, trim(p_model))
  ON CONFLICT (agency_id, job_type) DO UPDATE SET provider = excluded.provider, model = excluded.model;
END; $$;
--> statement-breakpoint
-- The price in force for a model: the agency's latest version, else the platform's latest.
CREATE FUNCTION app.ai_price(p_agency_id uuid, p_provider text, p_model text) RETURNS public.ai_price_book
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT * FROM public.ai_price_book p
  WHERE p.provider = p_provider AND p.model = p_model AND (p.agency_id = p_agency_id OR p.agency_id IS NULL)
  ORDER BY (p.agency_id IS NULL), p.version DESC LIMIT 1;
$$;
--> statement-breakpoint
-- Add a price version for one model (agency override; the platform owner edits platform rates with p_agency_id null).
CREATE FUNCTION app.set_ai_price(p_agency_id uuid, p_provider text, p_model text, p_input numeric, p_output numeric, p_cache_read numeric, p_cache_write numeric, p_per_image jsonb, p_batch numeric) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_id uuid; v_version int;
BEGIN
  IF p_agency_id IS NULL AND NOT app.is_platform_owner() THEN RAISE EXCEPTION 'only the platform owner changes platform prices' USING ERRCODE = '42501'; END IF;
  IF p_agency_id IS NOT NULL AND NOT (app.is_platform_owner() OR app.can_agency(p_agency_id, 'ai_settings.manage')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF least(p_input, p_output, p_cache_read, p_cache_write, p_batch) < 0 OR p_batch > 1 OR jsonb_typeof(coalesce(p_per_image, '{}')) <> 'object' THEN RAISE EXCEPTION 'invalid price' USING ERRCODE = '22023'; END IF;
  SELECT coalesce(max(version), 0) + 1 INTO v_version FROM public.ai_price_book WHERE agency_id IS NOT DISTINCT FROM p_agency_id AND provider = p_provider AND model = p_model;
  INSERT INTO public.ai_price_book (agency_id, provider, model, version, input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_write_per_mtok, per_image, batch_multiplier, created_by)
  VALUES (p_agency_id, p_provider, trim(p_model), v_version, p_input, p_output, p_cache_read, p_cache_write, coalesce(p_per_image, '{}'), p_batch, auth.uid())
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint

-- ── Cost and budgets ───────────────────────────────────────────────────────────────────
CREATE FUNCTION app.ai_cost(p public.ai_price_book, p_in int, p_out int, p_cache_read int, p_cache_write int, p_images int, p_quality text, p_batch boolean) RETURNS numeric
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT round(((coalesce(p_in, 0) * p.input_per_mtok + coalesce(p_out, 0) * p.output_per_mtok + coalesce(p_cache_read, 0) * p.cache_read_per_mtok
         + coalesce(p_cache_write, 0) * p.cache_write_per_mtok) / 1000000
         + coalesce(p_images, 0) * coalesce((p.per_image ->> coalesce(p_quality, 'medium'))::numeric, (p.per_image ->> 'medium')::numeric, 0))
         * CASE WHEN p_batch THEN p.batch_multiplier ELSE 1 END, 6);
$$;
--> statement-breakpoint
CREATE FUNCTION app.ai_month_spend(p_sub_account_id uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(sum(cost_usd), 0) FROM public.ai_usage_events
  WHERE sub_account_id = p_sub_account_id AND created_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata';
$$;
--> statement-breakpoint
-- This month's spend against the cap (null cap: unlimited).
CREATE FUNCTION app.ai_budget_status(p_sub_account_id uuid) RETURNS TABLE (spend numeric, cap numeric, pct numeric, warn boolean, blocked boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_spend numeric; v_cap numeric;
BEGIN
  IF NOT app.can_access_sub_account(p_sub_account_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  v_spend := app.ai_month_spend(p_sub_account_id);
  SELECT b.monthly_cap_usd INTO v_cap FROM public.ai_budgets b WHERE b.sub_account_id = p_sub_account_id;
  RETURN QUERY SELECT v_spend, v_cap, CASE WHEN v_cap > 0 THEN round(v_spend / v_cap * 100, 1) END,
    coalesce(v_cap IS NOT NULL AND v_spend >= v_cap * 0.8, false), coalesce(v_cap IS NOT NULL AND v_spend >= v_cap, false);
END; $$;
--> statement-breakpoint
-- Before a job: refuse it once the month's cap is reached.
CREATE FUNCTION app.ai_check_budget(p_sub_account_id uuid) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record;
BEGIN
  SELECT * INTO s FROM app.ai_budget_status(p_sub_account_id);
  IF s.blocked THEN
    RAISE EXCEPTION 'This account has used its AI budget for the month ($% of $%). Ask the agency owner to raise the cap.', round(s.spend, 2), round(s.cap, 2) USING ERRCODE = '53400';
  END IF;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.set_ai_budget(p_sub_account_id uuid, p_cap numeric) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid;
BEGIN
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account_id;
  IF v_agency IS NULL OR NOT (app.is_platform_owner() OR app.can_agency(v_agency, 'ai_settings.manage')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p_cap IS NOT NULL AND (p_cap < 0 OR p_cap > 1000000) THEN RAISE EXCEPTION 'invalid cap' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.ai_budgets (agency_id, sub_account_id, monthly_cap_usd) VALUES (v_agency, p_sub_account_id, p_cap)
  ON CONFLICT (sub_account_id) DO UPDATE SET monthly_cap_usd = excluded.monthly_cap_usd,
    warned_month = CASE WHEN excluded.monthly_cap_usd IS DISTINCT FROM public.ai_budgets.monthly_cap_usd THEN NULL ELSE public.ai_budgets.warned_month END;
END; $$;
--> statement-breakpoint
-- After each AI call: log it with its cost. Returns the cost, the month's spend and the cap, and
-- warn_now = true the first time this month the spend crosses 80% (the server then emails the owners).
CREATE FUNCTION app.record_ai_usage(p_sub_account_id uuid, p_job_id uuid, p_project_id uuid, p_job_type text, p_provider text, p_model text,
  p_in int, p_out int, p_cache_read int, p_cache_write int, p_images int, p_quality text, p_batch boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid; v_price public.ai_price_book; v_cost numeric; v_spend numeric; v_cap numeric; v_month text := to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM'); v_warn boolean := false;
BEGIN
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account_id;
  IF v_agency IS NULL OR NOT (app.can(p_sub_account_id, 'project_studio.generate') OR app.platform_sub_access(p_sub_account_id)) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_job_type NOT IN ('copy', 'page_build', 'image', 'vision_qa') OR least(p_in, p_out, p_cache_read, p_cache_write, p_images) < 0 THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  v_price := app.ai_price(v_agency, p_provider, p_model);
  v_cost := CASE WHEN v_price.id IS NULL THEN 0 ELSE app.ai_cost(v_price, p_in, p_out, p_cache_read, p_cache_write, p_images, p_quality, coalesce(p_batch, false)) END;
  INSERT INTO public.ai_usage_events (agency_id, sub_account_id, job_id, project_id, user_id, job_type, provider, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
    image_count, quality, batch, cost_usd, price_id)
  VALUES (v_agency, p_sub_account_id, p_job_id, p_project_id, auth.uid(), p_job_type, p_provider, p_model, coalesce(p_in, 0), coalesce(p_out, 0), coalesce(p_cache_read, 0), coalesce(p_cache_write, 0),
    coalesce(p_images, 0), p_quality, CASE WHEN p_batch THEN 1 ELSE 0 END, v_cost, v_price.id);
  v_spend := app.ai_month_spend(p_sub_account_id);
  SELECT monthly_cap_usd INTO v_cap FROM public.ai_budgets WHERE sub_account_id = p_sub_account_id;
  IF v_cap IS NOT NULL AND v_spend >= v_cap * 0.8 THEN
    UPDATE public.ai_budgets SET warned_month = v_month WHERE sub_account_id = p_sub_account_id AND warned_month IS DISTINCT FROM v_month RETURNING true INTO v_warn;
  END IF;
  RETURN jsonb_build_object('cost', v_cost, 'spend', v_spend, 'cap', v_cap, 'warn_now', coalesce(v_warn, false), 'priced', v_price.id IS NOT NULL);
END; $$;
--> statement-breakpoint
-- Who to email when a budget crosses 80%: the agency's owners (billing.manage).
CREATE FUNCTION app.ai_budget_recipients(p_sub_account_id uuid) RETURNS TABLE (email text, account_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT DISTINCT p.email, s.name FROM public.sub_accounts s
  JOIN public.memberships m ON m.agency_id = s.agency_id AND m.sub_account_id IS NULL AND m.status = 'active'
  JOIN public.role_permissions rp ON rp.role_id = m.role_id AND rp.permission_key = 'billing.manage'
  JOIN public.profiles p ON p.id = m.user_id
  WHERE s.id = p_sub_account_id AND p.email IS NOT NULL AND app.can_access_sub_account(p_sub_account_id);
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.save_agency_ai_key(uuid, text, text, text), app.get_agency_ai_key(uuid, text), app.set_ai_routing(uuid, text, text, text), app.ai_price(uuid, text, text),
  app.set_ai_price(uuid, text, text, numeric, numeric, numeric, numeric, jsonb, numeric), app.ai_cost(public.ai_price_book, int, int, int, int, int, text, boolean), app.ai_month_spend(uuid),
  app.ai_budget_status(uuid), app.ai_check_budget(uuid), app.set_ai_budget(uuid, numeric),
  app.record_ai_usage(uuid, uuid, uuid, text, text, text, int, int, int, int, int, text, boolean), app.ai_budget_recipients(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.save_agency_ai_key(uuid, text, text, text), app.get_agency_ai_key(uuid, text), app.set_ai_routing(uuid, text, text, text),
  app.set_ai_price(uuid, text, text, numeric, numeric, numeric, numeric, jsonb, numeric), app.ai_budget_status(uuid), app.ai_check_budget(uuid), app.set_ai_budget(uuid, numeric),
  app.record_ai_usage(uuid, uuid, uuid, text, text, text, int, int, int, int, int, text, boolean), app.ai_budget_recipients(uuid) TO authenticated;
