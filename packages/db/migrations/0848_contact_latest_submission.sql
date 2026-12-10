-- Contacts follow their latest submission (0848).
-- 1) A form submission's name replaces the stored one: first AND last name, so a one-word name clears an old last name
--    (before, "Asr" over "Asr Srivastv" kept "Srivastv"). Forms, the two-step form's first step and website (HTML) page
--    forms; bookings, chats, inbound messages and checkouts still only fill in what's missing.
-- 2) visitor_id follows the latest submission or order like session_id / fbp / IP; the first one is kept in the new
--    first_visitor_id (filled once, from visitor_id).
-- 3) "Move deal" in an "Order paid" automation gives the deal the paid order's amount (paise to rupees), refreshes its
--    title from the step's title (rendered with the contact's current name) and marks it won when the stage is a won
--    stage ("Won", "Closed won"); otherwise it stays open with the value.

CREATE OR REPLACE FUNCTION app.upsert_public_contact(p_agency_id uuid, p_sub_account_id uuid, p_contact jsonb, p_tags text[], p_source text, p_replace_name boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_contact uuid;
  v_email text := nullif(lower(trim(p_contact ->> 'email')), '');
  v_phone text := nullif(trim(p_contact ->> 'phone'), '');
  v_first text := left(nullif(trim(p_contact ->> 'first_name'), ''), 100);
  v_last text := left(nullif(trim(p_contact ->> 'last_name'), ''), 100);
  v_tags text[] := ARRAY(SELECT DISTINCT t FROM unnest(coalesce(p_tags, '{}')) t WHERE length(t) BETWEEN 1 AND 50);
BEGIN
  v_contact := app.match_contact(p_sub_account_id, v_email, v_phone);
  IF v_contact IS NULL THEN
    INSERT INTO public.contacts (agency_id, sub_account_id, first_name, last_name, email, phone, tags, source)
    VALUES (p_agency_id, p_sub_account_id, v_first, v_last, v_email, v_phone, v_tags, left(p_source, 120))
    RETURNING id INTO v_contact;
  ELSE
    UPDATE public.contacts c SET
      first_name = coalesce(v_first, c.first_name),
      -- p_replace_name (form submissions): a submitted first name brings its own last name, even none.
      last_name = CASE WHEN p_replace_name AND v_first IS NOT NULL THEN v_last ELSE coalesce(v_last, c.last_name) END,
      email = coalesce(c.email, v_email),
      phone = coalesce(v_phone, c.phone),
      tags = ARRAY(SELECT DISTINCT unnest(c.tags || v_tags))
    WHERE c.id = v_contact;
  END IF;
  RETURN v_contact;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.upsert_public_contact(uuid, uuid, jsonb, text[], text, boolean) FROM public;
--> statement-breakpoint

-- Everything else keeps filling in only what's missing.
CREATE OR REPLACE FUNCTION app.upsert_public_contact(p_agency_id uuid, p_sub_account_id uuid, p_contact jsonb, p_tags text[], p_source text)
 RETURNS uuid
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
  SELECT app.upsert_public_contact(p_agency_id, p_sub_account_id, p_contact, p_tags, p_source, false);
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.submit_form(p_form_id uuid, p_contact jsonb, p_custom jsonb, p_answers jsonb, p_meta jsonb, p_disqualified boolean DEFAULT false)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  f record;
  v_contact uuid;
  v_email text := nullif(lower(trim(p_contact ->> 'email')), '');
  v_phone text := nullif(trim(p_contact ->> 'phone'), '');
  v_first text := left(nullif(trim(p_contact ->> 'first_name'), ''), 100);
  v_last text := left(nullif(trim(p_contact ->> 'last_name'), ''), 100);
  v_company text := left(nullif(trim(p_contact ->> 'company_name'), ''), 200);
  v_custom jsonb;
  v_tags text[];
  v_summary text;
  v_scoring jsonb;
BEGIN
  SELECT * INTO f FROM public.forms WHERE id = p_form_id AND status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'form not available' USING ERRCODE = 'P0002';
  END IF;
  IF pg_column_size(p_answers) > 50000 OR pg_column_size(p_custom) > 50000 OR pg_column_size(p_meta) > 5000 THEN
    RAISE EXCEPTION 'submission too large' USING ERRCODE = '22001';
  END IF;

  v_scoring := CASE WHEN f.settings -> 'scoring' ->> 'enabled' = 'true' THEN f.settings -> 'scoring' END;
  SELECT coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) INTO v_custom
  FROM jsonb_each(coalesce(p_custom, '{}'::jsonb)
    -- Scored surveys: the total, in the number field the form chose (the server sets survey_score).
    || CASE WHEN nullif(v_scoring ->> 'scoreFieldKey', '') IS NOT NULL AND coalesce(p_meta ->> 'survey_score', '') ~ '^-?[0-9]{1,7}$'
         THEN jsonb_build_object(v_scoring ->> 'scoreFieldKey', (p_meta ->> 'survey_score')::int) ELSE '{}'::jsonb END) e
  WHERE EXISTS (
    SELECT 1 FROM public.custom_field_definitions d
    WHERE d.sub_account_id = f.sub_account_id AND d.object = 'contact' AND d.key = e.key);

  SELECT coalesce(array_agg(DISTINCT t), '{}') INTO v_tags
  FROM jsonb_array_elements_text(
    coalesce(f.settings -> 'tags', '[]'::jsonb)
    || CASE WHEN p_disqualified THEN
         CASE WHEN jsonb_array_length(coalesce(f.settings -> 'disqualify' -> 'tags', '[]'::jsonb)) > 0
           THEN f.settings -> 'disqualify' -> 'tags' ELSE '["disqualified"]'::jsonb END
       ELSE '[]'::jsonb END
    -- Scored surveys: the outcome's tags (an index into the form's own outcomes, set by the server).
    || CASE WHEN coalesce(p_meta ->> 'survey_outcome', '') ~ '^[0-9]$' THEN
         CASE WHEN jsonb_typeof(v_scoring -> 'outcomes' -> ((p_meta ->> 'survey_outcome')::int) -> 'tags') = 'array'
           THEN v_scoring -> 'outcomes' -> ((p_meta ->> 'survey_outcome')::int) -> 'tags' ELSE '[]'::jsonb END
       ELSE '[]'::jsonb END
  ) t
  WHERE length(t) BETWEEN 1 AND 50;

  IF v_email IS NOT NULL OR v_phone IS NOT NULL OR v_first IS NOT NULL OR v_last IS NOT NULL THEN
    v_contact := app.match_contact(f.sub_account_id, v_email, v_phone);

    IF v_contact IS NULL THEN
      INSERT INTO public.contacts (agency_id, sub_account_id, first_name, last_name, email, phone, company_name, tags, custom_fields, source)
      VALUES (f.agency_id, f.sub_account_id, v_first, v_last, v_email, v_phone, v_company, v_tags, v_custom, left('Form: ' || f.name, 120))
      RETURNING id INTO v_contact;
    ELSE
      UPDATE public.contacts c SET
        -- The name they just typed replaces the stored one; a one-word name clears the last name (0848).
        first_name = coalesce(v_first, c.first_name),
        last_name = CASE WHEN v_first IS NOT NULL THEN v_last ELSE coalesce(v_last, c.last_name) END,
        email = coalesce(c.email, v_email),
        phone = coalesce(v_phone, c.phone),
        company_name = coalesce(v_company, c.company_name),
        tags = ARRAY(SELECT DISTINCT unnest(c.tags || v_tags)),
        custom_fields = c.custom_fields || v_custom
      WHERE c.id = v_contact;
    END IF;
  END IF;

  INSERT INTO public.form_submissions (agency_id, sub_account_id, form_id, contact_id, answers, meta, disqualified)
  VALUES (f.agency_id, f.sub_account_id, f.id, v_contact, coalesce(p_answers, '[]'::jsonb), coalesce(p_meta, '{}'::jsonb), p_disqualified);

  IF v_contact IS NOT NULL THEN
    SELECT string_agg((a ->> 'label') || ': ' || CASE WHEN (a ->> 'value') LIKE 'signature:v1:%' THEN 'Signed (drawn signature, see the response)' ELSE left(a ->> 'value', 500) END, E'\n') INTO v_summary
    FROM jsonb_array_elements(coalesce(p_answers, '[]'::jsonb)) a;
    INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
    VALUES (f.agency_id, f.sub_account_id, v_contact,
      left('Submitted the form "' || f.name || '"' || CASE WHEN p_disqualified THEN ' (disqualified by an answer)' ELSE '' END
        || coalesce(E'\n\n' || v_summary, ''), 10000));
  END IF;
  RETURN v_contact;
