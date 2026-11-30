-- Forms: disqualify rules. The app decides whether the answers matched a rule (from the form's
-- own settings); the tags to add still come only from the form's settings.
DROP FUNCTION app.submit_form(uuid, jsonb, jsonb, jsonb, jsonb);
--> statement-breakpoint
CREATE FUNCTION app.submit_form(p_form_id uuid, p_contact jsonb, p_custom jsonb, p_answers jsonb, p_meta jsonb, p_disqualified boolean DEFAULT false)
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
BEGIN
  SELECT * INTO f FROM public.forms WHERE id = p_form_id AND status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'form not available' USING ERRCODE = 'P0002';
  END IF;
  IF pg_column_size(p_answers) > 50000 OR pg_column_size(p_custom) > 50000 OR pg_column_size(p_meta) > 5000 THEN
    RAISE EXCEPTION 'submission too large' USING ERRCODE = '22001';
  END IF;

  SELECT coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) INTO v_custom
  FROM jsonb_each(coalesce(p_custom, '{}'::jsonb)) e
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
  ) t
  WHERE length(t) BETWEEN 1 AND 50;

  IF v_email IS NOT NULL OR v_phone IS NOT NULL OR v_first IS NOT NULL OR v_last IS NOT NULL THEN
    IF v_email IS NOT NULL THEN
      SELECT c.id INTO v_contact FROM public.contacts c WHERE c.sub_account_id = f.sub_account_id AND lower(c.email) = v_email;
    END IF;
    IF v_contact IS NULL AND v_phone IS NOT NULL THEN
      SELECT c.id INTO v_contact FROM public.contacts c
      WHERE c.sub_account_id = f.sub_account_id AND c.phone = v_phone ORDER BY c.created_at LIMIT 1;
    END IF;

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
    SELECT string_agg((a ->> 'label') || ': ' || left(a ->> 'value', 500), E'\n') INTO v_summary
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
REVOKE ALL ON FUNCTION app.submit_form(uuid, jsonb, jsonb, jsonb, jsonb, boolean) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.submit_form(uuid, jsonb, jsonb, jsonb, jsonb, boolean) TO anon, authenticated;
--> statement-breakpoint

-- Calendars: contacts with a blocked tag (e.g. "disqualified") can't book online.
CREATE OR REPLACE FUNCTION app.book_appointment(p_calendar_id uuid, p_starts_at timestamptz, p_contact jsonb, p_notes text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c record;
  v_ends timestamptz;
  v_contact uuid;
  v_id uuid;
  v_email text := nullif(lower(trim(p_contact ->> 'email')), '');
  v_phone text := nullif(trim(p_contact ->> 'phone'), '');
BEGIN
  SELECT * INTO c FROM public.calendars WHERE id = p_calendar_id AND status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION 'calendar not available' USING ERRCODE = 'P0002'; END IF;
  IF p_starts_at < now() + make_interval(mins => c.min_notice_minutes) - interval '1 minute'
     OR p_starts_at > now() + make_interval(days => c.max_days_ahead + 1) THEN
    RAISE EXCEPTION 'outside booking window' USING ERRCODE = '22023';
  END IF;
  IF v_email IS NULL AND v_phone IS NULL THEN
    RAISE EXCEPTION 'email or phone required' USING ERRCODE = '22023';
  END IF;
  IF cardinality(c.blocked_tags) > 0 AND EXISTS (
    SELECT 1 FROM public.contacts ct
    WHERE ct.sub_account_id = c.sub_account_id AND ct.tags && c.blocked_tags
      AND ((v_email IS NOT NULL AND lower(ct.email) = v_email) OR (v_phone IS NOT NULL AND ct.phone = v_phone))
  ) THEN
    RAISE EXCEPTION 'not eligible to book' USING ERRCODE = 'P0003';
  END IF;
  v_ends := p_starts_at + make_interval(mins => c.duration_minutes);

  PERFORM pg_advisory_xact_lock(hashtextextended(p_calendar_id::text, 0));
  IF EXISTS (
    SELECT 1 FROM public.appointments a
    WHERE a.calendar_id = c.id AND a.status = 'booked'
      AND tstzrange(a.starts_at - make_interval(mins => c.buffer_minutes), a.ends_at + make_interval(mins => c.buffer_minutes))
          && tstzrange(p_starts_at, v_ends)
  ) THEN
    RAISE EXCEPTION 'slot taken' USING ERRCODE = '23P01';
  END IF;

  v_contact := app.upsert_public_contact(c.agency_id, c.sub_account_id, p_contact, c.tags, 'Booking: ' || c.name);
  INSERT INTO public.appointments (agency_id, sub_account_id, calendar_id, contact_id, starts_at, ends_at, notes, source)
  VALUES (c.agency_id, c.sub_account_id, c.id, v_contact, p_starts_at, v_ends, left(nullif(trim(p_notes), ''), 2000), 'booking page')
  RETURNING id INTO v_id;
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
  VALUES (c.agency_id, c.sub_account_id, v_contact,
    left('Booked "' || c.name || '" for ' || to_char(p_starts_at AT TIME ZONE c.timezone, 'Dy DD Mon YYYY, HH12:MI AM') || ' (' || c.timezone || ')'
      || coalesce(E'\n\n' || nullif(trim(p_notes), ''), ''), 4000));
  RETURN v_id;
END;
$$;
