-- Templates load into an existing client account too, not only a new one (docs/HIERARCHY.md "Templates"). Nothing in
-- the account is changed or removed: copies are added as drafts. Where the account already has something by the same
-- name, the account's own one is kept (custom fields and custom values by key) or the copy gets a free name (page
-- addresses get -2, -3…; funnels get (2), (3)…). Automations with an inbound webhook get their own new key (the key is
-- unique everywhere, so a copy can't share it; this also fixed loading such a template into a new account).
CREATE OR REPLACE FUNCTION app.apply_snapshot_internal(p_snapshot_id uuid, p_sub_account_id uuid, p_actor uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE snap record; v_agency uuid; v_text text; v_old text; v_contents jsonb; t text; v_over jsonb;
  e jsonb; v_arr jsonb; v_used text[]; v_base text; v_try text; n int;
BEGIN
  SELECT * INTO snap FROM public.snapshots WHERE id = p_snapshot_id;
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account_id;
  IF snap.id IS NULL OR v_agency IS DISTINCT FROM snap.agency_id THEN RAISE EXCEPTION 'snapshot not found' USING ERRCODE = 'P0002'; END IF;
  v_text := snap.contents::text;
  FOR v_old IN SELECT DISTINCT e2 ->> 'id' FROM jsonb_each(snap.contents) j(k, arr), jsonb_array_elements(j.arr) e2 WHERE e2 ? 'id' LOOP
    v_text := replace(v_text, v_old, gen_random_uuid()::text);
  END LOOP;
  IF snap.source_sub_account_id IS NOT NULL THEN v_text := replace(v_text, snap.source_sub_account_id::text, p_sub_account_id::text); END IF;
  v_contents := v_text::jsonb;

  -- Page addresses are unique in an account.
  IF jsonb_typeof(v_contents -> 'pages') = 'array' THEN
    v_arr := '[]'; v_used := '{}';
    FOR e IN SELECT x FROM jsonb_array_elements(v_contents -> 'pages') x LOOP
      v_base := e ->> 'slug'; v_try := v_base; n := 1;
      WHILE v_try = ANY (v_used) OR EXISTS (SELECT 1 FROM public.pages p WHERE p.sub_account_id = p_sub_account_id AND p.slug = v_try) LOOP
        n := n + 1;
        v_try := rtrim(left(v_base, 60), '-') || '-' || n;
      END LOOP;
      v_used := v_used || v_try;
      v_arr := v_arr || jsonb_build_array(e || jsonb_build_object('slug', v_try));
    END LOOP;
    v_contents := jsonb_set(v_contents, '{pages}', v_arr);
  END IF;
  -- Funnel names are unique in an account.
  IF jsonb_typeof(v_contents -> 'funnels') = 'array' THEN
    v_arr := '[]'; v_used := '{}';
    FOR e IN SELECT x FROM jsonb_array_elements(v_contents -> 'funnels') x LOOP
      v_base := e ->> 'name'; v_try := v_base; n := 1;
      WHILE v_try = ANY (v_used) OR EXISTS (SELECT 1 FROM public.funnels f WHERE f.sub_account_id = p_sub_account_id AND f.name = v_try) LOOP
        n := n + 1;
        v_try := v_base || ' (' || n || ')';
      END LOOP;
      v_used := v_used || v_try;
      v_arr := v_arr || jsonb_build_array(e || jsonb_build_object('name', v_try));
    END LOOP;
    v_contents := jsonb_set(v_contents, '{funnels}', v_arr);
  END IF;
  -- Inbound webhook keys are unique everywhere: each copy gets its own (and no sample from the template's account).
  IF jsonb_typeof(v_contents -> 'workflows') = 'array' THEN
    SELECT coalesce(jsonb_agg(CASE WHEN x ->> 'inbound_key' IS NULL THEN x
      ELSE x || jsonb_build_object('inbound_key', replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''), 'inbound_sample', NULL, 'inbound_at', NULL) END), '[]')
    INTO v_arr FROM jsonb_array_elements(v_contents -> 'workflows') x;
    v_contents := jsonb_set(v_contents, '{workflows}', v_arr);
  END IF;

  FOREACH t IN ARRAY ARRAY['custom_field_definitions', 'custom_values', 'pipelines', 'pipeline_stages', 'forms', 'pages', 'workflows', 'funnels', 'funnel_steps'] LOOP
    CONTINUE WHEN NOT v_contents ? t;
    v_over := jsonb_build_object('agency_id', v_agency, 'sub_account_id', p_sub_account_id, 'created_at', now(), 'updated_at', now(), 'created_by', p_actor)
      || CASE t WHEN 'pages' THEN jsonb_build_object('published_content', NULL, 'published_at', NULL)
                WHEN 'workflows' THEN jsonb_build_object('status', 'draft', 'date_checked_on', NULL)
                WHEN 'funnels' THEN jsonb_build_object('status', 'draft', 'published_at', NULL)
                WHEN 'custom_field_definitions' THEN jsonb_build_object('is_system', false, 'read_only', false)
                ELSE '{}'::jsonb END;
    -- A field or custom value whose key the account already has is skipped: the account's own one stays.
    EXECUTE format('INSERT INTO public.%1$I SELECT (jsonb_populate_record(NULL::public.%1$I, e || $2)).* FROM jsonb_array_elements($1) e%2$s', t,
      CASE t WHEN 'custom_field_definitions' THEN ' ON CONFLICT ON CONSTRAINT custom_field_definitions_key_unique DO NOTHING'
             WHEN 'custom_values' THEN ' ON CONFLICT ON CONSTRAINT custom_values_key_unique DO NOTHING'
             ELSE '' END)
      USING v_contents -> t, v_over;
  END LOOP;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.apply_snapshot_internal(uuid, uuid, uuid) FROM public;
--> statement-breakpoint

-- Agency → Templates → "Load into an account": whoever manages templates loads one into one of the agency's client
-- accounts (not archived). Returns what was added, by kind.
CREATE FUNCTION app.load_snapshot(p_snapshot_id uuid, p_sub_account_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE snap record;
BEGIN
  SELECT * INTO snap FROM public.snapshots WHERE id = p_snapshot_id AND deleted_at IS NULL;
  IF snap.id IS NULL THEN RAISE EXCEPTION 'snapshot not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT (app.is_platform_owner() OR app.can_agency(snap.agency_id, 'snapshots.manage')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = p_sub_account_id AND s.agency_id = snap.agency_id AND s.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'pick one of your client accounts' USING ERRCODE = '22023';
  END IF;
  PERFORM app.apply_snapshot_internal(snap.id, p_sub_account_id, auth.uid());
  RETURN snap.counts;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.load_snapshot(uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.load_snapshot(uuid, uuid) TO authenticated;
