-- Workflow triggers can name several forms, calendars, products or webinars ("formIds" etc.; the
-- older single "formId" still works), and contacts are matched by phone digits, not the exact text:
-- "+91 98765 43210", "098765 43210" and "9876543210" are the same person.

-- The part of a phone number that identifies it: its last 10 digits (the national number for India
-- and most countries), or all of them when shorter. Fewer than 7 digits is not a phone number.
CREATE FUNCTION app.phone_key(p_phone text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = '' AS $$
  SELECT CASE WHEN length(d) >= 10 THEN right(d, 10) WHEN length(d) >= 7 THEN d END
  FROM (SELECT regexp_replace(coalesce(p_phone, ''), '\D', '', 'g') AS d) x;
$$;
--> statement-breakpoint
CREATE INDEX contacts_phone_key_idx ON public.contacts (sub_account_id, app.phone_key(phone)) WHERE phone IS NOT NULL;
--> statement-breakpoint

-- The contact an email or phone belongs to in a client account: the email first, then the phone
-- (the same text first, then the same digits; the oldest contact wins).
CREATE FUNCTION app.match_contact(p_sub_account_id uuid, p_email text, p_phone text) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v uuid; v_email text := nullif(lower(trim(p_email)), ''); v_phone text := nullif(trim(p_phone), ''); v_key text := app.phone_key(p_phone);
BEGIN
  IF v_email IS NOT NULL THEN
    SELECT c.id INTO v FROM public.contacts c WHERE c.sub_account_id = p_sub_account_id AND lower(c.email) = v_email ORDER BY c.created_at LIMIT 1;
    IF v IS NOT NULL THEN RETURN v; END IF;
  END IF;
  IF v_key IS NOT NULL THEN
    SELECT c.id INTO v FROM public.contacts c
    WHERE c.sub_account_id = p_sub_account_id AND c.phone IS NOT NULL AND app.phone_key(c.phone) = v_key
    ORDER BY (c.phone = v_phone) DESC, c.created_at LIMIT 1;
  END IF;
  RETURN v;
END; $$;
--> statement-breakpoint

-- Does a workflow trigger cover this form/calendar/product/webinar? "<key>s" (a list) wins when it
-- has ids; otherwise the single "<key>" (empty = any).
CREATE FUNCTION app.trigger_ref_ok(p_trigger jsonb, p_key text, p_ref text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN jsonb_typeof(p_trigger -> (p_key || 's')) = 'array' AND jsonb_array_length(p_trigger -> (p_key || 's')) > 0
    THEN (p_trigger -> (p_key || 's')) ? p_ref
    ELSE coalesce(p_trigger ->> p_key, '') IN ('', p_ref) END;
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.enroll_contact(p_sub_account_id uuid, p_contact_id uuid, p_type text, p_ref text, p_tag text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record;
BEGIN
  -- The same event may complete other runs first (exit goals).
  PERFORM app.exit_workflows(p_sub_account_id, p_contact_id, p_type, p_tag);
  FOR r IN
    SELECT w.id, w.agency_id FROM public.workflows w
    WHERE w.sub_account_id = p_sub_account_id AND w.status = 'active' AND w.trigger ->> 'type' = p_type
      AND CASE p_type
        WHEN 'form_submitted' THEN app.trigger_ref_ok(w.trigger, 'formId', p_ref)
        WHEN 'form_started' THEN app.trigger_ref_ok(w.trigger, 'formId', p_ref)
        WHEN 'appointment_booked' THEN app.trigger_ref_ok(w.trigger, 'calendarId', p_ref)
        WHEN 'appointment_no_show' THEN app.trigger_ref_ok(w.trigger, 'calendarId', p_ref)
        WHEN 'appointment_completed' THEN app.trigger_ref_ok(w.trigger, 'calendarId', p_ref)
        -- p_ref is "<course id>:<module number>" (1 = the course's first module).
        WHEN 'module_completed' THEN coalesce(w.trigger ->> 'courseId', '') IN ('', split_part(p_ref, ':', 1))
          AND coalesce(nullif(w.trigger ->> 'moduleNumber', ''), '0') IN ('0', split_part(p_ref, ':', 2))
        WHEN 'order_paid' THEN app.trigger_ref_ok(w.trigger, 'productId', p_ref)
        WHEN 'order_refunded' THEN app.trigger_ref_ok(w.trigger, 'productId', p_ref)
        WHEN 'subscription_renewed' THEN app.trigger_ref_ok(w.trigger, 'productId', p_ref)
        WHEN 'subscription_payment_failed' THEN app.trigger_ref_ok(w.trigger, 'productId', p_ref)
        WHEN 'subscription_ended' THEN app.trigger_ref_ok(w.trigger, 'productId', p_ref)
        WHEN 'subscription_trial_started' THEN app.trigger_ref_ok(w.trigger, 'productId', p_ref)
        WHEN 'subscription_plan_changed' THEN app.trigger_ref_ok(w.trigger, 'productId', p_ref)
        WHEN 'tag_added' THEN lower(w.trigger ->> 'tag') = lower(p_tag)
        WHEN 'webinar_registered' THEN app.trigger_ref_ok(w.trigger, 'webinarId', p_ref)
        WHEN 'webinar_attended' THEN app.trigger_ref_ok(w.trigger, 'webinarId', p_ref)
        WHEN 'webinar_missed' THEN app.trigger_ref_ok(w.trigger, 'webinarId', p_ref)
        WHEN 'webinar_offer_clicked' THEN app.trigger_ref_ok(w.trigger, 'webinarId', p_ref)
        WHEN 'trigger_link_clicked' THEN coalesce(w.trigger ->> 'linkId', '') IN ('', p_ref)
        ELSE true END
  LOOP
    WITH ins AS (
      INSERT INTO public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id)
      VALUES (r.agency_id, p_sub_account_id, r.id, p_contact_id)
      ON CONFLICT (workflow_id, contact_id) WHERE status = 'active' DO NOTHING
      RETURNING id
    )
    INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, kind, detail)
    SELECT r.agency_id, p_sub_account_id, r.id, ins.id, p_contact_id, 'enrolled', p_type FROM ins;
  END LOOP;
END;
$$;

--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.upsert_public_contact(p_agency_id uuid, p_sub_account_id uuid, p_contact jsonb, p_tags text[], p_source text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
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
      last_name = coalesce(v_last, c.last_name),
      email = coalesce(c.email, v_email),
      phone = coalesce(v_phone, c.phone),
      tags = ARRAY(SELECT DISTINCT unnest(c.tags || v_tags))
    WHERE c.id = v_contact;
  END IF;
  RETURN v_contact;
END;
$$;

--> statement-breakpoint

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
REVOKE ALL ON FUNCTION app.match_contact(uuid, text, text), app.trigger_ref_ok(jsonb, text, text), app.phone_key(text) FROM public;
--> statement-breakpoint
-- The contacts index computes the key on every insert or phone change made by a signed-in person.
GRANT EXECUTE ON FUNCTION app.phone_key(text) TO authenticated, app_service;
