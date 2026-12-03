-- Scored surveys (forms): the outcome's tags and the total in the chosen contact field, from the
-- survey_outcome / survey_score the server puts in p_meta (visitors' own survey_* keys are dropped
-- first). Otherwise as 0209.
CREATE OR REPLACE FUNCTION app.submit_form(p_form_id uuid, p_contact jsonb, p_custom jsonb, p_answers jsonb, p_meta jsonb, p_disqualified boolean DEFAULT false)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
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
        first_name = coalesce(v_first, c.first_name),
        last_name = coalesce(v_last, c.last_name),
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