END;
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.save_form_lead(p_form_id uuid, p_contact jsonb, p_custom jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  f record;
  v_contact uuid;
  v_custom jsonb;
  v_note text;
BEGIN
  SELECT * INTO f FROM public.forms WHERE id = p_form_id AND status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION 'form not available' USING ERRCODE = 'P0002'; END IF;
  IF coalesce((f.settings ->> 'saveFirstStep')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'this form saves leads on submit only' USING ERRCODE = '22023';
  END IF;
  IF pg_column_size(p_contact) > 5000 OR pg_column_size(p_custom) > 20000 THEN
    RAISE EXCEPTION 'too large' USING ERRCODE = '22001';
  END IF;
  IF nullif(trim(p_contact ->> 'email'), '') IS NULL AND nullif(trim(p_contact ->> 'phone'), '') IS NULL THEN
    RAISE EXCEPTION 'email or phone required' USING ERRCODE = '22023';
  END IF;

  v_contact := app.upsert_public_contact(f.agency_id, f.sub_account_id, p_contact, '{}', 'Form: ' || f.name, true);

  SELECT coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) INTO v_custom
  FROM jsonb_each(coalesce(p_custom, '{}'::jsonb)) e
  WHERE EXISTS (SELECT 1 FROM public.custom_field_definitions d
                WHERE d.sub_account_id = f.sub_account_id AND d.object = 'contact' AND d.key = e.key);
  IF v_custom <> '{}'::jsonb THEN
    UPDATE public.contacts c SET custom_fields = c.custom_fields || v_custom WHERE c.id = v_contact;
  END IF;

  -- One note a day per form, however often they go back and forth between the steps.
  v_note := left('Started the form "' || f.name || '" (first step saved)', 300);
  IF NOT EXISTS (SELECT 1 FROM public.contact_notes n WHERE n.contact_id = v_contact AND n.body = v_note AND n.created_at > now() - interval '1 day') THEN
    INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
    VALUES (f.agency_id, f.sub_account_id, v_contact, v_note);
  END IF;

  PERFORM app.enroll_contact(f.sub_account_id, v_contact, 'form_started', f.id::text, NULL);
END;
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.submit_site_form(p_page_id uuid, p_contact jsonb, p_fields jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  pg record; v_contact uuid; v_pipeline uuid; v_stage uuid; v_note text; k text; v text; n int := 0;
  v_name text := nullif(trim(concat_ws(' ', nullif(trim(p_contact ->> 'first_name'), ''), nullif(trim(p_contact ->> 'last_name'), ''))), '');
BEGIN
  SELECT * INTO pg FROM public.pages WHERE id = p_page_id AND published_content ? 'html';
  IF NOT FOUND THEN RAISE EXCEPTION 'page not available' USING ERRCODE = 'P0002'; END IF;
  IF nullif(trim(p_contact ->> 'email'), '') IS NULL AND nullif(trim(p_contact ->> 'phone'), '') IS NULL THEN
    RAISE EXCEPTION 'email or phone required' USING ERRCODE = '22023';
  END IF;
  v_contact := app.upsert_public_contact(pg.agency_id, pg.sub_account_id, p_contact, ARRAY['website-lead'], 'Website: ' || pg.title, true);

  v_note := 'Website form on "' || pg.title || '"';
  IF jsonb_typeof(p_fields) = 'object' THEN
    FOR k, v IN SELECT key, value FROM jsonb_each_text(p_fields) LOOP
      n := n + 1;
      EXIT WHEN n > 40;
      v_note := v_note || E'\n' || left(k, 64) || ': ' || left(v, 5000);
    END LOOP;
  END IF;
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body) VALUES (pg.agency_id, pg.sub_account_id, v_contact, left(v_note, 50000));

  -- One "Website Leads" pipeline per sub-account, made with its stages on the first lead.
  PERFORM pg_advisory_xact_lock(hashtext('website-leads:' || pg.sub_account_id::text));
  SELECT id INTO v_pipeline FROM public.pipelines WHERE sub_account_id = pg.sub_account_id AND name = 'Website Leads' ORDER BY created_at LIMIT 1;
  IF v_pipeline IS NULL THEN
    INSERT INTO public.pipelines (agency_id, sub_account_id, name) VALUES (pg.agency_id, pg.sub_account_id, 'Website Leads') RETURNING id INTO v_pipeline;
    INSERT INTO public.pipeline_stages (agency_id, sub_account_id, pipeline_id, name, position)
    SELECT pg.agency_id, pg.sub_account_id, v_pipeline, s.name, s.pos - 1
    FROM unnest(ARRAY['New Lead', 'Contacted', 'Qualified', 'Won', 'Lost']) WITH ORDINALITY AS s(name, pos);
  END IF;
  -- A deal at "New Lead" (or the first stage, if it was renamed), unless they already have an open one here.
  SELECT id INTO v_stage FROM public.pipeline_stages WHERE pipeline_id = v_pipeline ORDER BY (name = 'New Lead') DESC, position LIMIT 1;
  IF v_stage IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.opportunities o WHERE o.pipeline_id = v_pipeline AND o.contact_id = v_contact AND o.status = 'open'
  ) THEN
    INSERT INTO public.opportunities (agency_id, sub_account_id, pipeline_id, stage_id, contact_id, title)
    VALUES (pg.agency_id, pg.sub_account_id, v_pipeline, v_stage, v_contact,
      left(coalesce(v_name, nullif(trim(p_contact ->> 'email'), ''), trim(p_contact ->> 'phone')) || ': ' || pg.title, 200));
  END IF;

  PERFORM app.enroll_contact(pg.sub_account_id, v_contact, 'website_form_submitted', pg.id::text, NULL);
  RETURN v_contact;
