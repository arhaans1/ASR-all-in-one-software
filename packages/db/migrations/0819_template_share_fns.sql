-- Template share links (docs/HIERARCHY.md "Share links"; GoHighLevel's snapshot share links). An agency turns on a link
-- for one of its templates; someone with the link who manages templates in another agency imports a copy into that
-- agency's Templates, then loads it into client accounts as usual. The copy is the template as it is at import time
-- (later changes to the original don't reach it), and secrets are left out: webhook signing secrets, custom webhook
-- header values and custom values' values are emptied, and the original accounts' and agency's ids are taken out.

-- Turns the link on (a new token each time: an old link stops working) or off. Returns the token, or null when off.
CREATE FUNCTION app.share_snapshot(p_snapshot_id uuid, p_on boolean) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE snap record; v_token text;
BEGIN
  SELECT * INTO snap FROM public.snapshots WHERE id = p_snapshot_id AND deleted_at IS NULL FOR UPDATE;
  IF snap.id IS NULL THEN RAISE EXCEPTION 'snapshot not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT (app.is_platform_owner() OR app.can_agency(snap.agency_id, 'snapshots.manage')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p_on THEN
    v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
    UPDATE public.snapshots SET share_token = v_token, shared_at = now(), updated_at = now() WHERE id = snap.id;
  ELSE
    UPDATE public.snapshots SET share_token = NULL, shared_at = NULL, updated_at = now() WHERE id = snap.id;
  END IF;
  RETURN v_token;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.share_snapshot(uuid, boolean) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.share_snapshot(uuid, boolean) TO authenticated;
--> statement-breakpoint

-- What a share link holds, for the import page: the template's name, description, what's in it and the sharing agency's
-- name. Any signed-in person with the link may see this (nothing else of the template).
CREATE FUNCTION app.snapshot_share_info(p_token text) RETURNS TABLE(name text, description text, counts jsonb, agency_name text, shared_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.name, s.description, s.counts, a.name, s.shared_at
  FROM public.snapshots s JOIN public.agencies a ON a.id = s.agency_id
  WHERE p_token ~ '^[0-9a-f]{64}$' AND s.share_token = p_token AND s.deleted_at IS NULL AND a.deleted_at IS NULL;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.snapshot_share_info(text) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.snapshot_share_info(text) TO authenticated;
--> statement-breakpoint

-- Empties secrets anywhere in a template's contents: webhook steps' signing secrets and custom webhook header values.
CREATE FUNCTION app.snapshot_scrub_secrets(p jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE jsonb_typeof(p)
    WHEN 'object' THEN (
      SELECT coalesce(jsonb_object_agg(k, CASE
          WHEN k = 'secret' AND p ->> 'type' = 'webhook' THEN to_jsonb(''::text)
          WHEN k = 'headers' AND p ->> 'type' = 'custom_webhook' AND jsonb_typeof(v) = 'array' THEN
            (SELECT coalesce(jsonb_agg(CASE WHEN jsonb_typeof(h) = 'object' THEN h || '{"value": ""}'::jsonb ELSE h END), '[]'::jsonb) FROM jsonb_array_elements(v) h)
          ELSE app.snapshot_scrub_secrets(v) END), '{}'::jsonb)
      FROM jsonb_each(p) e(k, v))
    WHEN 'array' THEN (SELECT coalesce(jsonb_agg(app.snapshot_scrub_secrets(x)), '[]'::jsonb) FROM jsonb_array_elements(p) x)
    ELSE p END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.snapshot_scrub_secrets(jsonb) FROM public, anon, authenticated;
--> statement-breakpoint

-- Imports a copy of a shared template into an agency's Templates (the person must manage templates there). A name the
-- agency already uses gets " (shared)" and then a number. Returns the new template's id.
CREATE FUNCTION app.import_shared_snapshot(p_token text, p_agency_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE snap record; v_text text; v_contents jsonb; v_base text; v_try text; n int := 1; v_id uuid; v_sub uuid;
BEGIN
  IF NOT (app.is_platform_owner() OR app.can_agency(p_agency_id, 'snapshots.manage')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.agencies a WHERE a.id = p_agency_id AND a.deleted_at IS NULL) THEN RAISE EXCEPTION 'agency not found' USING ERRCODE = 'P0002'; END IF;
  SELECT s.*, a.name AS agency_name INTO snap FROM public.snapshots s JOIN public.agencies a ON a.id = s.agency_id
  WHERE p_token ~ '^[0-9a-f]{64}$' AND s.share_token = p_token AND s.deleted_at IS NULL AND a.deleted_at IS NULL;
  IF snap.id IS NULL THEN RAISE EXCEPTION 'this share link no longer works: ask for a new one' USING ERRCODE = 'P0002'; END IF;
  IF snap.agency_id = p_agency_id THEN RAISE EXCEPTION 'this template is already in your agency' USING ERRCODE = '22023'; END IF;

  -- The original accounts' and agency's ids are taken out (rows get the account's own ids when the template is loaded).
  v_text := snap.contents::text;
  FOR v_sub IN SELECT DISTINCT (e ->> 'sub_account_id')::uuid FROM jsonb_each(snap.contents) j(k, arr), jsonb_array_elements(j.arr) e
    WHERE jsonb_typeof(j.arr) = 'array' AND e ->> 'sub_account_id' ~ '^[0-9a-f-]{36}$' LOOP
    v_text := replace(v_text, v_sub::text, '00000000-0000-0000-0000-000000000000');
  END LOOP;
  IF snap.source_sub_account_id IS NOT NULL THEN v_text := replace(v_text, snap.source_sub_account_id::text, '00000000-0000-0000-0000-000000000000'); END IF;
  v_text := replace(v_text, snap.agency_id::text, '00000000-0000-0000-0000-000000000000');
  v_contents := app.snapshot_scrub_secrets(v_text::jsonb);
  IF jsonb_typeof(v_contents -> 'custom_values') = 'array' THEN
    v_contents := jsonb_set(v_contents, '{custom_values}',
      (SELECT coalesce(jsonb_agg(x || '{"value": ""}'::jsonb), '[]'::jsonb) FROM jsonb_array_elements(v_contents -> 'custom_values') x));
  END IF;

  v_base := left(snap.name, 60);
  v_try := v_base;
  WHILE EXISTS (SELECT 1 FROM public.snapshots s WHERE s.agency_id = p_agency_id AND s.name = v_try) LOOP
    v_try := CASE WHEN n = 1 THEN v_base || ' (shared)' ELSE v_base || ' (shared ' || n || ')' END;
    n := n + 1;
  END LOOP;
  INSERT INTO public.snapshots (agency_id, name, description, source_sub_account_id, contents, counts, imported_from, created_by)
  VALUES (p_agency_id, v_try, snap.description, NULL, v_contents, snap.counts, left(snap.name || ' · ' || snap.agency_name, 200), auth.uid())
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.import_shared_snapshot(text, uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.import_shared_snapshot(text, uuid) TO authenticated;
