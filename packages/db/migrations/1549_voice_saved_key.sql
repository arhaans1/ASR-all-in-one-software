ALTER TABLE "ai_voice_keys" ADD COLUMN "saved_key" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- ── A voice provider on the key already saved in AI settings (docs/AI-BRAIN.md "Voice providers") ──
GRANT SELECT (saved_key) ON public.ai_voice_keys TO authenticated;
--> statement-breakpoint
-- As before (1542), and a pasted key is never the saved one.
CREATE OR REPLACE FUNCTION app.ai_voice_key_save(p_agency uuid, p_sub uuid, p_provider text, p_encrypted text, p_hint text, p_model text, p_voice text) RETURNS uuid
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
      saved_key = k.saved_key AND p_encrypted IS NULL,
      created_by = CASE WHEN p_encrypted IS NULL THEN k.created_by ELSE auth.uid() END WHERE k.id = v_id;
  END IF;
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- The owner's own saved AI key does the voice too: an agency's for the agency, an account's for that account. Still sealed, and it never leaves the database here.
CREATE FUNCTION app.ai_voice_key_use_saved(p_agency uuid, p_sub uuid, p_provider text, p_model text, p_voice text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_sealed text;
  v_hint text;
  v_id uuid;
BEGIN
  IF NOT coalesce(app.ai_voice_key_can_set(p_agency, p_sub), false) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p_provider IS DISTINCT FROM 'xai' THEN RAISE EXCEPTION 'that provider needs its own key' USING ERRCODE = '22023'; END IF;
  IF p_sub IS NULL THEN
    SELECT a.encrypted_key, a.key_hint INTO v_sealed, v_hint FROM public.agency_ai_keys a WHERE a.agency_id = p_agency AND a.provider = p_provider FOR SHARE;
  ELSE
    SELECT c.encrypted_key, c.key_hint INTO v_sealed, v_hint FROM public.ai_credentials c WHERE c.sub_account_id = p_sub AND c.provider = p_provider FOR SHARE;
  END IF;
  IF v_sealed IS NULL THEN RAISE EXCEPTION 'there''s no saved xAI key any more: paste one here' USING ERRCODE = '22023'; END IF;
  v_id := app.ai_voice_key_save(p_agency, p_sub, p_provider, v_sealed, v_hint, p_model, p_voice);
  UPDATE public.ai_voice_keys SET saved_key = true WHERE id = v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- Replacing the saved key in AI settings replaces it for calls; removing it there stops them using it (the next voice provider, if any, takes over).
CREATE FUNCTION app.ai_voice_key_follow() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_sub uuid := CASE WHEN TG_TABLE_NAME = 'ai_credentials' THEN (to_jsonb(OLD) ->> 'sub_account_id')::uuid END;
  v_used boolean;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    UPDATE public.ai_voice_keys k SET encrypted_key = NEW.encrypted_key, key_hint = left(NEW.key_hint, 8), provider_ref = '{}'::jsonb
    WHERE k.agency_id = NEW.agency_id AND k.sub_account_id IS NOT DISTINCT FROM v_sub AND k.provider = NEW.provider AND k.saved_key;
    RETURN NULL;
  END IF;
  DELETE FROM public.ai_voice_keys k WHERE k.agency_id = OLD.agency_id AND k.sub_account_id IS NOT DISTINCT FROM v_sub AND k.provider = OLD.provider AND k.saved_key RETURNING k.in_use INTO v_used;
  IF v_used THEN
    UPDATE public.ai_voice_keys SET in_use = true
    WHERE id = (SELECT k.id FROM public.ai_voice_keys k WHERE k.agency_id = OLD.agency_id AND k.sub_account_id IS NOT DISTINCT FROM v_sub ORDER BY k.updated_at DESC, k.id LIMIT 1);
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER voice_key_follow AFTER UPDATE OF encrypted_key OR DELETE ON public.agency_ai_keys FOR EACH ROW EXECUTE FUNCTION app.ai_voice_key_follow();
--> statement-breakpoint
CREATE TRIGGER voice_key_follow AFTER UPDATE OF encrypted_key OR DELETE ON public.ai_credentials FOR EACH ROW EXECUTE FUNCTION app.ai_voice_key_follow();
--> statement-breakpoint
-- Client accounts that have the Account Manager on while no voice provider is in use for them, so their clients don't see it. For the agency's team (who may not read the keys).
CREATE FUNCTION app.voice_accounts_without_key(p_agency uuid) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(array_agg(s.id ORDER BY s.name), '{}') FROM public.sub_accounts s
  WHERE s.agency_id = p_agency AND s.status = 'active' AND s.deleted_at IS NULL AND app.ai_agent_on(s.id, 'voice') AND (app.is_agency_member(p_agency) OR app.comm_team_on(s.id))
    AND NOT EXISTS (SELECT 1 FROM public.ai_voice_keys k WHERE k.agency_id = p_agency AND k.in_use AND (k.sub_account_id IS NULL OR k.sub_account_id = s.id));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.ai_voice_key_use_saved(uuid, uuid, text, text, text), app.ai_voice_key_follow(), app.voice_accounts_without_key(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.ai_voice_key_use_saved(uuid, uuid, text, text, text), app.voice_accounts_without_key(uuid) TO authenticated;