END; $$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.tracking_field_catalog()
 RETURNS TABLE(key text, label text, type public.custom_field_type, rule text, pos integer)
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $$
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
    ('visitor_id', 'Visitor id', 'text', 'latest', 21),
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
    ('first_msclkid', 'First Microsoft click id (msclkid)', 'text', 'once', 41),
    ('first_visitor_id', 'First visitor id', 'text', 'once', 42)
  ) x(k, l, t, r, p);
$$;
--> statement-breakpoint


CREATE OR REPLACE FUNCTION app.apply_contact_tracking(p_contact_id uuid, p_tracking jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v jsonb := app.clean_tracking(p_tracking);
  v_cf jsonb; v_new jsonb; v_touch text[]; v_latest text[]; v_once text[]; k text;
BEGIN
  IF v = '{}'::jsonb THEN RETURN; END IF;
  -- The first visitor id is the visitor id of the first submission that had one.
  IF v ? 'visitor_id' AND NOT v ? 'first_visitor_id' THEN v := v || jsonb_build_object('first_visitor_id', v -> 'visitor_id'); END IF;
  SELECT array_agg(key) FILTER (WHERE rule = 'touch'), array_agg(key) FILTER (WHERE rule = 'latest'), array_agg(key) FILTER (WHERE rule = 'once')
  INTO v_touch, v_latest, v_once FROM app.tracking_field_catalog();
  SELECT coalesce(custom_fields, '{}'::jsonb) INTO v_cf FROM public.contacts WHERE id = p_contact_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  v_new := v_cf;
  -- Contacts from before 0848: their stored visitor id was the first one.
  IF coalesce(v_new ->> 'first_visitor_id', '') = '' AND coalesce(v_new ->> 'visitor_id', '') <> '' THEN
    v_new := v_new || jsonb_build_object('first_visitor_id', v_new -> 'visitor_id');
  END IF;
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
--> statement-breakpoint

-- The new "First visitor id" field in every client account, filled in for the contacts that have a visitor id.
SELECT app.seed_tracking_fields(id) FROM public.sub_accounts;
--> statement-breakpoint
UPDATE public.contacts SET custom_fields = custom_fields || jsonb_build_object('first_visitor_id', custom_fields -> 'visitor_id')
WHERE coalesce(custom_fields ->> 'visitor_id', '') <> '' AND coalesce(custom_fields ->> 'first_visitor_id', '') = '';
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.workflow_move_opportunity(p_id uuid, p_pipeline_id uuid, p_stage_id uuid, p_create boolean, p_title text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  e record; v_opp uuid; v_trigger jsonb; v_amount integer; v_currency text; v_won boolean;
  -- "{{contact.name}}: {{funnel.event_title}}" with an empty part leaves a stray ": ".
  v_title text := left(nullif(btrim(coalesce(p_title, ''), E' \t\r\n:|-'), ''), 200);
BEGIN
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id;
  IF NOT FOUND THEN RETURN 'none'; END IF;
  -- The stage must belong to the pipeline, and the pipeline to this client account.
  IF NOT EXISTS (SELECT 1 FROM public.pipeline_stages s JOIN public.pipelines p ON p.id = s.pipeline_id
                 WHERE s.id = p_stage_id AND p.id = p_pipeline_id AND p.sub_account_id = e.sub_account_id) THEN
    RETURN 'none';
  END IF;

  -- An "Order paid" run: the paid order that started it (this contact's latest paid order of the trigger's product,
  -- or with it as the order bump, paid since the run began; a day's slack for the time between payment and the run).
  SELECT w.trigger INTO v_trigger FROM public.workflows w WHERE w.id = e.workflow_id;
  IF v_trigger ->> 'type' = 'order_paid' THEN
    SELECT o.amount, o.currency INTO v_amount, v_currency FROM public.orders o
    WHERE o.sub_account_id = e.sub_account_id AND o.contact_id = e.contact_id AND o.status = 'paid'
      AND o.paid_at >= e.enrolled_at - interval '1 day'
      AND (app.trigger_ref_ok(v_trigger, 'productId', o.product_id::text)
        OR (o.bump_product_id IS NOT NULL AND app.trigger_ref_ok(v_trigger, 'productId', o.bump_product_id::text)))
    ORDER BY o.paid_at DESC LIMIT 1;
    v_won := v_amount IS NOT NULL AND EXISTS (SELECT 1 FROM public.pipeline_stages s WHERE s.id = p_stage_id AND s.name ~* '\mwon\M');
  END IF;

  SELECT o.id INTO v_opp FROM public.opportunities o
  WHERE o.contact_id = e.contact_id AND o.pipeline_id = p_pipeline_id AND o.sub_account_id = e.sub_account_id
  ORDER BY o.created_at DESC LIMIT 1;
  IF v_opp IS NULL THEN
    IF NOT p_create THEN RETURN 'none'; END IF;
    v_opp := app.workflow_create_opportunity(p_id, p_pipeline_id, p_stage_id, coalesce(v_title, 'New deal'), coalesce(v_amount / 100.0, 0));
    IF v_amount IS NOT NULL THEN
      UPDATE public.opportunities SET currency = upper(v_currency), status = CASE WHEN v_won THEN 'won'::public.opportunity_status ELSE status END
      WHERE id = v_opp;
    END IF;
    RETURN 'created';
  END IF;

  IF v_amount IS NULL THEN
    UPDATE public.opportunities SET stage_id = p_stage_id WHERE id = v_opp AND stage_id IS DISTINCT FROM p_stage_id;
  ELSE
    UPDATE public.opportunities SET
      stage_id = p_stage_id,
      value = round(v_amount / 100.0, 2),
      currency = upper(v_currency),
      title = coalesce(v_title, title),
      status = CASE WHEN v_won THEN 'won'::public.opportunity_status ELSE status END
    WHERE id = v_opp;
  END IF;
  RETURN 'moved';
END; $$;
