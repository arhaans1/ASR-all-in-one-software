-- Automation steps for funnels: wait until an event time, move a deal to a stage, notify the team.

-- The contact's event time for an enrollment: their (latest) webinar session, their next booked
-- appointment, a date-time saved in a custom value (e.g. a funnel's event start), or a fixed date.
-- Null when there is none (the runner then treats the wait as passed).
CREATE FUNCTION app.workflow_event_time(p_id uuid, p_source text, p_ref text) RETURNS timestamptz
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; v text;
BEGIN
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF p_source = 'webinar' THEN
    RETURN (SELECT r.session_at FROM public.webinar_registrations r
            WHERE r.contact_id = e.contact_id AND r.sub_account_id = e.sub_account_id
              AND (coalesce(p_ref, '') = '' OR r.webinar_id::text = p_ref)
            ORDER BY r.registered_at DESC LIMIT 1);
  ELSIF p_source = 'appointment' THEN
    RETURN (SELECT a.starts_at FROM public.appointments a
            WHERE a.contact_id = e.contact_id AND a.sub_account_id = e.sub_account_id AND a.status = 'booked'
              AND (coalesce(p_ref, '') = '' OR a.calendar_id::text = p_ref)
              AND a.starts_at > now() - interval '1 day'
            ORDER BY a.starts_at ASC LIMIT 1);
  ELSIF p_source = 'custom_value' THEN
    SELECT cv.value INTO v FROM public.custom_values cv WHERE cv.sub_account_id = e.sub_account_id AND cv.key = p_ref;
  ELSIF p_source = 'date' THEN
    v := p_ref;
  ELSE
    RETURN NULL;
  END IF;
  -- ISO date-times only (with a time zone offset, or read as UTC).
  IF v IS NULL OR v !~ '^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}' THEN RETURN NULL; END IF;
  BEGIN
    RETURN v::timestamptz;
  EXCEPTION WHEN others THEN
    RETURN NULL;
  END;
END; $$;
--> statement-breakpoint

-- Moves the contact's most recent deal in the pipeline to the stage, or creates one (if allowed).
-- Returns 'moved', 'created' or 'none'.
CREATE FUNCTION app.workflow_move_opportunity(p_id uuid, p_pipeline_id uuid, p_stage_id uuid, p_create boolean, p_title text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; v_opp uuid;
BEGIN
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id;
  IF NOT FOUND THEN RETURN 'none'; END IF;
  -- The stage must belong to the pipeline, and the pipeline to this client account.
  IF NOT EXISTS (SELECT 1 FROM public.pipeline_stages s JOIN public.pipelines p ON p.id = s.pipeline_id
                 WHERE s.id = p_stage_id AND p.id = p_pipeline_id AND p.sub_account_id = e.sub_account_id) THEN
    RETURN 'none';
  END IF;
  SELECT o.id INTO v_opp FROM public.opportunities o
  WHERE o.contact_id = e.contact_id AND o.pipeline_id = p_pipeline_id AND o.sub_account_id = e.sub_account_id
  ORDER BY o.created_at DESC LIMIT 1;
  IF v_opp IS NOT NULL THEN
    UPDATE public.opportunities SET stage_id = p_stage_id WHERE id = v_opp AND stage_id IS DISTINCT FROM p_stage_id;
    RETURN 'moved';
  END IF;
  IF NOT p_create THEN RETURN 'none'; END IF;
  PERFORM app.workflow_create_opportunity(p_id, p_pipeline_id, p_stage_id, coalesce(nullif(p_title, ''), 'New deal'), 0);
  RETURN 'created';
END; $$;
--> statement-breakpoint

-- Who "Notify team" emails: the client account's admins plus the agency's owners.
CREATE FUNCTION app.workflow_team_emails(p_id uuid) RETURNS TABLE (email text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT DISTINCT p.email FROM public.workflow_enrollments e
  JOIN public.profiles p ON p.id IN (
    SELECT m.user_id FROM public.sub_account_members m WHERE m.sub_account_id = e.sub_account_id AND m.role = 'admin'
    UNION SELECT am.user_id FROM public.agency_members am WHERE am.agency_id = e.agency_id AND am.role = 'owner')
  WHERE e.id = p_id AND p.email IS NOT NULL
  LIMIT 20;
$$;
--> statement-breakpoint

-- Whether a client account has this sending channel connected (automations skip, not fail, without it).
CREATE FUNCTION app.messaging_channel_ready(p_sub_account_id uuid, p_kind text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.messaging_channels m WHERE m.sub_account_id = p_sub_account_id AND m.kind = p_kind
      AND (m.kind <> 'whatsapp_qr' OR coalesce(m.settings ->> 'status', '') IN ('connected', 'connecting')));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_event_time(uuid, text, text), app.workflow_move_opportunity(uuid, uuid, uuid, boolean, text),
  app.workflow_team_emails(uuid), app.messaging_channel_ready(uuid, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_event_time(uuid, text, text), app.workflow_move_opportunity(uuid, uuid, uuid, boolean, text),
  app.workflow_team_emails(uuid), app.messaging_channel_ready(uuid, text) TO app_service;
