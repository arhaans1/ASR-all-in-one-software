-- Templates bring the calendars and products their items use, and the brand kit (docs/HIERARCHY.md "Templates").
-- Before, copied pages and automations kept pointing at the template account's calendars and products. Now those are
-- captured with the template, get new ids in each account (so every reference follows, as for forms), or the account's
-- own same-named one is used. Pushes never change a calendar or product already in an account.

-- The calendars and products a template's items use, and the source account's brand kit (docs/HIERARCHY.md "Templates"):
-- a calendar or product of the source account whose id appears anywhere in what was captured (pages, forms,
-- automations, funnels), with the products those calendars and products use in turn (paid bookings, order bumps,
-- upsells, downsells, payment options). Only these, not every calendar and product in the account. The brand kit
-- keeps its look (colours, font, tagline, tone of voice); the business's name and legal links are its own and stay out.
CREATE FUNCTION app.snapshot_add_dependencies(p_source uuid, p_contents jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_base jsonb := p_contents - 'calendars' - 'products' - 'brand_kits'; v_text text; v_cals jsonb; v_prods jsonb := '[]';
  v_ids uuid[] := '{}'; v_next uuid[]; v_kit jsonb;
BEGIN
  v_text := v_base::text;
  SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY c.created_at), '[]') INTO v_cals
  FROM public.calendars c WHERE c.sub_account_id = p_source AND strpos(v_text, c.id::text) > 0;
  v_text := v_text || v_cals::text;
  LOOP
    SELECT coalesce(array_agg(p.id), '{}') INTO v_next FROM public.products p WHERE p.sub_account_id = p_source AND strpos(v_text, p.id::text) > 0;
    EXIT WHEN cardinality(v_next) = cardinality(v_ids);
    v_ids := v_next;
    SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.created_at), '[]') INTO v_prods FROM public.products p WHERE p.id = ANY (v_ids);
    v_text := v_base::text || v_cals::text || v_prods::text;
  END LOOP;
  SELECT to_jsonb(b) || '{"business_name": null, "privacy_url": null, "terms_url": null}'::jsonb INTO v_kit
  FROM public.brand_kits b WHERE b.sub_account_id = p_source;
  RETURN v_base
    || CASE WHEN jsonb_array_length(v_prods) > 0 THEN jsonb_build_object('products', v_prods) ELSE '{}'::jsonb END
    || CASE WHEN jsonb_array_length(v_cals) > 0 THEN jsonb_build_object('calendars', v_cals) ELSE '{}'::jsonb END
    || CASE WHEN v_kit IS NOT NULL THEN jsonb_build_object('brand_kits', jsonb_build_array(v_kit)) ELSE '{}'::jsonb END;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.snapshot_add_dependencies(uuid, jsonb) FROM public, anon, authenticated;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.capture_snapshot(p_agency_id uuid, p_name text, p_description text, p_source_sub_account_id uuid, p_categories text[]) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_tables text[]; t text; v_rows jsonb; v_contents jsonb := '{}'; v_counts jsonb := '{}'; v_id uuid;
