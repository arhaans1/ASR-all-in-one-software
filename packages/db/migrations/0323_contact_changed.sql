-- Automation trigger "Contact changed" (GHL's): a chosen contact field (name, email, phone, company, source, owner or a
-- custom field) got a new value, optionally only a given value. Fires on updates only, not when the contact is created,
-- and only for fields an active automation of the account watches. A run already going isn't started again, so an
-- automation that changes the field it watches doesn't loop.
-- enroll_contact is 0315's (as in prod) plus the email_event branch (0322's trigger) and the contact_changed branch.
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
        WHEN 'appointment_cancelled' THEN app.trigger_ref_ok(w.trigger, 'calendarId', p_ref)
        WHEN 'appointment_rescheduled' THEN app.trigger_ref_ok(w.trigger, 'calendarId', p_ref)
        -- p_ref is the course id.
        WHEN 'course_completed' THEN coalesce(w.trigger ->> 'courseId', '') IN ('', p_ref)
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
        -- p_ref is "<webinar id>:<whole minutes watched>" (fired once per minute crossed).
        WHEN 'webinar_watch_minutes' THEN app.trigger_ref_ok(w.trigger, 'webinarId', split_part(p_ref, ':', 1))
          AND coalesce(nullif(w.trigger ->> 'minutes', ''), '0') = split_part(p_ref, ':', 2)
        WHEN 'webinar_reached_pitch' THEN app.trigger_ref_ok(w.trigger, 'webinarId', p_ref)
        WHEN 'webinar_left_before_pitch' THEN app.trigger_ref_ok(w.trigger, 'webinarId', p_ref)
        WHEN 'trigger_link_clicked' THEN coalesce(w.trigger ->> 'linkId', '') IN ('', p_ref)
        -- p_ref is "<pipeline id>:<stage id>" / "<pipeline id>:<status>" (empty in the trigger = any).
        WHEN 'opportunity_stage_changed' THEN coalesce(w.trigger ->> 'pipelineId', '') IN ('', split_part(p_ref, ':', 1))
          AND coalesce(w.trigger ->> 'stageId', '') IN ('', split_part(p_ref, ':', 2))
        WHEN 'opportunity_status_changed' THEN coalesce(w.trigger ->> 'pipelineId', '') IN ('', split_part(p_ref, ':', 1))
          AND coalesce(w.trigger ->> 'status', '') IN ('', split_part(p_ref, ':', 2))
        WHEN 'tag_removed' THEN lower(w.trigger ->> 'tag') = lower(p_tag)
        -- p_ref is the channel: 'email' or 'whatsapp' (Cloud API or QR).
        WHEN 'customer_replied' THEN coalesce(w.trigger ->> 'channel', '') IN ('', p_ref)
        -- p_ref is "<kind>:<event>" (proposal / estimate / contract / invoice : sent / viewed / accepted / declined / signed / paid).
        WHEN 'document_status_changed' THEN coalesce(w.trigger ->> 'kind', '') IN ('', split_part(p_ref, ':', 1))
          AND coalesce(w.trigger ->> 'status', '') IN ('', split_part(p_ref, ':', 2))
        -- p_ref is the person the task was assigned to ('' when nobody).
        WHEN 'task_completed' THEN coalesce(w.trigger ->> 'assignedUserId', '') IN ('', p_ref)
        -- p_ref is the note's text; an optional keyword must appear in it (any case).
        WHEN 'note_added' THEN coalesce(w.trigger ->> 'keyword', '') = ''
          OR strpos(lower(p_ref), lower(w.trigger ->> 'keyword')) > 0
        -- p_ref is "<old score>:<new score>": the score crossed the trigger's number on the way up. From the lead score
        -- work (0351, applied to prod ahead of its merge); kept here so this copy doesn't drop it.
        WHEN 'lead_score_reached' THEN coalesce(nullif(w.trigger ->> 'score', ''), '0')::numeric > split_part(p_ref, ':', 1)::numeric
          AND coalesce(nullif(w.trigger ->> 'score', ''), '0')::numeric <= split_part(p_ref, ':', 2)::numeric
        -- p_ref is "<opened|clicked>:<broadcast id or ''>" (the first open / click of a built-in email).
        WHEN 'email_event' THEN coalesce(w.trigger ->> 'event', '') IN ('', split_part(p_ref, ':', 1))
          AND coalesce(w.trigger ->> 'broadcastId', '') IN ('', split_part(p_ref, ':', 2))
        -- p_ref is "<field>:<new value>" (field keys have no colon). An optional value must equal the new one (any case),
        -- or one of a multi-choice field's choices (joined with ", ").
        WHEN 'contact_changed' THEN coalesce(w.trigger ->> 'field', '') = split_part(p_ref, ':', 1)
          AND (coalesce(w.trigger ->> 'value', '') = ''
            OR lower(trim(w.trigger ->> 'value')) = lower(substr(p_ref, strpos(p_ref, ':') + 1))
            OR lower(trim(w.trigger ->> 'value')) = ANY (string_to_array(lower(substr(p_ref, strpos(p_ref, ':') + 1)), ', ')))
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
-- A field's value as text for matching: '' when empty, yes / no for a checkbox, a multi-choice field's choices joined
-- with ", ".
CREATE FUNCTION app.contact_field_text(p_value jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE jsonb_typeof(p_value)
    WHEN 'boolean' THEN CASE WHEN p_value::text = 'true' THEN 'yes' ELSE 'no' END
    WHEN 'array' THEN (SELECT coalesce(string_agg(e, ', '), '') FROM jsonb_array_elements_text(p_value) e)
    WHEN 'null' THEN ''
    ELSE coalesce(p_value #>> '{}', '') END
$$;
--> statement-breakpoint
CREATE FUNCTION app.on_contact_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_field text;
  v_old jsonb;
  v_new jsonb;
BEGIN
  FOR v_field IN
    SELECT DISTINCT w.trigger ->> 'field' FROM public.workflows w
    WHERE w.sub_account_id = NEW.sub_account_id AND w.status = 'active' AND w.trigger ->> 'type' = 'contact_changed'
      AND coalesce(w.trigger ->> 'field', '') <> ''
  LOOP
    CASE v_field
      WHEN 'first_name' THEN v_old := to_jsonb(OLD.first_name); v_new := to_jsonb(NEW.first_name);
      WHEN 'last_name' THEN v_old := to_jsonb(OLD.last_name); v_new := to_jsonb(NEW.last_name);
      WHEN 'email' THEN v_old := to_jsonb(OLD.email); v_new := to_jsonb(NEW.email);
      WHEN 'phone' THEN v_old := to_jsonb(OLD.phone); v_new := to_jsonb(NEW.phone);
      WHEN 'company_name' THEN v_old := to_jsonb(OLD.company_name); v_new := to_jsonb(NEW.company_name);
      WHEN 'source' THEN v_old := to_jsonb(OLD.source); v_new := to_jsonb(NEW.source);
      WHEN 'owner_user_id' THEN v_old := to_jsonb(OLD.owner_user_id); v_new := to_jsonb(NEW.owner_user_id);
      ELSE v_old := OLD.custom_fields -> v_field; v_new := NEW.custom_fields -> v_field;
    END CASE;
    -- Blank and missing are the same; so are "Asha" and "Asha " typed again.
    IF trim(coalesce(app.contact_field_text(v_old), '')) IS DISTINCT FROM trim(coalesce(app.contact_field_text(v_new), '')) THEN
      PERFORM app.enroll_contact(NEW.sub_account_id, NEW.id, 'contact_changed',
        v_field || ':' || trim(coalesce(app.contact_field_text(v_new), '')), NULL);
    END IF;
  END LOOP;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_contact_changed(), app.contact_field_text(jsonb) FROM public;
--> statement-breakpoint
CREATE TRIGGER enroll_on_contact_changed
  AFTER UPDATE OF first_name, last_name, email, phone, company_name, source, owner_user_id, custom_fields ON public.contacts
  FOR EACH ROW EXECUTE FUNCTION app.on_contact_changed();
