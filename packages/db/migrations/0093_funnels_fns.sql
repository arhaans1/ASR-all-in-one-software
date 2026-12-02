-- Funnels: row-level security, triggers, and the functions automations and public pages use.

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.funnels FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.funnels FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.funnels ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Everyone with the Pages module sees funnels; only admins create, change or delete them (they
-- create automations and custom values, which are admin-only too).
CREATE POLICY funnels_select ON public.funnels FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'funnels'));
--> statement-breakpoint
CREATE POLICY funnels_write ON public.funnels FOR ALL TO authenticated USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.funnel_steps FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.funnel_steps FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.funnel_steps ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY funnel_steps_select ON public.funnel_steps FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'funnels'));
--> statement-breakpoint
CREATE POLICY funnel_steps_write ON public.funnel_steps FOR ALL TO authenticated USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint

-- The funnel an enrollment's workflow belongs to (if any): its name, type and settings, its
-- webinar, and the contact's latest registration for that webinar (for their room link).
CREATE FUNCTION app.workflow_funnel(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('name', f.name, 'type', f.type, 'settings', f.settings,
    'webinar_id', f.assets ->> 'webinarId',
    'registration_id', (SELECT r.id FROM public.webinar_registrations r
                        WHERE r.contact_id = e.contact_id AND r.sub_account_id = e.sub_account_id AND r.webinar_id::text = f.assets ->> 'webinarId'
                        ORDER BY r.registered_at DESC LIMIT 1))
  FROM public.workflow_enrollments e
  JOIN public.funnels f ON f.sub_account_id = e.sub_account_id AND (f.assets -> 'workflowIds') ? e.workflow_id::text
  WHERE e.id = p_id
  LIMIT 1;
$$;
--> statement-breakpoint

-- Adds 'funnel': the event start in the settings of the funnel the workflow belongs to.
CREATE OR REPLACE FUNCTION app.workflow_event_time(p_id uuid, p_source text, p_ref text) RETURNS timestamptz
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
  ELSIF p_source = 'funnel' THEN
    SELECT f.settings ->> 'eventStart' INTO v FROM public.funnels f
    WHERE f.sub_account_id = e.sub_account_id AND (f.assets -> 'workflowIds') ? e.workflow_id::text LIMIT 1;
  ELSE
    RETURN NULL;
  END IF;
  IF v IS NULL OR v !~ '^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}' THEN RETURN NULL; END IF;
  BEGIN
    RETURN v::timestamptz;
  EXCEPTION WHEN others THEN
    RETURN NULL;
  END;
END; $$;
--> statement-breakpoint

-- A webinar's timing, for "Register for webinar" to pick the next session (same client account only).
CREATE FUNCTION app.workflow_webinar(p_id uuid, p_webinar_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', w.id, 'title', w.title, 'kind', w.kind, 'status', w.status, 'starts_at', w.starts_at,
    'daily_times', to_jsonb(w.daily_times), 'timezone', w.timezone, 'duration_minutes', w.duration_minutes, 'schedule', w.schedule)
  FROM public.workflow_enrollments e
  JOIN public.webinars w ON w.id = p_webinar_id AND w.sub_account_id = e.sub_account_id
  WHERE e.id = p_id;
$$;
--> statement-breakpoint

-- Registers the enrollment's contact for a webinar session (the app picked a session the webinar
-- offers). Fires "Registered for a webinar" like a registration from the webinar's own page.
CREATE FUNCTION app.workflow_register_webinar(p_id uuid, p_webinar_id uuid, p_session_at timestamptz) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; w record; v_id uuid; v_new boolean;
BEGIN
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO w FROM public.webinars WHERE id = p_webinar_id AND sub_account_id = e.sub_account_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF p_session_at < now() - make_interval(mins => w.duration_minutes) OR p_session_at > now() + interval '400 days' THEN RETURN NULL; END IF;
  SELECT r.id INTO v_id FROM public.webinar_registrations r WHERE r.webinar_id = w.id AND r.contact_id = e.contact_id AND r.session_at = p_session_at;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  INSERT INTO public.webinar_registrations (agency_id, sub_account_id, webinar_id, contact_id, session_at, origin)
  VALUES (w.agency_id, w.sub_account_id, w.id, e.contact_id, p_session_at, 'funnel')
  RETURNING id INTO v_id;
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
  VALUES (w.agency_id, w.sub_account_id, e.contact_id, 'Registered for the webinar "' || w.title || '" (' || to_char(p_session_at AT TIME ZONE w.timezone, 'Dy DD Mon, HH12:MI AM') || ')');
  PERFORM app.enroll_contact(w.sub_account_id, e.contact_id, 'webinar_registered', w.id::text, NULL);
  RETURN v_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_funnel(uuid), app.workflow_webinar(uuid, uuid), app.workflow_register_webinar(uuid, uuid, timestamptz) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_funnel(uuid), app.workflow_webinar(uuid, uuid), app.workflow_register_webinar(uuid, uuid, timestamptz) TO app_service;
--> statement-breakpoint

-- Merge values a published page needs: the custom values its content mentions
-- ({{custom_values.<key>}}) and the settings of the funnel it's a step of. Only for published pages.
CREATE FUNCTION app.published_page_values(p_page_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'custom_values', coalesce((SELECT jsonb_object_agg(cv.key, cv.value) FROM public.custom_values cv
                               WHERE cv.sub_account_id = p.sub_account_id
                                 AND p.published_content::text ~ ('custom_values\.' || cv.key || '([^a-z0-9_]|$)')), '{}'::jsonb),
    'funnel', (SELECT jsonb_build_object('name', f.name, 'type', f.type, 'settings', f.settings)
               FROM public.funnel_steps fs JOIN public.funnels f ON f.id = fs.funnel_id
               WHERE fs.page_id = p.id LIMIT 1))
  FROM public.pages p
  WHERE p.id = p_page_id AND p.published_content IS NOT NULL;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.published_page_values(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.published_page_values(uuid) TO anon, authenticated;
