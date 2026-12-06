-- If / else and "Wait until" on email engagement (GHL's "Email opened / clicked" conditions): the contact opened, or
-- clicked a link in, an email this run of the automation sent (any, or one "Send email" step's). Automation emails
-- carry their automation and step (0326); opens and clicks come from Amazon SES (0322: a click also counts as an open).
-- workflow_check is 0317's and workflow_wait_state 0318's, each with the new kinds added.
CREATE FUNCTION app.workflow_email_engaged(p_id uuid, p_kind text, p_step text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.workflow_enrollments e
    JOIN public.conversations cv ON cv.contact_id = e.contact_id AND cv.sub_account_id = e.sub_account_id
    JOIN public.messages m ON m.conversation_id = cv.id
    WHERE e.id = p_id AND m.workflow_id = e.workflow_id AND m.channel = 'email' AND m.direction = 'outbound'
      AND m.created_at >= e.enrolled_at
      AND (coalesce(p_step, '') = '' OR m.workflow_step_id = p_step)
      AND CASE p_kind WHEN 'opened_email' THEN m.opened_at IS NOT NULL OR m.clicked_at IS NOT NULL
                      WHEN 'clicked_email' THEN m.clicked_at IS NOT NULL ELSE false END);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_email_engaged(uuid, text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_email_engaged(uuid, text, text) TO app_service;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.workflow_check(p_id uuid, p_kind text, p_tag text, p_field text, p_value text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN p_kind IN ('has_tag', 'missing_tag', 'booked', 'paid', 'replied') THEN app.workflow_condition(p_id, p_kind, p_tag)
    -- They opened / clicked an email this run of the automation sent (p_field = its "Send email" step id; '' = any).
    WHEN p_kind IN ('opened_email', 'clicked_email') THEN app.workflow_email_engaged(p_id, p_kind, p_field)
    WHEN p_kind = 'has_email' THEN coalesce(trim(c.email), '') <> ''
    WHEN p_kind = 'has_phone' THEN coalesce(trim(c.phone), '') <> ''
    -- Do not disturb on for a channel (p_field 'email' / 'whatsapp'; 'any' = either).
    WHEN p_kind = 'dnd_on' THEN CASE WHEN p_field = 'any' THEN cardinality(c.dnd_channels) > 0 ELSE p_field = ANY (c.dnd_channels) END
    -- An open deal in the stage (p_field = the stage id).
    WHEN p_kind = 'in_stage' THEN EXISTS (SELECT 1 FROM public.opportunities o
      WHERE o.contact_id = c.id AND o.sub_account_id = e.sub_account_id AND o.stage_id::text = p_field AND o.status = 'open')
    -- Access to the course right now (p_field = the course id; bought, given by the team, a bundle or an automation).
    WHEN p_kind = 'has_course' THEN EXISTS (SELECT 1 FROM public.course_enrollments ce
      WHERE ce.contact_id = c.id AND ce.sub_account_id = e.sub_account_id AND ce.course_id::text = p_field AND ce.status = 'active')
    WHEN p_kind IN ('field_equals', 'field_not_empty', 'field_at_least', 'field_contains') THEN (
      WITH v AS (
        SELECT CASE p_field
          WHEN 'first_name' THEN to_jsonb(c.first_name) WHEN 'last_name' THEN to_jsonb(c.last_name)
          WHEN 'email' THEN to_jsonb(c.email) WHEN 'phone' THEN to_jsonb(c.phone)
          WHEN 'company_name' THEN to_jsonb(c.company_name) WHEN 'source' THEN to_jsonb(c.source)
          -- The lead score (0351, applied to prod ahead of its merge), read by name so this works with or without the
          -- column; kept here so this copy doesn't drop it.
          WHEN 'lead_score' THEN to_jsonb(c) -> 'lead_score'
          ELSE c.custom_fields -> p_field END AS j
      )
      SELECT CASE
        WHEN p_kind = 'field_not_empty' THEN coalesce(
          CASE jsonb_typeof(v.j) WHEN 'array' THEN jsonb_array_length(v.j) > 0 WHEN 'null' THEN false ELSE trim(v.j #>> '{}') <> '' END, false)
        -- Numbers: the field's value is at least the given number (e.g. webinar_watch_minutes >= 30).
        WHEN p_kind = 'field_at_least' THEN CASE WHEN trim(coalesce(v.j #>> '{}', '')) ~ '^-?[0-9]+(\.[0-9]+)?$' AND trim(coalesce(p_value, '')) ~ '^-?[0-9]+(\.[0-9]+)?$'
          THEN trim(v.j #>> '{}')::numeric >= trim(p_value)::numeric ELSE false END
        -- Text contains (any case); for a multi-choice field, one of its choices does.
        WHEN p_kind = 'field_contains' THEN trim(coalesce(p_value, '')) <> '' AND CASE WHEN jsonb_typeof(v.j) = 'array'
          THEN EXISTS (SELECT 1 FROM jsonb_array_elements_text(v.j) x WHERE strpos(lower(x), lower(trim(p_value))) > 0)
          ELSE strpos(lower(coalesce(v.j #>> '{}', '')), lower(trim(p_value))) > 0 END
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
CREATE OR REPLACE FUNCTION app.workflow_wait_state(p_id uuid, p_step int, p_kind text, p_tag text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e record;
  v_since timestamptz;
  v_done boolean;
  v_first boolean := false;
BEGIN
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF e.context ->> 'waitStep' = p_step::text AND coalesce(e.context ->> 'waitSince', '') <> '' THEN
    v_since := (e.context ->> 'waitSince')::timestamptz;
  ELSE
    v_since := now();
    v_first := true;
    UPDATE public.workflow_enrollments SET context = coalesce(context, '{}'::jsonb) || jsonb_build_object('waitStep', p_step, 'waitSince', v_since)
    WHERE id = p_id;
  END IF;
  v_done := CASE p_kind
    WHEN 'has_tag' THEN EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = e.contact_id AND EXISTS (SELECT 1 FROM unnest(c.tags) t WHERE lower(t) = lower(p_tag)))
    WHEN 'booked' THEN EXISTS (SELECT 1 FROM public.appointments a WHERE a.contact_id = e.contact_id AND a.status IN ('booked', 'completed') AND a.created_at >= v_since)
    WHEN 'paid' THEN EXISTS (SELECT 1 FROM public.orders o WHERE o.contact_id = e.contact_id AND o.status = 'paid' AND o.paid_at >= v_since)
    WHEN 'replied' THEN EXISTS (SELECT 1 FROM public.messages m JOIN public.conversations cv ON cv.id = m.conversation_id
                                WHERE cv.contact_id = e.contact_id AND m.direction = 'inbound' AND m.created_at >= v_since)
    -- p_tag is the "Send email" step id here ('' = any email of this run).
    WHEN 'opened' THEN app.workflow_email_engaged(p_id, 'opened_email', p_tag)
    WHEN 'clicked' THEN app.workflow_email_engaged(p_id, 'clicked_email', p_tag)
    ELSE false END;
  RETURN jsonb_build_object('since', v_since, 'done', v_done, 'first', v_first);
END; $$;
