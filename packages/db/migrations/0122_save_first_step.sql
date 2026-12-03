-- Two-step forms (docs/FORMS.md "Save the lead after the first step"): a visitor who finishes
-- step 1 of a multi-step form with saveFirstStep on is saved as a contact straight away, and
-- "Started a form" automations run. Finishing the form (a normal submission) can end them (goal).

-- Signed-out visitors: only through this function, and only for forms that switched it on.
CREATE FUNCTION app.save_form_lead(p_form_id uuid, p_contact jsonb, p_custom jsonb)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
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

  v_contact := app.upsert_public_contact(f.agency_id, f.sub_account_id, p_contact, '{}', 'Form: ' || f.name);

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
REVOKE ALL ON FUNCTION app.save_form_lead(uuid, jsonb, jsonb) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.save_form_lead(uuid, jsonb, jsonb) TO anon, authenticated;
--> statement-breakpoint

-- "Started a form" can start automations (narrowed to one form).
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
        WHEN 'form_submitted' THEN coalesce(w.trigger ->> 'formId', '') IN ('', p_ref)
        WHEN 'form_started' THEN coalesce(w.trigger ->> 'formId', '') IN ('', p_ref)
        WHEN 'appointment_booked' THEN coalesce(w.trigger ->> 'calendarId', '') IN ('', p_ref)
        WHEN 'appointment_no_show' THEN coalesce(w.trigger ->> 'calendarId', '') IN ('', p_ref)
        WHEN 'appointment_completed' THEN coalesce(w.trigger ->> 'calendarId', '') IN ('', p_ref)
        -- p_ref is "<course id>:<module number>" (1 = the course's first module).
        WHEN 'module_completed' THEN coalesce(w.trigger ->> 'courseId', '') IN ('', split_part(p_ref, ':', 1))
          AND coalesce(nullif(w.trigger ->> 'moduleNumber', ''), '0') IN ('0', split_part(p_ref, ':', 2))
        WHEN 'order_paid' THEN coalesce(w.trigger ->> 'productId', '') IN ('', p_ref)
        WHEN 'tag_added' THEN lower(w.trigger ->> 'tag') = lower(p_tag)
        WHEN 'webinar_registered' THEN coalesce(w.trigger ->> 'webinarId', '') IN ('', p_ref)
        WHEN 'webinar_attended' THEN coalesce(w.trigger ->> 'webinarId', '') IN ('', p_ref)
        WHEN 'webinar_missed' THEN coalesce(w.trigger ->> 'webinarId', '') IN ('', p_ref)
        WHEN 'webinar_offer_clicked' THEN coalesce(w.trigger ->> 'webinarId', '') IN ('', p_ref)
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

-- Name the new goal in the run history.
CREATE OR REPLACE FUNCTION app.exit_workflows(p_sub_account_id uuid, p_contact_id uuid, p_type text, p_tag text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record;
BEGIN
  FOR e IN
    SELECT en.* FROM public.workflow_enrollments en
    JOIN public.workflows w ON w.id = en.workflow_id
    WHERE en.sub_account_id = p_sub_account_id AND en.contact_id = p_contact_id AND en.status = 'active'
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(w.exit_on) g
                  WHERE g ->> 'type' = p_type AND (p_type <> 'tag_added' OR lower(g ->> 'tag') = lower(p_tag)))
    FOR UPDATE OF en
  LOOP
    UPDATE public.workflow_enrollments SET status = 'completed' WHERE id = e.id;
    INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, step_index, kind, detail)
    VALUES (e.agency_id, e.sub_account_id, e.workflow_id, e.id, e.contact_id, e.current_step, 'goal',
      'Goal reached: ' || CASE p_type WHEN 'appointment_booked' THEN 'booked an appointment' WHEN 'order_paid' THEN 'paid'
        WHEN 'replied' THEN 'replied' WHEN 'tag_added' THEN 'tagged “' || p_tag || '”' WHEN 'form_submitted' THEN 'submitted a form' ELSE p_type END);
  END LOOP;
END; $$;
