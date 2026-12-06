-- Lead score (docs/CONTACTS.md "Lead score"): the "Lead score reached" trigger (enroll_contact as of 0314, plus one
-- case), the lead score in If / else, and the "Change lead score" step.
CREATE INDEX contacts_lead_score_idx ON public.contacts (sub_account_id, lead_score);
--> statement-breakpoint

-- A score that rises past a "Lead score reached" number starts those automations (not while a duplicate merge runs).
CREATE FUNCTION app.on_contact_score() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF coalesce(current_setting('app.merging', true), '') = 'on' OR NEW.lead_score <= OLD.lead_score THEN
    RETURN NULL;
  END IF;
  PERFORM app.enroll_contact(NEW.sub_account_id, NEW.id, 'lead_score_reached', OLD.lead_score::text || ':' || NEW.lead_score::text, NULL);
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_contact_score() FROM public, authenticated, anon;
--> statement-breakpoint
CREATE TRIGGER enroll_on_contact_score AFTER UPDATE OF lead_score ON public.contacts
  FOR EACH ROW WHEN (NEW.lead_score IS DISTINCT FROM OLD.lead_score) EXECUTE FUNCTION app.on_contact_score();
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
        -- p_ref is "<old score>:<new score>": the score crossed the trigger's number on the way up.
        WHEN 'lead_score_reached' THEN coalesce(nullif(w.trigger ->> 'score', ''), '0')::numeric > split_part(p_ref, ':', 1)::numeric
          AND coalesce(nullif(w.trigger ->> 'score', ''), '0')::numeric <= split_part(p_ref, ':', 2)::numeric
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

CREATE OR REPLACE FUNCTION app.workflow_check(p_id uuid, p_kind text, p_tag text, p_field text, p_value text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN p_kind IN ('has_tag', 'missing_tag', 'booked', 'paid', 'replied') THEN app.workflow_condition(p_id, p_kind, p_tag)
    WHEN p_kind = 'has_email' THEN coalesce(trim(c.email), '') <> ''
    WHEN p_kind = 'has_phone' THEN coalesce(trim(c.phone), '') <> ''
    WHEN p_kind IN ('field_equals', 'field_not_empty', 'field_at_least') THEN (
      WITH v AS (
        SELECT CASE p_field
          WHEN 'first_name' THEN to_jsonb(c.first_name) WHEN 'last_name' THEN to_jsonb(c.last_name)
          WHEN 'email' THEN to_jsonb(c.email) WHEN 'phone' THEN to_jsonb(c.phone)
          WHEN 'company_name' THEN to_jsonb(c.company_name) WHEN 'source' THEN to_jsonb(c.source)
          WHEN 'lead_score' THEN to_jsonb(c.lead_score)
          ELSE c.custom_fields -> p_field END AS j
      )
      SELECT CASE
        WHEN p_kind = 'field_not_empty' THEN coalesce(
          CASE jsonb_typeof(v.j) WHEN 'array' THEN jsonb_array_length(v.j) > 0 WHEN 'null' THEN false ELSE trim(v.j #>> '{}') <> '' END, false)
        -- Numbers: the field's value is at least the given number (e.g. webinar_watch_minutes >= 30).
        WHEN p_kind = 'field_at_least' THEN CASE WHEN trim(coalesce(v.j #>> '{}', '')) ~ '^-?[0-9]+(\.[0-9]+)?$' AND trim(coalesce(p_value, '')) ~ '^-?[0-9]+(\.[0-9]+)?$'
          THEN trim(v.j #>> '{}')::numeric >= trim(p_value)::numeric ELSE false END
        -- Yes / no fields: "yes", "true" or "1" match a ticked box; "no", "false" or "0" an unticked one.
        WHEN jsonb_typeof(v.j) = 'boolean' THEN (v.j #>> '{}')::boolean = (lower(trim(coalesce(p_value, ''))) IN ('yes', 'true', '1', 'y'))
        WHEN jsonb_typeof(v.j) = 'array' THEN EXISTS (SELECT 1 FROM jsonb_array_elements_text(v.j) x WHERE lower(trim(x)) = lower(trim(coalesce(p_value, ''))))
        ELSE lower(trim(coalesce(v.j #>> '{}', ''))) = lower(trim(coalesce(p_value, '')))
      END FROM v)
    ELSE false END
  FROM public.workflow_enrollments e
  JOIN public.contacts c ON c.id = e.contact_id
  WHERE e.id = p_id;
$$;
--> statement-breakpoint

-- "Change lead score": add, take away or set (kept within ±1,000,000,000). Returns the new score.
CREATE FUNCTION app.workflow_adjust_score(p_id uuid, p_mode text, p_amount int) RETURNS int
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.contacts c SET lead_score = greatest(-1000000000, least(1000000000, CASE p_mode
      WHEN 'set' THEN p_amount::bigint
      WHEN 'subtract' THEN c.lead_score::bigint - abs(p_amount)
      ELSE c.lead_score::bigint + abs(p_amount) END))::int
  FROM public.workflow_enrollments e
  WHERE e.id = p_id AND c.id = e.contact_id
  RETURNING c.lead_score;
$$;
--> statement-breakpoint

-- {{contact.lead_score}} in a run's steps.
CREATE FUNCTION app.workflow_lead_score(p_id uuid) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.lead_score FROM public.workflow_enrollments e JOIN public.contacts c ON c.id = e.contact_id WHERE e.id = p_id;
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.workflow_adjust_score(uuid, text, int), app.workflow_lead_score(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_adjust_score(uuid, text, int), app.workflow_lead_score(uuid) TO app_service;
