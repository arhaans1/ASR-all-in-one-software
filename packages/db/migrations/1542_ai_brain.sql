CREATE TABLE "ai_agent_account_access" (
	"sub_account_id" uuid PRIMARY KEY NOT NULL,
	"agency_id" uuid NOT NULL,
	"voice" boolean DEFAULT false NOT NULL,
	"assistant" boolean DEFAULT false NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_agent_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"product" text NOT NULL,
	"source_id" uuid,
	"user_id" uuid,
	"tool" text NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"args" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ok" boolean DEFAULT true NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_agent_actions_product_check" CHECK ("ai_agent_actions"."product" in ('voice', 'assistant', 'autopilot')),
	CONSTRAINT "ai_agent_actions_lengths_check" CHECK (char_length("ai_agent_actions"."tool") between 1 and 80 and char_length("ai_agent_actions"."summary") <= 500 and char_length("ai_agent_actions"."error") <= 500 and pg_column_size("ai_agent_actions"."args") <= 20000)
);
--> statement-breakpoint
CREATE TABLE "ai_agent_agency_access" (
	"agency_id" uuid PRIMARY KEY NOT NULL,
	"voice" boolean DEFAULT false NOT NULL,
	"assistant" boolean DEFAULT false NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_brain_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brain_id" uuid NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid,
	"title" text NOT NULL,
	"content" text NOT NULL,
	"media_asset_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_brain_documents_lengths_check" CHECK (char_length("ai_brain_documents"."title") between 1 and 200 and char_length("ai_brain_documents"."content") between 1 and 100000)
);
--> statement-breakpoint
CREATE TABLE "ai_brains" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid,
	"display_name" text DEFAULT '' NOT NULL,
	"avatar_url" text DEFAULT '' NOT NULL,
	"persona_name" text DEFAULT '' NOT NULL,
	"language" text DEFAULT 'hinglish' NOT NULL,
	"greeting" text DEFAULT '' NOT NULL,
	"call_notice" text DEFAULT '' NOT NULL,
	"speaking_style" text DEFAULT '' NOT NULL,
	"natural_tips" text DEFAULT '' NOT NULL,
	"culture" text DEFAULT '' NOT NULL,
	"brand_voice" text DEFAULT '' NOT NULL,
	"business_info" text DEFAULT '' NOT NULL,
	"offers" text DEFAULT '' NOT NULL,
	"dos" text DEFAULT '' NOT NULL,
	"donts" text DEFAULT '' NOT NULL,
	"phrases" text DEFAULT '' NOT NULL,
	"faqs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"max_call_minutes" integer DEFAULT 20 NOT NULL,
	"monthly_minutes" integer,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_brains_language_check" CHECK ("ai_brains"."language" in ('hinglish', 'hindi', 'english')),
	CONSTRAINT "ai_brains_minutes_check" CHECK ("ai_brains"."max_call_minutes" between 1 and 60 and ("ai_brains"."monthly_minutes" is null or "ai_brains"."monthly_minutes" between 0 and 100000)),
	CONSTRAINT "ai_brains_avatar_check" CHECK ("ai_brains"."avatar_url" = '' or "ai_brains"."avatar_url" ~ '^https://'),
	CONSTRAINT "ai_brains_lengths_check" CHECK (char_length("ai_brains"."display_name") <= 60 and char_length("ai_brains"."persona_name") <= 60 and char_length("ai_brains"."greeting") <= 500 and char_length("ai_brains"."call_notice") <= 300 and char_length("ai_brains"."avatar_url") <= 2000 and greatest(char_length("ai_brains"."speaking_style"), char_length("ai_brains"."natural_tips"), char_length("ai_brains"."culture"), char_length("ai_brains"."brand_voice"), char_length("ai_brains"."dos"), char_length("ai_brains"."donts"), char_length("ai_brains"."phrases")) <= 4000 and greatest(char_length("ai_brains"."business_info"), char_length("ai_brains"."offers")) <= 20000 and jsonb_typeof("ai_brains"."faqs") = 'array' and pg_column_size("ai_brains"."faqs") <= 200000)
);
--> statement-breakpoint
CREATE TABLE "ai_voice_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid,
	"provider" text NOT NULL,
	"encrypted_key" text NOT NULL,
	"key_hint" text DEFAULT '' NOT NULL,
	"model" text DEFAULT '' NOT NULL,
	"voice" text DEFAULT '' NOT NULL,
	"provider_ref" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"in_use" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_voice_keys_provider_check" CHECK ("ai_voice_keys"."provider" ~ '^[a-z][a-z0-9_]{1,30}$'),
	CONSTRAINT "ai_voice_keys_sealed_check" CHECK ("ai_voice_keys"."encrypted_key" ~ '^v1\.'),
	CONSTRAINT "ai_voice_keys_lengths_check" CHECK (char_length("ai_voice_keys"."key_hint") <= 8 and char_length("ai_voice_keys"."model") <= 100 and char_length("ai_voice_keys"."voice") <= 100)
);
--> statement-breakpoint
ALTER TABLE "ai_agent_account_access" ADD CONSTRAINT "ai_agent_account_access_updated_by_profiles_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_agent_account_access" ADD CONSTRAINT "ai_agent_account_access_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_agent_actions" ADD CONSTRAINT "ai_agent_actions_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_agent_actions" ADD CONSTRAINT "ai_agent_actions_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_agent_agency_access" ADD CONSTRAINT "ai_agent_agency_access_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_agent_agency_access" ADD CONSTRAINT "ai_agent_agency_access_updated_by_profiles_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_brain_documents" ADD CONSTRAINT "ai_brain_documents_brain_id_ai_brains_id_fk" FOREIGN KEY ("brain_id") REFERENCES "public"."ai_brains"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_brain_documents" ADD CONSTRAINT "ai_brain_documents_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_brain_documents" ADD CONSTRAINT "ai_brain_documents_media_asset_id_media_assets_id_fk" FOREIGN KEY ("media_asset_id") REFERENCES "public"."media_assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_brain_documents" ADD CONSTRAINT "ai_brain_documents_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_brain_documents" ADD CONSTRAINT "ai_brain_documents_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_brains" ADD CONSTRAINT "ai_brains_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_brains" ADD CONSTRAINT "ai_brains_updated_by_profiles_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_brains" ADD CONSTRAINT "ai_brains_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_voice_keys" ADD CONSTRAINT "ai_voice_keys_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_voice_keys" ADD CONSTRAINT "ai_voice_keys_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_voice_keys" ADD CONSTRAINT "ai_voice_keys_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_agent_account_access_agency_idx" ON "ai_agent_account_access" USING btree ("agency_id");--> statement-breakpoint
CREATE INDEX "ai_agent_actions_sub_account_idx" ON "ai_agent_actions" USING btree ("sub_account_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ai_agent_actions_agency_idx" ON "ai_agent_actions" USING btree ("agency_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ai_agent_actions_source_idx" ON "ai_agent_actions" USING btree ("source_id");--> statement-breakpoint
CREATE INDEX "ai_brain_documents_brain_idx" ON "ai_brain_documents" USING btree ("brain_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_brain_documents_sub_account_idx" ON "ai_brain_documents" USING btree ("sub_account_id");--> statement-breakpoint
CREATE INDEX "ai_brain_documents_agency_idx" ON "ai_brain_documents" USING btree ("agency_id");--> statement-breakpoint
CREATE INDEX "ai_brain_documents_media_idx" ON "ai_brain_documents" USING btree ("media_asset_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_brains_agency_key" ON "ai_brains" USING btree ("agency_id") WHERE sub_account_id is null;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_brains_sub_account_key" ON "ai_brains" USING btree ("sub_account_id") WHERE sub_account_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_voice_keys_agency_provider_key" ON "ai_voice_keys" USING btree ("agency_id","provider") WHERE sub_account_id is null;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_voice_keys_sub_account_provider_key" ON "ai_voice_keys" USING btree ("sub_account_id","provider") WHERE sub_account_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_voice_keys_agency_in_use_key" ON "ai_voice_keys" USING btree ("agency_id") WHERE sub_account_id is null and in_use;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_voice_keys_sub_account_in_use_key" ON "ai_voice_keys" USING btree ("sub_account_id") WHERE sub_account_id is not null and in_use;--> statement-breakpoint
-- ── Who may use each product ──
-- Off unless both say on: the super admin for the agency, and the agency for the account. No row is off.
CREATE FUNCTION app.ai_agent_agency_on(p_agency uuid, p_product text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.ai_agent_agency_access g JOIN public.agencies a ON a.id = g.agency_id
    WHERE g.agency_id = p_agency AND a.deleted_at IS NULL AND CASE p_product WHEN 'voice' THEN g.voice WHEN 'assistant' THEN g.assistant ELSE false END);
$$;
--> statement-breakpoint
CREATE FUNCTION app.ai_agent_on(p_sub uuid, p_product text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.sub_accounts s JOIN public.ai_agent_account_access x ON x.sub_account_id = s.id
    WHERE s.id = p_sub AND s.deleted_at IS NULL AND CASE p_product WHEN 'voice' THEN x.voice WHEN 'assistant' THEN x.assistant ELSE false END
      AND app.ai_agent_agency_on(s.agency_id, p_product));
$$;
--> statement-breakpoint
-- Who trains the agency's agent, keeps its keys and picks its accounts: the same people as the agency's other AI keys.
CREATE FUNCTION app.ai_agent_can_set(p_agency uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT auth.uid() IS NOT NULL AND (app.is_platform_owner() OR app.can_agency(p_agency, 'ai_settings.manage'));
$$;
--> statement-breakpoint
CREATE FUNCTION app.ai_agent_set_agency_access(p_agency uuid, p_product text, p_on boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = auth.uid() AND a.role <> 'support') THEN RAISE EXCEPTION 'only super admins can change this' USING ERRCODE = '42501'; END IF;
  IF p_on IS NULL OR p_product IS NULL OR p_product NOT IN ('voice', 'assistant') OR NOT EXISTS (SELECT 1 FROM public.agencies a WHERE a.id = p_agency AND a.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'that agency doesn''t exist' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.ai_agent_agency_access (agency_id, voice, assistant, updated_by) VALUES (p_agency, p_product = 'voice' AND p_on, p_product = 'assistant' AND p_on, auth.uid())
  ON CONFLICT (agency_id) DO UPDATE SET voice = CASE p_product WHEN 'voice' THEN p_on ELSE ai_agent_agency_access.voice END,
    assistant = CASE p_product WHEN 'assistant' THEN p_on ELSE ai_agent_agency_access.assistant END, updated_by = EXCLUDED.updated_by;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.ai_agent_set_account_access(p_agency uuid, p_product text, p_changes jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT coalesce(app.ai_agent_can_set(p_agency), false) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p_product IS NULL OR p_product NOT IN ('voice', 'assistant') THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_changes) AS x(id uuid, enabled boolean) WHERE x.enabled IS NULL
      OR NOT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = x.id AND s.agency_id = p_agency AND s.deleted_at IS NULL)
      OR app.client_hidden_from(x.id, auth.uid())) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_changes) AS x(id uuid, enabled boolean) WHERE x.enabled) AND NOT app.ai_agent_agency_on(p_agency, p_product) THEN
    RAISE EXCEPTION 'this isn''t turned on for your agency yet' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.ai_agent_account_access (sub_account_id, agency_id, voice, assistant, updated_by)
  SELECT x.id, p_agency, p_product = 'voice' AND bool_and(x.enabled), p_product = 'assistant' AND bool_and(x.enabled), auth.uid()
  FROM jsonb_to_recordset(p_changes) AS x(id uuid, enabled boolean) GROUP BY x.id
  ON CONFLICT (sub_account_id) DO UPDATE SET voice = CASE p_product WHEN 'voice' THEN EXCLUDED.voice ELSE ai_agent_account_access.voice END,
    assistant = CASE p_product WHEN 'assistant' THEN EXCLUDED.assistant ELSE ai_agent_account_access.assistant END, updated_by = EXCLUDED.updated_by;
END; $$;
--> statement-breakpoint
-- What this account has, for its own people too (they can't read the switches themselves).
CREATE FUNCTION app.ai_agent_products(p_sub uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN app.can_access_sub_account(p_sub) THEN jsonb_build_object('voice', app.ai_agent_on(p_sub, 'voice'), 'assistant', app.ai_agent_on(p_sub, 'assistant')) END;
$$;
--> statement-breakpoint
-- Super admins: what each agency has; nothing for anyone else.
CREATE FUNCTION app.ai_agent_agencies() RETURNS TABLE (agency_id uuid, voice boolean, assistant boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT g.agency_id, g.voice, g.assistant FROM public.ai_agent_agency_access g WHERE EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = auth.uid());
$$;
--> statement-breakpoint
-- ── Voice keys ──
-- p_sub null: the agency's. A new key starts in use when there's no other; saving without a key changes its model and voice.
CREATE FUNCTION app.ai_voice_key_can_set(p_agency uuid, p_sub uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN p_sub IS NULL THEN app.ai_agent_can_set(p_agency)
    ELSE app.can_manage_sub_account(p_sub) AND app.ai_agent_on(p_sub, 'voice') AND EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = p_sub AND s.agency_id = p_agency) END;
$$;
--> statement-breakpoint
CREATE FUNCTION app.ai_voice_key_save(p_agency uuid, p_sub uuid, p_provider text, p_encrypted text, p_hint text, p_model text, p_voice text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_id uuid;
BEGIN
  IF NOT coalesce(app.ai_voice_key_can_set(p_agency, p_sub), false) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ai_voice_keys:' || coalesce(p_sub, p_agency)::text, 0));
  SELECT k.id INTO v_id FROM public.ai_voice_keys k WHERE k.agency_id = p_agency AND k.sub_account_id IS NOT DISTINCT FROM p_sub AND k.provider = p_provider FOR UPDATE;
  IF v_id IS NULL THEN
    IF p_encrypted IS NULL THEN RAISE EXCEPTION 'paste the API key first' USING ERRCODE = '22023'; END IF;
    INSERT INTO public.ai_voice_keys (agency_id, sub_account_id, provider, encrypted_key, key_hint, model, voice, in_use, created_by)
    VALUES (p_agency, p_sub, p_provider, p_encrypted, left(coalesce(p_hint, ''), 8), coalesce(p_model, ''), coalesce(p_voice, ''),
      NOT EXISTS (SELECT 1 FROM public.ai_voice_keys k WHERE k.agency_id = p_agency AND k.sub_account_id IS NOT DISTINCT FROM p_sub AND k.in_use), auth.uid())
    RETURNING id INTO v_id;
  ELSE
    -- Another key may be another account there: what the adapter kept about the old one goes.
    UPDATE public.ai_voice_keys k SET model = coalesce(p_model, k.model), voice = coalesce(p_voice, k.voice), encrypted_key = coalesce(p_encrypted, k.encrypted_key),
      key_hint = CASE WHEN p_encrypted IS NULL THEN k.key_hint ELSE left(coalesce(p_hint, ''), 8) END,
      provider_ref = CASE WHEN p_encrypted IS NULL THEN k.provider_ref ELSE '{}'::jsonb END,
      created_by = CASE WHEN p_encrypted IS NULL THEN k.created_by ELSE auth.uid() END WHERE k.id = v_id;
  END IF;
  RETURN v_id;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.ai_voice_key_use(p_agency uuid, p_sub uuid, p_provider text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT coalesce(app.ai_voice_key_can_set(p_agency, p_sub), false) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ai_voice_keys:' || coalesce(p_sub, p_agency)::text, 0));
  IF NOT EXISTS (SELECT 1 FROM public.ai_voice_keys k WHERE k.agency_id = p_agency AND k.sub_account_id IS NOT DISTINCT FROM p_sub AND k.provider = p_provider) THEN
    RAISE EXCEPTION 'paste the API key first' USING ERRCODE = '22023';
  END IF;
  UPDATE public.ai_voice_keys k SET in_use = false WHERE k.agency_id = p_agency AND k.sub_account_id IS NOT DISTINCT FROM p_sub AND k.in_use AND k.provider <> p_provider;
  UPDATE public.ai_voice_keys k SET in_use = true WHERE k.agency_id = p_agency AND k.sub_account_id IS NOT DISTINCT FROM p_sub AND k.provider = p_provider AND NOT k.in_use;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.ai_voice_key_remove(p_agency uuid, p_sub uuid, p_provider text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_used boolean;
BEGIN
  -- An account whose product was turned off can still take its own key away.
  IF NOT coalesce(CASE WHEN p_sub IS NULL THEN app.ai_agent_can_set(p_agency) ELSE app.can_manage_sub_account(p_sub) END, false) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ai_voice_keys:' || coalesce(p_sub, p_agency)::text, 0));
  DELETE FROM public.ai_voice_keys k WHERE k.agency_id = p_agency AND k.sub_account_id IS NOT DISTINCT FROM p_sub AND k.provider = p_provider RETURNING k.in_use INTO v_used;
  IF v_used THEN
    UPDATE public.ai_voice_keys SET in_use = true WHERE id = (SELECT k.id FROM public.ai_voice_keys k WHERE k.agency_id = p_agency AND k.sub_account_id IS NOT DISTINCT FROM p_sub ORDER BY k.updated_at DESC, k.id LIMIT 1);
  END IF;
END; $$;
--> statement-breakpoint
-- ── For the server's own steps (app_service) ──
-- The sealed key for a call: the account's own, else its agency's.
CREATE FUNCTION app.ai_voice_key_for(p_agency uuid, p_sub uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', k.id, 'source', CASE WHEN k.sub_account_id IS NULL THEN 'agency' ELSE 'account' END, 'provider', k.provider, 'model', k.model, 'voice', k.voice, 'sealed', k.encrypted_key, 'ref', k.provider_ref)
  FROM public.ai_voice_keys k WHERE k.agency_id = p_agency AND k.in_use AND (k.sub_account_id IS NULL OR k.sub_account_id = p_sub) ORDER BY k.sub_account_id IS NULL LIMIT 1;
$$;
--> statement-breakpoint
CREATE FUNCTION app.ai_voice_key_ref(p_id uuid, p_ref jsonb) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$ UPDATE public.ai_voice_keys SET provider_ref = coalesce(p_ref, '{}'::jsonb) WHERE id = p_id; $$;
--> statement-breakpoint
-- A brain with its documents. p_sub null: the agency's.
CREATE FUNCTION app.ai_brain_load(p_agency uuid, p_sub uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT to_jsonb(b) || jsonb_build_object('documents', coalesce((SELECT jsonb_agg(jsonb_build_object('id', d.id, 'title', d.title, 'content', d.content) ORDER BY d.created_at, d.id) FROM public.ai_brain_documents d WHERE d.brain_id = b.id), '[]'::jsonb))
  FROM public.ai_brains b WHERE b.agency_id = p_agency AND b.sub_account_id IS NOT DISTINCT FROM p_sub;
$$;
--> statement-breakpoint
CREATE FUNCTION app.ai_agent_log(p_sub uuid, p_product text, p_source uuid, p_user uuid, p_tool text, p_summary text, p_args jsonb, p_ok boolean, p_error text) RETURNS uuid
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.ai_agent_actions (agency_id, sub_account_id, product, source_id, user_id, tool, summary, args, ok, error)
  SELECT s.agency_id, s.id, p_product, p_source, p_user, left(p_tool, 80), left(coalesce(p_summary, ''), 500),
    CASE WHEN pg_column_size(coalesce(p_args, '{}'::jsonb)) > 20000 THEN '{"cut": true}'::jsonb ELSE coalesce(p_args, '{}'::jsonb) END, coalesce(p_ok, true), left(p_error, 500)
  FROM public.sub_accounts s WHERE s.id = p_sub RETURNING id;
$$;
--> statement-breakpoint
-- ── Rows ──
ALTER TABLE public.ai_agent_agency_access ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.ai_agent_account_access ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.ai_brains ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.ai_brain_documents ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.ai_voice_keys ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.ai_agent_actions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.ai_agent_agency_access, public.ai_agent_account_access, public.ai_brains, public.ai_brain_documents, public.ai_voice_keys, public.ai_agent_actions FROM anon, public;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.ai_agent_agency_access, public.ai_agent_account_access, public.ai_agent_actions FROM authenticated;
--> statement-breakpoint
-- Sealed keys are never readable, and keys are written only through the functions above.
REVOKE ALL ON public.ai_voice_keys FROM authenticated;
--> statement-breakpoint
GRANT SELECT (id, agency_id, sub_account_id, provider, key_hint, model, voice, in_use, created_by, created_at, updated_at) ON public.ai_voice_keys TO authenticated;
--> statement-breakpoint
CREATE POLICY ai_agent_agency_access_select ON public.ai_agent_agency_access FOR SELECT TO authenticated USING (app.is_agency_member(agency_id));
--> statement-breakpoint
CREATE POLICY ai_agent_account_access_select ON public.ai_agent_account_access FOR SELECT TO authenticated USING (app.is_agency_member(agency_id));
--> statement-breakpoint
CREATE POLICY ai_brains_select ON public.ai_brains FOR SELECT TO authenticated
USING (CASE WHEN sub_account_id IS NULL THEN app.is_agency_member(agency_id) ELSE app.can_manage_sub_account(sub_account_id) END);
--> statement-breakpoint
CREATE POLICY ai_brains_insert ON public.ai_brains FOR INSERT TO authenticated
WITH CHECK (CASE WHEN sub_account_id IS NULL THEN app.ai_agent_can_set(agency_id) ELSE app.can_manage_sub_account(sub_account_id) AND app.ai_agent_on(sub_account_id, 'assistant') END);
--> statement-breakpoint
CREATE POLICY ai_brains_update ON public.ai_brains FOR UPDATE TO authenticated
USING (CASE WHEN sub_account_id IS NULL THEN app.ai_agent_can_set(agency_id) ELSE app.can_manage_sub_account(sub_account_id) END)
WITH CHECK (CASE WHEN sub_account_id IS NULL THEN app.ai_agent_can_set(agency_id) ELSE app.can_manage_sub_account(sub_account_id) AND app.ai_agent_on(sub_account_id, 'assistant') END);
--> statement-breakpoint
CREATE POLICY ai_brain_documents_select ON public.ai_brain_documents FOR SELECT TO authenticated
USING (CASE WHEN sub_account_id IS NULL THEN app.is_agency_member(agency_id) ELSE app.can_manage_sub_account(sub_account_id) END);
--> statement-breakpoint
-- A document belongs to the same agency and account as its brain, and comes only from a file the person can open.
CREATE POLICY ai_brain_documents_insert ON public.ai_brain_documents FOR INSERT TO authenticated
WITH CHECK (CASE WHEN sub_account_id IS NULL THEN app.ai_agent_can_set(agency_id) ELSE app.can_manage_sub_account(sub_account_id) AND app.ai_agent_on(sub_account_id, 'assistant') END
  AND EXISTS (SELECT 1 FROM public.ai_brains b WHERE b.id = brain_id AND b.agency_id = ai_brain_documents.agency_id AND b.sub_account_id IS NOT DISTINCT FROM ai_brain_documents.sub_account_id)
  AND (media_asset_id IS NULL OR EXISTS (SELECT 1 FROM public.media_assets m WHERE m.id = media_asset_id AND m.agency_id = ai_brain_documents.agency_id AND (ai_brain_documents.sub_account_id IS NULL OR m.sub_account_id = ai_brain_documents.sub_account_id))));
--> statement-breakpoint
CREATE POLICY ai_brain_documents_delete ON public.ai_brain_documents FOR DELETE TO authenticated
USING (CASE WHEN sub_account_id IS NULL THEN app.ai_agent_can_set(agency_id) ELSE app.can_manage_sub_account(sub_account_id) END);
--> statement-breakpoint
REVOKE UPDATE, TRUNCATE ON public.ai_brain_documents FROM authenticated;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON public.ai_brains FROM authenticated;
--> statement-breakpoint
CREATE POLICY ai_voice_keys_select ON public.ai_voice_keys FOR SELECT TO authenticated
USING (CASE WHEN sub_account_id IS NULL THEN app.ai_agent_can_set(agency_id) ELSE app.can_manage_sub_account(sub_account_id) END);
--> statement-breakpoint
-- The agency's team on that client reads everything; the client's people the Assistant's: their own, or all of it for their admins.
CREATE POLICY ai_agent_actions_select ON public.ai_agent_actions FOR SELECT TO authenticated
USING (app.comm_team_on(sub_account_id) OR (product <> 'voice' AND app.can_access_sub_account(sub_account_id) AND (user_id = (SELECT auth.uid()) OR app.can_manage_sub_account(sub_account_id))));
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.ai_agent_agency_access FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.ai_agent_account_access FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.ai_brains FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.ai_brain_documents FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.ai_voice_keys FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.ai_agent_agency_access FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.ai_agent_account_access FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.ai_brains FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.ai_brain_documents FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.ai_voice_keys FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.ai_agent_agency_on(uuid, text), app.ai_agent_on(uuid, text), app.ai_agent_can_set(uuid), app.ai_agent_set_agency_access(uuid, text, boolean),
  app.ai_agent_set_account_access(uuid, text, jsonb), app.ai_agent_products(uuid), app.ai_agent_agencies(), app.ai_voice_key_can_set(uuid, uuid),
  app.ai_voice_key_save(uuid, uuid, text, text, text, text, text), app.ai_voice_key_use(uuid, uuid, text), app.ai_voice_key_remove(uuid, uuid, text),
  app.ai_voice_key_for(uuid, uuid), app.ai_voice_key_ref(uuid, jsonb), app.ai_brain_load(uuid, uuid),
  app.ai_agent_log(uuid, text, uuid, uuid, text, text, jsonb, boolean, text) FROM public, anon, authenticated;
--> statement-breakpoint
-- The policies call the first three as the person.
GRANT EXECUTE ON FUNCTION app.ai_agent_agency_on(uuid, text), app.ai_agent_on(uuid, text), app.ai_agent_can_set(uuid), app.ai_agent_set_agency_access(uuid, text, boolean),
  app.ai_agent_set_account_access(uuid, text, jsonb), app.ai_agent_products(uuid), app.ai_agent_agencies(),
  app.ai_voice_key_save(uuid, uuid, text, text, text, text, text), app.ai_voice_key_use(uuid, uuid, text), app.ai_voice_key_remove(uuid, uuid, text) TO authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.ai_agent_on(uuid, text), app.ai_agent_agency_on(uuid, text), app.ai_voice_key_for(uuid, uuid), app.ai_voice_key_ref(uuid, jsonb), app.ai_brain_load(uuid, uuid),
  app.ai_agent_log(uuid, text, uuid, uuid, text, text, jsonb, boolean, text) TO app_service;
--> statement-breakpoint
-- ── Who starts with it ──
-- ASR Media Pro, and only the Meta App Review Demo account for live testing. Everyone else is off.
INSERT INTO public.ai_agent_agency_access (agency_id, voice, assistant) SELECT a.id, true, true FROM public.agencies a WHERE a.id = 'fd0d9f97-02c7-4c59-9c75-62238ebedd3a' ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO public.ai_agent_account_access (sub_account_id, agency_id, voice, assistant)
SELECT s.id, s.agency_id, true, true FROM public.sub_accounts s WHERE s.id = 'ac941944-0b1b-4f23-a0f2-73196937a76a' AND s.agency_id = 'fd0d9f97-02c7-4c59-9c75-62238ebedd3a' ON CONFLICT DO NOTHING;
