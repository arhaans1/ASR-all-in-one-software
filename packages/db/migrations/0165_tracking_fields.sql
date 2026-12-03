-- Native tracking (T4): the tracking fields every client account has on its contacts (group
-- "Tracking details", system + read-only), and form submissions that store the visitor's tracking
-- on the submission and on the contact. The list matches packages/core/src/tracking-fields.ts
-- (a test compares them).

-- The catalog: key, label, type, how a new value is written (touch | latest | once), order.
CREATE FUNCTION app.tracking_field_catalog()
RETURNS TABLE (key text, label text, type public.custom_field_type, rule text, pos int)
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT k, l, t::public.custom_field_type, r, p FROM (VALUES
    ('utm_source', 'UTM source', 'text', 'touch', 0),
    ('utm_medium', 'UTM medium', 'text', 'touch', 1),
    ('utm_campaign', 'UTM campaign', 'text', 'touch', 2),
    ('utm_content', 'UTM content', 'text', 'touch', 3),
    ('utm_term', 'UTM term', 'text', 'touch', 4),
    ('utm_id', 'UTM id', 'text', 'touch', 5),
    ('utm_campaign_id', 'Campaign id', 'text', 'touch', 6),
    ('utm_adset', 'Ad set', 'text', 'touch', 7),
    ('utm_adset_id', 'Ad set id', 'text', 'touch', 8),
    ('utm_ad', 'Ad', 'text', 'touch', 9),
    ('utm_ad_id', 'Ad id', 'text', 'touch', 10),
    ('placement', 'Placement', 'text', 'touch', 11),
    ('device', 'Device', 'text', 'touch', 12),
    ('fbclid', 'Facebook click id (fbclid)', 'text', 'touch', 13),
    ('gclid', 'Google click id (gclid)', 'text', 'touch', 14),
    ('msclkid', 'Microsoft click id (msclkid)', 'text', 'touch', 15),
    ('fbc', 'Meta click cookie (fbc)', 'text', 'latest', 16),
    ('fbp', 'Meta browser cookie (fbp)', 'text', 'latest', 17),
    ('landing_page_url', 'Landing page', 'url', 'once', 18),
    ('event_source_url', 'Last page', 'url', 'latest', 19),
    ('initial_referrer', 'First referrer', 'url', 'once', 20),
    ('visitor_id', 'Visitor id', 'text', 'once', 21),
    ('session_id', 'Session id', 'text', 'latest', 22),
    ('user_agent', 'Browser (user agent)', 'text', 'latest', 23),
    ('ip_address', 'IP address', 'text', 'latest', 24),
    ('event_id', 'Last event id', 'text', 'latest', 25),
    ('first_utm_source', 'First UTM source', 'text', 'once', 26),
    ('first_utm_medium', 'First UTM medium', 'text', 'once', 27),
    ('first_utm_campaign', 'First UTM campaign', 'text', 'once', 28),
    ('first_utm_content', 'First UTM content', 'text', 'once', 29),
    ('first_utm_term', 'First UTM term', 'text', 'once', 30),
    ('first_utm_id', 'First UTM id', 'text', 'once', 31),
    ('first_utm_campaign_id', 'First campaign id', 'text', 'once', 32),
    ('first_utm_adset', 'First ad set', 'text', 'once', 33),
    ('first_utm_adset_id', 'First ad set id', 'text', 'once', 34),
    ('first_utm_ad', 'First ad', 'text', 'once', 35),
    ('first_utm_ad_id', 'First ad id', 'text', 'once', 36),
    ('first_placement', 'First placement', 'text', 'once', 37),
    ('first_device', 'First device', 'text', 'once', 38),
    ('first_fbclid', 'First Facebook click id (fbclid)', 'text', 'once', 39),
    ('first_gclid', 'First Google click id (gclid)', 'text', 'once', 40),
    ('first_msclkid', 'First Microsoft click id (msclkid)', 'text', 'once', 41)
  ) x(k, l, t, r, p);
$$;

REVOKE ALL ON FUNCTION app.tracking_field_catalog() FROM PUBLIC;

