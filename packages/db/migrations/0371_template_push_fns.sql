-- Templates push updates to the accounts made or loaded from them (docs/HIERARCHY.md "Pushing updates").
-- snapshot_copies records which row in an account was copied from which template row, with a hash of the copy's
-- content. "Refresh" re-captures a template from its source account; "Push" brings the new version into accounts:
-- copies nobody changed in the account are updated, new template items are added as drafts, and copies changed in the
-- account, switched-on automations and published funnels are left alone. Nothing is ever deleted.

-- Who manages templates sees which accounts have copies. Rows are written only by the functions below.
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.snapshot_copies FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.snapshot_copies ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY snapshot_copies_select ON public.snapshot_copies FOR SELECT TO authenticated
  USING (app.can_agency(agency_id, 'snapshots.manage'));
--> statement-breakpoint
REVOKE ALL ON public.snapshot_copies FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.snapshot_copies FROM authenticated;
--> statement-breakpoint

-- Columns a push never overwrites (and that don't count as a change in the account): ids and dates, keys, where things
-- are filed, and whatever makes an item live (status, published content, a funnel's name and checklist, webhook keys).
CREATE FUNCTION app.snapshot_fixed_columns(p_table text) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT ARRAY['id', 'agency_id', 'sub_account_id', 'created_at', 'updated_at', 'created_by'] || CASE p_table
    WHEN 'custom_field_definitions' THEN ARRAY['key', 'group_id', 'folder', 'position', 'is_system', 'read_only']
    WHEN 'custom_values' THEN ARRAY['key', 'folder']
    WHEN 'forms' THEN ARRAY['status']
    WHEN 'pages' THEN ARRAY['slug', 'published_content', 'published_at']
    WHEN 'workflows' THEN ARRAY['status', 'date_checked_on', 'inbound_key', 'inbound_sample', 'inbound_at']
    WHEN 'funnels' THEN ARRAY['name', 'status', 'published_at', 'checklist']
    ELSE ARRAY[]::text[] END;
$$;
--> statement-breakpoint
CREATE FUNCTION app.snapshot_row_hash(p_table text, p_row jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT md5((p_row - app.snapshot_fixed_columns(p_table))::text);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.snapshot_fixed_columns(text), app.snapshot_row_hash(text, jsonb) FROM public, anon, authenticated;
--> statement-breakpoint

-- Brings a template into an account. p_push false (a new account, or "Load into an account"): every item is a new copy.
-- p_push true: items already copied into the account (and still there) are updated when nobody changed them there;
-- the rest are added. Returns counts: added, updated, unchanged, kept (changed in the account), live (switched on).
CREATE OR REPLACE FUNCTION app.sync_snapshot_internal(p_snapshot_id uuid, p_sub_account_id uuid, p_actor uuid, p_push boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE snap record; v_agency uuid; v_text text; v_contents jsonb; t text; v_over jsonb;
  e jsonb; v_arr jsonb; v_used text[]; v_base text; v_try text; n int;
  v_kind text; v_src uuid; v_dst uuid; v_copy record;
  m_kind text[] := '{}'; m_src uuid[] := '{}'; m_dst uuid[] := '{}'; v_existing uuid[] := '{}';
  v_new_rows jsonb; v_ids uuid[]; v_cur jsonb; v_next jsonb; v_set text; v_live boolean;
  c_added int := 0; c_updated int := 0; c_same int := 0; c_kept int := 0; c_live int := 0;
BEGIN
  SELECT * INTO snap FROM public.snapshots WHERE id = p_snapshot_id;
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account_id;
  IF snap.id IS NULL OR v_agency IS DISTINCT FROM snap.agency_id THEN RAISE EXCEPTION 'snapshot not found' USING ERRCODE = 'P0002'; END IF;

  -- Every template row gets its id in this account: the copy's when pushing to an account that still has it, else a new one.
  v_text := snap.contents::text;
  FOR v_kind, v_src IN SELECT j.k, (e2 ->> 'id')::uuid FROM jsonb_each(snap.contents) j(k, arr), jsonb_array_elements(j.arr) e2 WHERE e2 ? 'id' LOOP
    v_dst := NULL;
    IF p_push THEN
      SELECT c.copy_id INTO v_dst FROM public.snapshot_copies c
      WHERE c.sub_account_id = p_sub_account_id AND c.snapshot_id = snap.id AND c.kind = v_kind AND c.source_id = v_src;
      IF v_dst IS NOT NULL THEN
        EXECUTE format('SELECT x.id FROM public.%I x WHERE x.id = $1 AND x.sub_account_id = $2', v_kind) INTO v_dst USING v_dst, p_sub_account_id;
      END IF;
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

  FOREACH t IN ARRAY ARRAY['custom_field_definitions', 'custom_values', 'pipelines', 'pipeline_stages', 'forms', 'pages', 'workflows', 'funnels', 'funnel_steps'] LOOP
    CONTINUE WHEN NOT v_contents ? t;

    -- Copies already in the account.
    IF p_push THEN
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
    -- Remember the copies (loading again points the template's rows at the newest copies).
    EXECUTE format('INSERT INTO public.snapshot_copies (agency_id, sub_account_id, snapshot_id, kind, source_id, copy_id, copy_hash, version)
      SELECT $1, $2, $3, %1$L, m.src, x.id, app.snapshot_row_hash(%1$L, to_jsonb(x)), $4
      FROM public.%1$I x JOIN unnest($5::text[], $6::uuid[], $7::uuid[]) m(kind, src, dst) ON m.kind = %1$L AND m.dst = x.id
      WHERE x.id = ANY ($8)
      ON CONFLICT ON CONSTRAINT snapshot_copies_source_key DO UPDATE
        SET copy_id = excluded.copy_id, copy_hash = excluded.copy_hash, version = excluded.version, copied_at = now()', t)
      USING v_agency, p_sub_account_id, snap.id, snap.version, m_kind, m_src, m_dst, v_ids;
  END LOOP;
  RETURN jsonb_build_object('added', c_added, 'updated', c_updated, 'unchanged', c_same, 'kept', c_kept, 'live', c_live);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.sync_snapshot_internal(uuid, uuid, uuid, boolean) FROM public, anon, authenticated;
--> statement-breakpoint

-- New accounts and "Load into an account" load every item as a new copy (and now remember the copies).
CREATE OR REPLACE FUNCTION app.apply_snapshot_internal(p_snapshot_id uuid, p_sub_account_id uuid, p_actor uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM app.sync_snapshot_internal(p_snapshot_id, p_sub_account_id, p_actor, false);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.apply_snapshot_internal(uuid, uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint

-- Agency → Templates → "Refresh": captures the template again from its source account, the same kinds of items as
-- before, as the next version. Accounts get it when the template is pushed to them.
CREATE FUNCTION app.refresh_snapshot(p_snapshot_id uuid) RETURNS integer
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
  IF pg_column_size(v_contents) > 5000000 THEN RAISE EXCEPTION 'that account is too big for a snapshot (5 MB)' USING ERRCODE = '22023'; END IF;
  UPDATE public.snapshots SET contents = v_contents, counts = v_counts, version = version + 1, refreshed_at = now(), updated_at = now()
  WHERE id = snap.id;
  RETURN snap.version + 1;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.refresh_snapshot(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.refresh_snapshot(uuid) TO authenticated;
--> statement-breakpoint

-- Agency → Templates → "Push update": brings the template's current version into the picked client accounts (up to 100,
-- not archived, not the template's own source account). Each account is done on its own: one that fails is reported and
-- the rest carry on. Returns one result per account.
CREATE FUNCTION app.push_snapshot(p_snapshot_id uuid, p_sub_account_ids uuid[]) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE snap record; v_sub record; v_res jsonb; v_out jsonb := '[]';
BEGIN
  SELECT * INTO snap FROM public.snapshots WHERE id = p_snapshot_id AND deleted_at IS NULL;
  IF snap.id IS NULL THEN RAISE EXCEPTION 'snapshot not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT (app.is_platform_owner() OR app.can_agency(snap.agency_id, 'snapshots.manage')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF coalesce(cardinality(p_sub_account_ids), 0) = 0 THEN RAISE EXCEPTION 'pick at least one client account' USING ERRCODE = '22023'; END IF;
  IF cardinality(p_sub_account_ids) > 100 THEN RAISE EXCEPTION 'push to up to 100 accounts at a time' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_sub_account_ids) i WHERE NOT EXISTS (
    SELECT 1 FROM public.sub_accounts s WHERE s.id = i AND s.agency_id = snap.agency_id AND s.deleted_at IS NULL)) THEN
    RAISE EXCEPTION 'pick your client accounts' USING ERRCODE = '22023';
  END IF;
  IF snap.source_sub_account_id = ANY (p_sub_account_ids) THEN
    RAISE EXCEPTION 'the snapshot''s own account already has its items: leave it out' USING ERRCODE = '22023';
  END IF;
  FOR v_sub IN SELECT s.id, s.name FROM public.sub_accounts s WHERE s.id = ANY (p_sub_account_ids) ORDER BY s.name LOOP
    BEGIN
      v_res := app.sync_snapshot_internal(snap.id, v_sub.id, auth.uid(), true);
      v_out := v_out || jsonb_build_array(jsonb_build_object('sub_account_id', v_sub.id, 'name', v_sub.name) || v_res);
    EXCEPTION WHEN OTHERS THEN
      v_out := v_out || jsonb_build_array(jsonb_build_object('sub_account_id', v_sub.id, 'name', v_sub.name, 'error', SQLERRM));
    END;
  END LOOP;
  RETURN v_out;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.push_snapshot(uuid, uuid[]) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.push_snapshot(uuid, uuid[]) TO authenticated;
--> statement-breakpoint

-- The accounts that have copies from a template, with the version they last got and when (for the push dialog).
CREATE FUNCTION app.snapshot_accounts(p_snapshot_id uuid) RETURNS TABLE(sub_account_id uuid, name text, version integer, copied_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.id, s.name, max(c.version), max(c.copied_at)
  FROM public.snapshots snap
  JOIN public.snapshot_copies c ON c.snapshot_id = snap.id
  JOIN public.sub_accounts s ON s.id = c.sub_account_id AND s.deleted_at IS NULL
  WHERE snap.id = p_snapshot_id AND (app.is_platform_owner() OR app.can_agency(snap.agency_id, 'snapshots.manage'))
  GROUP BY s.id, s.name ORDER BY s.name;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.snapshot_accounts(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.snapshot_accounts(uuid) TO authenticated;
