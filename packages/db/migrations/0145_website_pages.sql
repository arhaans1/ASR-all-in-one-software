-- Websites: pages written as a whole HTML document (content.html, e.g. built by an AI through MCP).
-- They're served as-is in a sandbox, and their forms post leads here: the contact is created or
-- updated and gets a deal in the sub-account's "Website Leads" pipeline (made on the first lead).

-- Which kind of published page a web address is ('html' or 'sections'), so the app can serve HTML
-- pages as raw documents. NULL when nothing is published there.
CREATE FUNCTION app.published_page_kind(p_sub_account_id uuid, p_slug text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN p.published_content ? 'html' THEN 'html' ELSE 'sections' END
  FROM public.pages p
  WHERE p.sub_account_id = p_sub_account_id AND p.slug = p_slug AND p.published_content IS NOT NULL;
$$;
--> statement-breakpoint

-- A visitor sent a form on a published HTML page. p_contact: email, phone, first_name, last_name;
-- p_fields: everything else they typed (saved as a note). Returns the contact.
CREATE FUNCTION app.submit_site_form(p_page_id uuid, p_contact jsonb, p_fields jsonb) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  pg record; v_contact uuid; v_pipeline uuid; v_stage uuid; v_note text; k text; v text; n int := 0;
  v_name text := nullif(trim(concat_ws(' ', nullif(trim(p_contact ->> 'first_name'), ''), nullif(trim(p_contact ->> 'last_name'), ''))), '');
BEGIN
  SELECT * INTO pg FROM public.pages WHERE id = p_page_id AND published_content ? 'html';
  IF NOT FOUND THEN RAISE EXCEPTION 'page not available' USING ERRCODE = 'P0002'; END IF;
  IF nullif(trim(p_contact ->> 'email'), '') IS NULL AND nullif(trim(p_contact ->> 'phone'), '') IS NULL THEN
    RAISE EXCEPTION 'email or phone required' USING ERRCODE = '22023';
  END IF;
  v_contact := app.upsert_public_contact(pg.agency_id, pg.sub_account_id, p_contact, ARRAY['website-lead'], 'Website: ' || pg.title);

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
REVOKE ALL ON FUNCTION app.published_page_kind(uuid, text), app.submit_site_form(uuid, jsonb, jsonb) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.published_page_kind(uuid, text), app.submit_site_form(uuid, jsonb, jsonb) TO anon, authenticated;