-- Adds the tracking fields to a client account (idempotent). A field someone already made with one
-- of these keys becomes the system field (its values stay).
CREATE FUNCTION app.seed_tracking_fields(p_sub_account_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_group uuid; s record; c record;
BEGIN
  SELECT id, agency_id INTO s FROM public.sub_accounts WHERE id = p_sub_account_id;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM app.seed_custom_field_groups(p_sub_account_id);
  SELECT g.id INTO v_group FROM public.custom_field_groups g
  WHERE g.sub_account_id = p_sub_account_id AND g.object = 'contact' AND g.system_key = 'tracking';
  FOR c IN SELECT * FROM app.tracking_field_catalog() LOOP
    UPDATE public.custom_field_definitions d
    SET is_system = true, read_only = true, group_id = v_group, label = c.label, type = c.type, options = '{}', position = 10000 + c.pos
    WHERE d.sub_account_id = p_sub_account_id AND d.object = 'contact' AND d.key = c.key
      AND (NOT d.is_system OR NOT d.read_only OR d.group_id IS DISTINCT FROM v_group OR d.label <> c.label OR d.type <> c.type OR d.position <> 10000 + c.pos);
    INSERT INTO public.custom_field_definitions (agency_id, sub_account_id, object, key, label, type, group_id, is_system, read_only, position)
    VALUES (s.agency_id, p_sub_account_id, 'contact', c.key, c.label, c.type, v_group, true, true, 10000 + c.pos)
    ON CONFLICT ON CONSTRAINT custom_field_definitions_key_unique DO NOTHING;
  END LOOP;
END; $$;

REVOKE ALL ON FUNCTION app.seed_tracking_fields(uuid) FROM PUBLIC;

-- New client accounts get the groups and the tracking fields.
CREATE OR REPLACE FUNCTION app.seed_sub_account_field_groups() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM app.seed_custom_field_groups(NEW.id);
  PERFORM app.seed_tracking_fields(NEW.id);
  RETURN NULL;
END; $$;

-- Backfill every existing client account.
SELECT app.seed_tracking_fields(id) FROM public.sub_accounts;


-- Only tracking keys, only text values (trimmed, at most 1000 characters), at most 60 of them.
CREATE FUNCTION app.clean_tracking(p_tracking jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(jsonb_object_agg(e.key, left(trim(e.value #>> '{}'), 1000)), '{}'::jsonb)
  FROM (
    SELECT key, value FROM jsonb_each(CASE WHEN jsonb_typeof(p_tracking) = 'object' THEN p_tracking ELSE '{}'::jsonb END)
    LIMIT 60
  ) e
  WHERE jsonb_typeof(e.value) = 'string' AND trim(e.value #>> '{}') <> ''
    AND e.key IN (SELECT c.key FROM app.tracking_field_catalog() c);
$$;

REVOKE ALL ON FUNCTION app.clean_tracking(jsonb) FROM PUBLIC;

-- Writes a submission's tracking onto the contact without ever blanking what's there:
--  * touch keys (utm_*, placement, device, click ids): replaced as a whole when the submission
--    carries a touch (so two ad visits never mix); kept when it carries none;
--  * latest keys (fbc, fbp, page, session, IP, browser, event id): overwritten when not empty;
--  * once keys (first_*, landing page, first referrer, visitor): written only while empty.
CREATE FUNCTION app.apply_contact_tracking(p_contact_id uuid, p_tracking jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v jsonb := app.clean_tracking(p_tracking);
  v_cf jsonb; v_new jsonb; v_touch text[]; v_latest text[]; v_once text[]; k text;
BEGIN
  IF v = '{}'::jsonb THEN RETURN; END IF;
  SELECT array_agg(key) FILTER (WHERE rule = 'touch'), array_agg(key) FILTER (WHERE rule = 'latest'), array_agg(key) FILTER (WHERE rule = 'once')
  INTO v_touch, v_latest, v_once FROM app.tracking_field_catalog();
  SELECT coalesce(custom_fields, '{}'::jsonb) INTO v_cf FROM public.contacts WHERE id = p_contact_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  v_new := v_cf;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(v) x WHERE x = ANY (v_touch)) THEN
    v_new := (v_new - v_touch) || (SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(v) e WHERE e.key = ANY (v_touch));
  END IF;
  v_new := v_new || coalesce((SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(v) e WHERE e.key = ANY (v_latest)), '{}'::jsonb);
  FOR k IN SELECT x FROM jsonb_object_keys(v) x WHERE x = ANY (v_once) LOOP
    IF coalesce(v_new ->> k, '') = '' THEN v_new := v_new || jsonb_build_object(k, v -> k); END IF;
  END LOOP;
  IF v_new IS DISTINCT FROM v_cf THEN
    UPDATE public.contacts SET custom_fields = v_new WHERE id = p_contact_id;
  END IF;
END; $$;

REVOKE ALL ON FUNCTION app.apply_contact_tracking(uuid, jsonb) FROM PUBLIC;


-- Form submissions with tracking: the same as before, then the snapshot on the submission and the
-- write rules above on the contact. (The six-argument version stays for older app code.)
CREATE FUNCTION app.submit_form(p_form_id uuid, p_contact jsonb, p_custom jsonb, p_answers jsonb, p_meta jsonb, p_disqualified boolean, p_tracking jsonb)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_contact uuid; v jsonb := app.clean_tracking(p_tracking);
BEGIN
  IF pg_column_size(p_tracking) > 20000 THEN
    RAISE EXCEPTION 'submission too large' USING ERRCODE = '22001';
  END IF;
  v_contact := app.submit_form(p_form_id, p_contact, p_custom, p_answers, p_meta, coalesce(p_disqualified, false));
  IF v <> '{}'::jsonb THEN
    UPDATE public.form_submissions s SET tracking = v
    WHERE s.id = (
      SELECT x.id FROM public.form_submissions x
      WHERE x.form_id = p_form_id AND x.created_at = now() AND x.contact_id IS NOT DISTINCT FROM v_contact AND x.tracking = '{}'::jsonb
      LIMIT 1);
    IF v_contact IS NOT NULL THEN PERFORM app.apply_contact_tracking(v_contact, v); END IF;
  END IF;
  RETURN v_contact;
END; $$;

REVOKE ALL ON FUNCTION app.submit_form(uuid, jsonb, jsonb, jsonb, jsonb, boolean, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submit_form(uuid, jsonb, jsonb, jsonb, jsonb, boolean, jsonb) TO anon, authenticated;

-- Website (HTML) page forms with tracking (the hidden inputs the page gets automatically).
CREATE FUNCTION app.submit_site_form(p_page_id uuid, p_contact jsonb, p_fields jsonb, p_tracking jsonb) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_contact uuid;
BEGIN
  IF pg_column_size(p_tracking) > 20000 THEN
    RAISE EXCEPTION 'submission too large' USING ERRCODE = '22001';
  END IF;
  v_contact := app.submit_site_form(p_page_id, p_contact, p_fields);
  PERFORM app.apply_contact_tracking(v_contact, p_tracking);
  RETURN v_contact;
END; $$;

REVOKE ALL ON FUNCTION app.submit_site_form(uuid, jsonb, jsonb, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submit_site_form(uuid, jsonb, jsonb, jsonb) TO anon, authenticated;


-- Templates (snapshots): system fields aren't captured, and a template field whose key the new
-- account already has (the tracking fields) is skipped rather than failing the copy.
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
  IF pg_column_size(v_contents) > 5000000 THEN RAISE EXCEPTION 'that account is too big for a snapshot (5 MB)' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.snapshots (agency_id, name, description, source_sub_account_id, contents, counts, created_by)
  VALUES (p_agency_id, trim(p_name), nullif(trim(coalesce(p_description, '')), ''), p_source_sub_account_id, v_contents, v_counts, auth.uid())
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;

CREATE OR REPLACE FUNCTION app.apply_snapshot_internal(p_snapshot_id uuid, p_sub_account_id uuid, p_actor uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE snap record; v_agency uuid; v_text text; v_old text; v_contents jsonb; t text; v_over jsonb;
BEGIN
  SELECT * INTO snap FROM public.snapshots WHERE id = p_snapshot_id;
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account_id;
  IF snap.id IS NULL OR v_agency IS DISTINCT FROM snap.agency_id THEN RAISE EXCEPTION 'snapshot not found' USING ERRCODE = 'P0002'; END IF;
  v_text := snap.contents::text;
  FOR v_old IN SELECT DISTINCT e ->> 'id' FROM jsonb_each(snap.contents) j(k, arr), jsonb_array_elements(j.arr) e WHERE e ? 'id' LOOP
    v_text := replace(v_text, v_old, gen_random_uuid()::text);
  END LOOP;
  IF snap.source_sub_account_id IS NOT NULL THEN v_text := replace(v_text, snap.source_sub_account_id::text, p_sub_account_id::text); END IF;
  v_contents := v_text::jsonb;
  FOREACH t IN ARRAY ARRAY['custom_field_definitions', 'custom_values', 'pipelines', 'pipeline_stages', 'forms', 'pages', 'workflows', 'funnels', 'funnel_steps'] LOOP
    CONTINUE WHEN NOT v_contents ? t;
    v_over := jsonb_build_object('agency_id', v_agency, 'sub_account_id', p_sub_account_id, 'created_at', now(), 'updated_at', now(), 'created_by', p_actor)
      || CASE t WHEN 'pages' THEN jsonb_build_object('published_content', NULL, 'published_at', NULL)
                WHEN 'workflows' THEN jsonb_build_object('status', 'draft', 'date_checked_on', NULL)
                WHEN 'funnels' THEN jsonb_build_object('status', 'draft', 'published_at', NULL)
                WHEN 'custom_field_definitions' THEN jsonb_build_object('is_system', false, 'read_only', false)
                ELSE '{}'::jsonb END;
    -- A field whose key the account already has (the tracking fields every account gets) is skipped.
    EXECUTE format('INSERT INTO public.%1$I SELECT (jsonb_populate_record(NULL::public.%1$I, e || $2)).* FROM jsonb_array_elements($1) e%2$s', t,
      CASE WHEN t = 'custom_field_definitions' THEN ' ON CONFLICT ON CONSTRAINT custom_field_definitions_key_unique DO NOTHING' ELSE '' END)
      USING v_contents -> t, v_over;
  END LOOP;
END; $$;