BEGIN
  IF NOT (app.is_platform_owner() OR app.can_agency(p_agency_id, 'snapshots.manage')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = p_source_sub_account_id AND s.agency_id = p_agency_id) THEN RAISE EXCEPTION 'pick one of your client accounts' USING ERRCODE = '22023'; END IF;
  IF length(trim(coalesce(p_name, ''))) = 0 OR length(p_name) > 80 THEN RAISE EXCEPTION 'name the snapshot' USING ERRCODE = '22023'; END IF;
  v_tables := app.snapshot_tables(p_categories);
  IF v_tables IS NULL THEN RAISE EXCEPTION 'pick at least one thing to copy' USING ERRCODE = '22023'; END IF;
  FOREACH t IN ARRAY v_tables LOOP
    -- System fields (tracking) are made in every account by the app, so templates don't carry them.
    EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(x)), ''[]''::jsonb) FROM public.%I x WHERE x.sub_account_id = $1%s', t,
      CASE WHEN t = 'custom_field_definitions' THEN ' AND NOT x.is_system' ELSE '' END) INTO v_rows USING p_source_sub_account_id;
    v_contents := v_contents || jsonb_build_object(t, v_rows);
    v_counts := v_counts || jsonb_build_object(t, jsonb_array_length(v_rows));
  END LOOP;
  v_contents := app.snapshot_add_dependencies(p_source_sub_account_id, v_contents);
  SELECT coalesce(jsonb_object_agg(k, jsonb_array_length(v)), '{}') INTO v_counts FROM jsonb_each(v_contents) j(k, v);
  IF pg_column_size(v_contents) > 5000000 THEN RAISE EXCEPTION 'that account is too big for a snapshot (5 MB)' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.snapshots (agency_id, name, description, source_sub_account_id, contents, counts, created_by)
  VALUES (p_agency_id, trim(p_name), nullif(trim(coalesce(p_description, '')), ''), p_source_sub_account_id, v_contents, v_counts, auth.uid())
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.refresh_snapshot(p_snapshot_id uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE snap record; t text; v_rows jsonb; v_contents jsonb := '{}'; v_counts jsonb := '{}';
BEGIN
  SELECT * INTO snap FROM public.snapshots WHERE id = p_snapshot_id AND deleted_at IS NULL FOR UPDATE;
  IF snap.id IS NULL THEN RAISE EXCEPTION 'snapshot not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT (app.is_platform_owner() OR app.can_agency(snap.agency_id, 'snapshots.manage')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = snap.source_sub_account_id AND s.agency_id = snap.agency_id AND s.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'the account this snapshot was made from is gone, so it can''t be refreshed' USING ERRCODE = '22023';
  END IF;
  FOR t IN SELECT k FROM jsonb_object_keys(snap.contents) k
    WHERE k IN ('custom_field_definitions', 'custom_values', 'pipelines', 'pipeline_stages', 'forms', 'pages', 'workflows', 'funnels', 'funnel_steps') LOOP
    EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(x)), ''[]''::jsonb) FROM public.%I x WHERE x.sub_account_id = $1%s', t,
      CASE WHEN t = 'custom_field_definitions' THEN ' AND NOT x.is_system' ELSE '' END) INTO v_rows USING snap.source_sub_account_id;
    v_contents := v_contents || jsonb_build_object(t, v_rows);
    v_counts := v_counts || jsonb_build_object(t, jsonb_array_length(v_rows));
  END LOOP;
  v_contents := app.snapshot_add_dependencies(snap.source_sub_account_id, v_contents);
  SELECT coalesce(jsonb_object_agg(k, jsonb_array_length(v)), '{}') INTO v_counts FROM jsonb_each(v_contents) j(k, v);
  IF pg_column_size(v_contents) > 5000000 THEN RAISE EXCEPTION 'that account is too big for a snapshot (5 MB)' USING ERRCODE = '22023'; END IF;
  UPDATE public.snapshots SET contents = v_contents, counts = v_counts, version = version + 1, refreshed_at = now(), updated_at = now()
  WHERE id = snap.id;
  RETURN snap.version + 1;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.sync_snapshot_internal(p_snapshot_id uuid, p_sub_account_id uuid, p_actor uuid, p_push boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE snap record; v_agency uuid; v_text text; v_contents jsonb; t text; v_over jsonb;
  e jsonb; v_arr jsonb; v_used text[]; v_base text; v_try text; n int;
  v_kind text; v_src uuid; v_dst uuid; v_copy record; v_row jsonb; v_offers jsonb;
  m_kind text[] := '{}'; m_src uuid[] := '{}'; m_dst uuid[] := '{}'; v_existing uuid[] := '{}';
  v_new_rows jsonb; v_ids uuid[]; v_cur jsonb; v_next jsonb; v_set text; v_live boolean;
  c_added int := 0; c_updated int := 0; c_same int := 0; c_kept int := 0; c_live int := 0;
BEGIN
  SELECT * INTO snap FROM public.snapshots WHERE id = p_snapshot_id;
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account_id;
  IF snap.id IS NULL OR v_agency IS DISTINCT FROM snap.agency_id THEN RAISE EXCEPTION 'snapshot not found' USING ERRCODE = 'P0002'; END IF;

  -- Every template row gets its id in this account: the copy's when pushing to an account that still has it, else a new one.
  v_text := snap.contents::text;
  FOR v_kind, v_src, v_row IN SELECT j.k, (e2 ->> 'id')::uuid, e2 FROM jsonb_each(snap.contents) j(k, arr), jsonb_array_elements(j.arr) e2 WHERE e2 ? 'id' LOOP
    v_dst := NULL;
    IF p_push THEN
      SELECT c.copy_id INTO v_dst FROM public.snapshot_copies c
      WHERE c.sub_account_id = p_sub_account_id AND c.snapshot_id = snap.id AND c.kind = v_kind AND c.source_id = v_src;
      IF v_dst IS NOT NULL THEN
        EXECUTE format('SELECT x.id FROM public.%I x WHERE x.id = $1 AND x.sub_account_id = $2', v_kind) INTO v_dst USING v_dst, p_sub_account_id;
      END IF;
    END IF;
    -- Calendars and products the copies use: the account's own one with the same name (a product also with the same
    -- price, currency, billing and payment provider) is used instead of adding another.
    IF v_dst IS NULL AND v_kind = 'calendars' THEN
      SELECT c.id INTO v_dst FROM public.calendars c
      WHERE c.sub_account_id = p_sub_account_id AND lower(trim(c.name)) = lower(trim(v_row ->> 'name')) ORDER BY c.created_at LIMIT 1;
    ELSIF v_dst IS NULL AND v_kind = 'products' THEN
      SELECT p.id INTO v_dst FROM public.products p
      WHERE p.sub_account_id = p_sub_account_id AND lower(trim(p.name)) = lower(trim(v_row ->> 'name'))
        AND p.amount = (v_row ->> 'amount')::int AND p.currency = v_row ->> 'currency' AND p.billing = v_row ->> 'billing'
        AND p.provider = v_row ->> 'provider' AND p.saas_plan_id IS NULL
      ORDER BY p.created_at LIMIT 1;
    END IF;
    IF v_dst IS NOT NULL THEN v_existing := v_existing || v_dst; ELSE v_dst := gen_random_uuid(); END IF;
    m_kind := m_kind || v_kind; m_src := m_src || v_src; m_dst := m_dst || v_dst;
    v_text := replace(v_text, v_src::text, v_dst::text);
  END LOOP;
  IF snap.source_sub_account_id IS NOT NULL THEN v_text := replace(v_text, snap.source_sub_account_id::text, p_sub_account_id::text); END IF;
  v_contents := v_text::jsonb;

  -- Page addresses are unique in an account (new pages only; copies keep theirs).
  IF jsonb_typeof(v_contents -> 'pages') = 'array' THEN
    v_arr := '[]'; v_used := '{}';
    FOR e IN SELECT x FROM jsonb_array_elements(v_contents -> 'pages') x LOOP
      IF (e ->> 'id')::uuid = ANY (v_existing) THEN v_arr := v_arr || jsonb_build_array(e); CONTINUE; END IF;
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
  -- Funnel names are unique in an account (new funnels only).
  IF jsonb_typeof(v_contents -> 'funnels') = 'array' THEN
    v_arr := '[]'; v_used := '{}';
    FOR e IN SELECT x FROM jsonb_array_elements(v_contents -> 'funnels') x LOOP
      IF (e ->> 'id')::uuid = ANY (v_existing) THEN v_arr := v_arr || jsonb_build_array(e); CONTINUE; END IF;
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
  -- Inbound webhook keys are unique everywhere: each new copy gets its own (and no sample from the template's account).
  IF jsonb_typeof(v_contents -> 'workflows') = 'array' THEN
    SELECT coalesce(jsonb_agg(CASE WHEN x ->> 'inbound_key' IS NULL THEN x
      ELSE x || jsonb_build_object('inbound_key', replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''), 'inbound_sample', NULL, 'inbound_at', NULL) END), '[]')
    INTO v_arr FROM jsonb_array_elements(v_contents -> 'workflows') x;
    v_contents := jsonb_set(v_contents, '{workflows}', v_arr);
  END IF;

  FOREACH t IN ARRAY ARRAY['custom_field_definitions', 'custom_values', 'pipelines', 'pipeline_stages', 'products', 'calendars', 'forms', 'pages', 'workflows', 'funnels', 'funnel_steps'] LOOP
    CONTINUE WHEN NOT v_contents ? t;

    -- Copies already in the account. Calendars and products are the account's own once there: pushes never change them.
    IF p_push AND t NOT IN ('calendars', 'products') THEN
      SELECT string_agg(format('%I = r.%I', a.attname, a.attname), ', ') INTO v_set FROM pg_attribute a
      WHERE a.attrelid = format('public.%I', t)::regclass AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
        AND NOT a.attname = ANY (app.snapshot_fixed_columns(t));
      FOR e IN SELECT x FROM jsonb_array_elements(v_contents -> t) x WHERE (x ->> 'id')::uuid = ANY (v_existing) LOOP
        SELECT c.* INTO v_copy FROM public.snapshot_copies c
        WHERE c.sub_account_id = p_sub_account_id AND c.snapshot_id = snap.id AND c.kind = t AND c.copy_id = (e ->> 'id')::uuid;
        EXECUTE format('SELECT to_jsonb(x), to_jsonb(jsonb_populate_record(x, $2)) FROM public.%I x WHERE x.id = $1', t)
          INTO v_cur, v_next USING (e ->> 'id')::uuid, e - app.snapshot_fixed_columns(t);
        -- What visitors see stays: a published page keeps its title (its content is the draft).
        IF t = 'pages' AND v_cur ->> 'published_at' IS NOT NULL THEN v_next := v_next || jsonb_build_object('title', v_cur -> 'title'); END IF;
        v_live := CASE t
          WHEN 'workflows' THEN v_cur ->> 'status' <> 'draft'
          WHEN 'funnels' THEN v_cur ->> 'status' <> 'draft'
          WHEN 'funnel_steps' THEN EXISTS (SELECT 1 FROM public.funnels f WHERE f.id = (v_cur ->> 'funnel_id')::uuid AND f.status <> 'draft')
          ELSE false END;
        IF app.snapshot_row_hash(t, v_next) = app.snapshot_row_hash(t, v_cur) THEN
          c_same := c_same + 1;
        ELSIF v_copy.copy_hash IS DISTINCT FROM app.snapshot_row_hash(t, v_cur) THEN
          c_kept := c_kept + 1;
        ELSIF v_live THEN
          c_live := c_live + 1;
        ELSE
          EXECUTE format('UPDATE public.%I x SET %s FROM jsonb_populate_record(NULL::public.%I, $2) r WHERE x.id = $1', t, v_set, t) USING (e ->> 'id')::uuid, v_next;
          EXECUTE format('SELECT to_jsonb(x) FROM public.%I x WHERE x.id = $1', t) INTO v_cur USING (e ->> 'id')::uuid;
          UPDATE public.snapshot_copies SET copy_hash = app.snapshot_row_hash(t, v_cur), version = snap.version, copied_at = now() WHERE id = v_copy.id;
          c_updated := c_updated + 1;
        END IF;
      END LOOP;
    END IF;

    -- New items, as drafts. Steps aren't added to a funnel that's published.
    SELECT coalesce(jsonb_agg(x), '[]') INTO v_new_rows FROM jsonb_array_elements(v_contents -> t) x
    WHERE NOT ((x ->> 'id')::uuid = ANY (v_existing))
      AND NOT (t = 'funnel_steps' AND EXISTS (SELECT 1 FROM public.funnels f WHERE f.id = (x ->> 'funnel_id')::uuid AND f.sub_account_id = p_sub_account_id AND f.status <> 'draft'));
    IF t = 'funnel_steps' THEN c_live := c_live + jsonb_array_length(v_contents -> t) - jsonb_array_length(v_new_rows)
      - (SELECT count(*)::int FROM jsonb_array_elements(v_contents -> t) x WHERE (x ->> 'id')::uuid = ANY (v_existing)); END IF;
    CONTINUE WHEN jsonb_array_length(v_new_rows) = 0;
    -- What a copied product or calendar points at must be in this account, else it's left empty: courses and
    -- communities aren't copied, a client plan is sold only from the agency's own account, Razorpay plans belong to the
    -- template account's Razorpay, and a calendar's host must work in this account. Order bumps, upsells and downsells
    -- are set once all the products are in (below).
    IF t = 'products' THEN
      v_offers := v_new_rows;
      SELECT jsonb_agg(x || jsonb_build_object('saas_plan_id', NULL, 'razorpay_plan_id', NULL, 'razorpay_plan_key', NULL,
          'bump_product_id', NULL, 'upsell_product_id', NULL, 'downsell_product_id', NULL,
          'course_id', CASE WHEN EXISTS (SELECT 1 FROM public.courses c WHERE c.id = (x ->> 'course_id')::uuid AND c.sub_account_id = p_sub_account_id) THEN x -> 'course_id' END,
          'community_id', CASE WHEN EXISTS (SELECT 1 FROM public.communities c WHERE c.id = (x ->> 'community_id')::uuid AND c.sub_account_id = p_sub_account_id) THEN x -> 'community_id' END))
      INTO v_new_rows FROM jsonb_array_elements(v_new_rows) x;
    ELSIF t = 'calendars' THEN
      SELECT jsonb_agg(x || jsonb_build_object(
          'product_id', CASE WHEN EXISTS (SELECT 1 FROM public.products p WHERE p.id = (x ->> 'product_id')::uuid AND p.sub_account_id = p_sub_account_id) THEN x -> 'product_id' END,
          'lead_pipeline_id', CASE WHEN EXISTS (SELECT 1 FROM public.pipelines p WHERE p.id = (x ->> 'lead_pipeline_id')::uuid AND p.sub_account_id = p_sub_account_id) THEN x -> 'lead_pipeline_id' END,
          'owner_user_id', CASE WHEN EXISTS (SELECT 1 FROM public.sub_account_members m WHERE m.sub_account_id = p_sub_account_id AND m.user_id = (x ->> 'owner_user_id')::uuid)
            OR EXISTS (SELECT 1 FROM public.agency_members m WHERE m.agency_id = v_agency AND m.user_id = (x ->> 'owner_user_id')::uuid) THEN x -> 'owner_user_id' END))
      INTO v_new_rows FROM jsonb_array_elements(v_new_rows) x;
    END IF;
    v_over := jsonb_build_object('agency_id', v_agency, 'sub_account_id', p_sub_account_id, 'created_at', now(), 'updated_at', now(), 'created_by', p_actor)
      || CASE t WHEN 'pages' THEN jsonb_build_object('published_content', NULL, 'published_at', NULL)
                WHEN 'workflows' THEN jsonb_build_object('status', 'draft', 'date_checked_on', NULL)
                WHEN 'funnels' THEN jsonb_build_object('status', 'draft', 'published_at', NULL)
                WHEN 'custom_field_definitions' THEN jsonb_build_object('is_system', false, 'read_only', false)
                ELSE '{}'::jsonb END;
    -- A field or custom value whose key the account already has is skipped: the account's own one stays.
    EXECUTE format('WITH ins AS (INSERT INTO public.%1$I SELECT (jsonb_populate_record(NULL::public.%1$I, e || $2)).* FROM jsonb_array_elements($1) e%2$s RETURNING id)
      SELECT coalesce(array_agg(id), ''{}'') FROM ins', t,
      CASE t WHEN 'custom_field_definitions' THEN ' ON CONFLICT ON CONSTRAINT custom_field_definitions_key_unique DO NOTHING'
             WHEN 'custom_values' THEN ' ON CONFLICT ON CONSTRAINT custom_values_key_unique DO NOTHING'
             ELSE '' END)
      INTO v_ids USING v_new_rows, v_over;
    c_added := c_added + coalesce(array_length(v_ids, 1), 0);
    -- Order bumps, upsells and downsells of the new products, when the product they name is in this account (the
    -- copy, or the account's own) and the bump passes the same checks as in the app.
    IF t = 'products' THEN
      UPDATE public.products p SET
        bump_product_id = (SELECT b.id FROM public.products b WHERE b.id = (r ->> 'bump_product_id')::uuid AND b.sub_account_id = p_sub_account_id
          AND b.id <> p.id AND b.currency = p.currency AND b.provider = p.provider AND b.saas_plan_id IS NULL AND b.bump_product_id IS DISTINCT FROM p.id),
        upsell_product_id = (SELECT b.id FROM public.products b WHERE b.id = (r ->> 'upsell_product_id')::uuid AND b.sub_account_id = p_sub_account_id AND b.id <> p.id),
        downsell_product_id = (SELECT b.id FROM public.products b WHERE b.id = (r ->> 'downsell_product_id')::uuid AND b.sub_account_id = p_sub_account_id AND b.id <> p.id)
      FROM jsonb_array_elements(v_offers) r
      WHERE p.id = (r ->> 'id')::uuid AND p.id = ANY (v_ids)
        AND (r ->> 'bump_product_id' IS NOT NULL OR r ->> 'upsell_product_id' IS NOT NULL OR r ->> 'downsell_product_id' IS NOT NULL);
    END IF;
    -- Remember the copies (loading again points the template's rows at the newest copies).
    EXECUTE format('INSERT INTO public.snapshot_copies (agency_id, sub_account_id, snapshot_id, kind, source_id, copy_id, copy_hash, version)
      SELECT $1, $2, $3, %1$L, m.src, x.id, app.snapshot_row_hash(%1$L, to_jsonb(x)), $4
      FROM public.%1$I x JOIN unnest($5::text[], $6::uuid[], $7::uuid[]) m(kind, src, dst) ON m.kind = %1$L AND m.dst = x.id
      WHERE x.id = ANY ($8)
      ON CONFLICT ON CONSTRAINT snapshot_copies_source_key DO UPDATE
        SET copy_id = excluded.copy_id, copy_hash = excluded.copy_hash, version = excluded.version, copied_at = now()', t)
      USING v_agency, p_sub_account_id, snap.id, snap.version, m_kind, m_src, m_dst, v_ids;
  END LOOP;
  -- The brand kit: only into an account that has none yet (an account's own kit is never changed).
  IF jsonb_typeof(v_contents -> 'brand_kits') = 'array' AND jsonb_array_length(v_contents -> 'brand_kits') > 0
     AND NOT EXISTS (SELECT 1 FROM public.brand_kits b WHERE b.sub_account_id = p_sub_account_id) THEN
    INSERT INTO public.brand_kits SELECT (jsonb_populate_record(NULL::public.brand_kits, (v_contents -> 'brand_kits' -> 0)
      || jsonb_build_object('agency_id', v_agency, 'sub_account_id', p_sub_account_id, 'created_at', now(), 'updated_at', now()))).*;
    c_added := c_added + 1;
  END IF;
  RETURN jsonb_build_object('added', c_added, 'updated', c_updated, 'unchanged', c_same, 'kept', c_kept, 'live', c_live);
END; $$;
--> statement-breakpoint

-- Templates saved before this get their calendars, products and brand kit from their source account (if it's still
-- there), so loading or pushing them points copies at the account's own calendars and products from now on.
DO $$
DECLARE s record; v_contents jsonb;
BEGIN
  FOR s IN SELECT x.id, x.contents, x.source_sub_account_id FROM public.snapshots x
    JOIN public.sub_accounts a ON a.id = x.source_sub_account_id AND a.agency_id = x.agency_id
    WHERE x.deleted_at IS NULL LOOP
    v_contents := app.snapshot_add_dependencies(s.source_sub_account_id, s.contents);
    CONTINUE WHEN v_contents = s.contents OR pg_column_size(v_contents) > 5000000;
    UPDATE public.snapshots SET contents = v_contents,
      counts = (SELECT coalesce(jsonb_object_agg(k, jsonb_array_length(v)), '{}') FROM jsonb_each(v_contents) j(k, v))
    WHERE id = s.id;
  END LOOP;
END $$;
