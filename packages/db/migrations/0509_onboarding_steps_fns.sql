-- Onboarding steps per agency (docs/ONBOARDING-REVAMP.md §9): the checklist a managed client works through before the
-- project starts. NULL means the built-in steps (packages/core/src/onboarding-steps.ts). The built-in kinds keep their
-- fixed task keys (the onboarding form ticks them); "link" and "custom" steps get step_<slug> keys and the client ticks
-- them. Required steps become the project's onboarding tasks, which lock the Project overview for the client.
CREATE FUNCTION app.onboarding_steps_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v jsonb; v_kind text; v_key text; v_want text; v_keys text[] := '{}';
BEGIN
  IF NEW.onboarding_steps IS NULL THEN RETURN NEW; END IF;
  IF jsonb_typeof(NEW.onboarding_steps) <> 'array' THEN RAISE EXCEPTION 'onboarding steps are a list' USING ERRCODE = '22023'; END IF;
  IF jsonb_array_length(NEW.onboarding_steps) > 30 THEN RAISE EXCEPTION 'up to 30 onboarding steps' USING ERRCODE = '22023'; END IF;
  FOR v IN SELECT * FROM jsonb_array_elements(NEW.onboarding_steps) LOOP
    IF jsonb_typeof(v) <> 'object' THEN RAISE EXCEPTION 'each onboarding step is an object' USING ERRCODE = '22023'; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(v) k WHERE k NOT IN ('key', 'kind', 'name', 'required', 'url', 'help')) THEN
      RAISE EXCEPTION 'unknown onboarding step field' USING ERRCODE = '22023';
    END IF;
    v_kind := v->>'kind';
    v_key := v->>'key';
    IF v_kind IS NULL OR v_kind NOT IN ('form', 'logo', 'photos', 'testimonials', 'meta', 'payment', 'domain', 'link', 'custom') THEN
      RAISE EXCEPTION 'unknown onboarding step kind' USING ERRCODE = '22023';
    END IF;
    v_want := CASE v_kind
      WHEN 'form' THEN 'fill_worksheet' WHEN 'logo' THEN 'upload_logo' WHEN 'photos' THEN 'upload_images'
      WHEN 'testimonials' THEN 'upload_testimonials' WHEN 'meta' THEN 'meta_access' WHEN 'payment' THEN 'payment_gateway'
      WHEN 'domain' THEN 'domain_access' ELSE v_key END;
    IF v_key IS NULL OR v_key IS DISTINCT FROM v_want OR (v_kind IN ('link', 'custom') AND v_key !~ '^step_[a-z0-9_]{1,40}$') THEN
      RAISE EXCEPTION 'an onboarding step''s key doesn''t match its kind' USING ERRCODE = '22023';
    END IF;
    IF v_key = ANY (v_keys) THEN RAISE EXCEPTION 'each onboarding step can be listed once' USING ERRCODE = '22023'; END IF;
    v_keys := v_keys || v_key;
    IF jsonb_typeof(v->'name') IS DISTINCT FROM 'string' OR length(btrim(v->>'name')) NOT BETWEEN 1 AND 120 THEN
      RAISE EXCEPTION 'name every onboarding step (up to 120 characters)' USING ERRCODE = '22023';
    END IF;
    IF jsonb_typeof(v->'required') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'required is true or false' USING ERRCODE = '22023'; END IF;
    IF v_kind = 'link' THEN
      IF jsonb_typeof(v->'url') IS DISTINCT FROM 'string' OR v->>'url' !~ '^https://\S{3,}$' OR length(v->>'url') > 1000 THEN
        RAISE EXCEPTION 'a link step needs an https:// link' USING ERRCODE = '22023';
      END IF;
    ELSIF v ? 'url' THEN
      RAISE EXCEPTION 'only link steps have a link' USING ERRCODE = '22023';
    END IF;
    IF v ? 'help' AND (jsonb_typeof(v->'help') IS DISTINCT FROM 'string' OR length(v->>'help') > 500) THEN
      RAISE EXCEPTION 'help is up to 500 characters' USING ERRCODE = '22023';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.onboarding_steps_check() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER onboarding_steps_check BEFORE INSERT OR UPDATE OF onboarding_steps ON public.agency_delivery FOR EACH ROW EXECUTE FUNCTION app.onboarding_steps_check();
--> statement-breakpoint
GRANT UPDATE (onboarding_steps) ON public.agency_delivery TO authenticated;
--> statement-breakpoint

-- The account's checklist for its screens (the client can't read agency_delivery): the agency's steps, or NULL for the
-- built-in ones. For the agency's members, the account's members and platform staff with the account's support grant.
CREATE FUNCTION app.account_onboarding_steps(p_sub_account_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT d.onboarding_steps FROM public.sub_accounts s
  JOIN public.agency_delivery d ON d.agency_id = s.agency_id
  WHERE s.id = p_sub_account_id AND s.deleted_at IS NULL
    AND (app.is_agency_member(s.agency_id) OR app.is_sub_account_member(s.id) OR app.platform_sub_access(s.id));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.account_onboarding_steps(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.account_onboarding_steps(uuid) TO authenticated;
