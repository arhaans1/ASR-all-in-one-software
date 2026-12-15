ALTER TABLE "meta_event_log" ADD COLUMN "error_code" integer;--> statement-breakpoint
ALTER TABLE "meta_event_log" ADD COLUMN "messages" text[] DEFAULT '{}'::text[] NOT NULL;
--> statement-breakpoint

-- Meta events audit: every send keeps Meta's warnings / messages and its error code (190 = token rejected) for
-- Tracking health; the rest as before (0169).
CREATE OR REPLACE FUNCTION app.record_meta_event(p jsonb) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_sub uuid := (p ->> 'sub_account_id')::uuid;
  v_agency uuid;
  v_id uuid;
  v_keys text[];
BEGIN
  SELECT s.agency_id INTO v_agency FROM public.sub_accounts s WHERE s.id = v_sub;
  IF v_agency IS NULL THEN RAISE EXCEPTION 'unknown client account' USING ERRCODE = '22023'; END IF;
  SELECT coalesce(array_agg(DISTINCT k ORDER BY k), '{}') INTO v_keys
  FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(p -> 'match_keys') = 'array' THEN p -> 'match_keys' ELSE '[]'::jsonb END) k
  WHERE k IN ('em', 'ph', 'fn', 'ln', 'ct', 'st', 'zp', 'country', 'external_id', 'fbc', 'fbp', 'client_ip_address', 'client_user_agent');
  INSERT INTO public.meta_event_log (agency_id, sub_account_id, dataset_id, workflow_id, step_id, contact_id, enrollment_id, source,
    event_name, event_id, action_source, status, test, http_status, events_received, fbtrace_id, error, match_keys, error_code, messages)
  VALUES (
    v_agency, v_sub,
    (SELECT d.id FROM public.meta_datasets d WHERE d.id = (p ->> 'dataset_id')::uuid AND d.sub_account_id = v_sub),
    (SELECT w.id FROM public.workflows w WHERE w.id = (p ->> 'workflow_id')::uuid AND w.sub_account_id = v_sub),
    left(p ->> 'step_id', 40),
    (SELECT c.id FROM public.contacts c WHERE c.id = (p ->> 'contact_id')::uuid AND c.sub_account_id = v_sub),
    (SELECT e.id FROM public.workflow_enrollments e WHERE e.id = (p ->> 'enrollment_id')::uuid AND e.sub_account_id = v_sub),
    p ->> 'source',
    left(coalesce(p ->> 'event_name', ''), 40),
    left(p ->> 'event_id', 200),
    left(p ->> 'action_source', 40),
    p ->> 'status',
    coalesce((p ->> 'test')::boolean, false),
    (p ->> 'http_status')::int,
    (p ->> 'events_received')::int,
    left(p ->> 'fbtrace_id', 100),
    left(p ->> 'error', 500),
    v_keys,
    CASE WHEN p ->> 'error_code' ~ '^-?[0-9]{1,9}$' THEN (p ->> 'error_code')::int END,
    coalesce((SELECT array_agg(left(m, 300)) FROM (
      SELECT m FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(p -> 'messages') = 'array' THEN p -> 'messages' ELSE '[]'::jsonb END) m
      WHERE m <> '' LIMIT 10) x), '{}'))
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint

-- Automatic events carry content_name: the funnel's name when the form, calendar or webinar is in one, else the
-- form's, calendar's or webinar's own name. The rest as before (0171).
CREATE OR REPLACE FUNCTION app.meta_auto_context(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE q record; c record; v_record jsonb; v_name text;
BEGIN
  SELECT * INTO q FROM public.meta_event_queue WHERE id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO c FROM public.contacts WHERE id = q.contact_id AND sub_account_id = q.sub_account_id;
  IF q.record_type = 'form' THEN
    SELECT jsonb_build_object('kind', 'submission', 'id', s.id, 'at', s.created_at, 'event_id', s.tracking ->> 'event_id', 'tracking', s.tracking),
      coalesce((SELECT f.name FROM public.funnels f WHERE f.id = app.meta_record_funnel(q.sub_account_id, 'form', s.form_id)), fm.name)
    INTO v_record, v_name
    FROM public.form_submissions s LEFT JOIN public.forms fm ON fm.id = s.form_id
    WHERE s.id = q.record_id AND s.sub_account_id = q.sub_account_id;
  ELSIF q.record_type = 'site_form' THEN
    v_record := jsonb_build_object('kind', 'site_form', 'id', q.record_id, 'at', q.event_time);
  ELSIF q.record_type = 'appointment' THEN
    SELECT jsonb_build_object('kind', 'appointment', 'id', a.id, 'at', a.created_at, 'tracking', a.tracking),
      coalesce((SELECT f.name FROM public.funnels f WHERE f.id = app.meta_record_funnel(q.sub_account_id, 'calendar', a.calendar_id)), cal.name)
    INTO v_record, v_name
    FROM public.appointments a LEFT JOIN public.calendars cal ON cal.id = a.calendar_id
    WHERE a.id = q.record_id AND a.sub_account_id = q.sub_account_id;
  ELSIF q.record_type = 'order' THEN
    SELECT jsonb_build_object('kind', 'order', 'id', o.id, 'at', o.paid_at, 'amount', o.amount, 'currency', o.currency, 'status', o.status, 'tracking', o.tracking) INTO v_record
    FROM public.orders o WHERE o.id = q.record_id AND o.sub_account_id = q.sub_account_id;
  ELSIF q.record_type = 'subscription' THEN
    SELECT jsonb_build_object('kind', 'subscription', 'id', s.id, 'at', coalesce(s.started_at, s.created_at), 'amount', s.amount, 'currency', s.currency, 'tracking', s.tracking) INTO v_record
    FROM public.subscriptions s WHERE s.id = q.record_id AND s.sub_account_id = q.sub_account_id;
  ELSIF q.record_type = 'webinar_registration' THEN
    SELECT jsonb_build_object('kind', 'webinar_registration', 'id', r.id, 'at', r.registered_at, 'tracking', r.tracking),
      coalesce((SELECT f.name FROM public.funnels f WHERE f.id = app.meta_record_funnel(q.sub_account_id, 'webinar', r.webinar_id)), w.title)
    INTO v_record, v_name
    FROM public.webinar_registrations r LEFT JOIN public.webinars w ON w.id = r.webinar_id
    WHERE r.id = q.record_id AND r.sub_account_id = q.sub_account_id;
  END IF;
  RETURN jsonb_build_object(
    'id', q.id, 'sub_account_id', q.sub_account_id, 'dataset_id', q.dataset_id, 'kind', q.kind, 'event_name', q.event_name,
    'record_type', q.record_type, 'record_id', q.record_id, 'contact_id', c.id, 'event_id', q.event_id, 'event_time', q.event_time,
    'attempts', q.attempts,
    'content_name', left(nullif(trim(v_name), ''), 200),
    'contact', CASE WHEN c.id IS NULL THEN NULL ELSE jsonb_build_object('email', c.email, 'phone', c.phone, 'first_name', c.first_name, 'last_name', c.last_name, 'custom_fields', c.custom_fields) END,
    'record', v_record);
END; $$;
--> statement-breakpoint

-- The thank-you page's Purchase / Subscribe also gets the buyer (Pixel advanced matching with the same person as the
-- server's event). The rest as before (0172).
CREATE OR REPLACE FUNCTION app.meta_thankyou_event(p_kind text, p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE o record; s record; v_first uuid; v_sub uuid; v_contact uuid; v_product uuid; v_name text; v_event_id text; v_amount numeric; v_currency text;
BEGIN
  IF p_kind = 'o' THEN
    SELECT * INTO o FROM public.orders WHERE id = p_id AND status = 'paid' AND paid_at > now() - interval '2 days';
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF o.subscription_id IS NOT NULL THEN RETURN app.meta_thankyou_event('s', o.subscription_id); END IF;
    v_sub := o.sub_account_id; v_contact := o.contact_id; v_product := o.product_id; v_name := 'Purchase'; v_event_id := o.id::text; v_amount := o.amount; v_currency := o.currency;
  ELSIF p_kind = 's' THEN
    SELECT * INTO s FROM public.subscriptions WHERE id = p_id AND status IN ('active', 'completed')
      AND coalesce(s.started_at, s.created_at) > now() - interval '2 days';
    IF NOT FOUND THEN RETURN NULL; END IF;
    v_sub := s.sub_account_id; v_contact := s.contact_id; v_product := s.product_id; v_amount := s.amount; v_currency := s.currency;
    IF s.trial_ends_at IS NOT NULL AND s.paid_count = 0 THEN
      v_name := 'StartTrial'; v_event_id := 'trial:' || s.id::text;
    ELSIF s.billing = 'instalments' THEN
      SELECT x.id INTO v_first FROM public.orders x WHERE x.subscription_id = s.id AND x.subscription_seq = 1 AND x.status = 'paid';
      IF v_first IS NULL THEN RETURN NULL; END IF;
      v_name := 'Purchase'; v_event_id := v_first::text;
    ELSE
      v_name := 'Subscribe'; v_event_id := 'sub:' || s.id::text;
    END IF;
  ELSE
    RETURN NULL;
  END IF;
  v_name := app.meta_auto_event_name(v_sub, app.meta_record_funnel(v_sub, 'product', v_product), v_name);
  RETURN jsonb_build_object('sub_account_id', v_sub, 'contact_id', v_contact, 'event_name', v_name, 'event_id', v_event_id, 'amount', v_amount, 'currency', v_currency);
END; $$;
--> statement-breakpoint

-- The booking page's reply gives the visitor their hashed details for the Pixel (advanced matching, like forms): the
-- contact of a booking made in the last 10 minutes. Server only, right after the booking it just made.
CREATE FUNCTION app.meta_appointment_contact(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('contact_id', a.contact_id, 'sub_account_id', a.sub_account_id)
  FROM public.appointments a
  WHERE a.id = p_id AND a.contact_id IS NOT NULL AND a.created_at > now() - interval '10 minutes';
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.meta_appointment_contact(uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.meta_appointment_contact(uuid) TO app_service;
--> statement-breakpoint

-- The Meta event a form submission sends (docs/FORMS.md "Meta event"): the form's own event (settings.metaEvent,
-- default Lead), but only the person's first Lead in a funnel: null when the same contact already sent a Lead form
-- in the same funnel (or this same form) in the 24 hours before, so an opt-in and the assessment after it don't
-- count them twice. Other events (SubmitApplication, Contact…) always go. The trigger below and the browser's
-- Pixel (meta_form_event) both use it, so the two stay the same event with the same id.
CREATE FUNCTION app.meta_form_event_name(p_submission uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record; v_name text; v_funnel uuid;
BEGIN
  SELECT x.id, x.sub_account_id, x.form_id, x.contact_id, x.created_at INTO s FROM public.form_submissions x WHERE x.id = p_submission;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT nullif(trim(f.settings ->> 'metaEvent'), '') INTO v_name FROM public.forms f WHERE f.id = s.form_id;
  v_name := CASE WHEN v_name ~ '^[A-Za-z][A-Za-z0-9_]{0,39}$' THEN v_name ELSE 'Lead' END;
  IF v_name <> 'Lead' OR s.contact_id IS NULL THEN RETURN v_name; END IF;
  -- Cheap first: any earlier response from this person in the last day at all.
  IF NOT EXISTS (
    SELECT 1 FROM public.form_submissions p
    WHERE p.contact_id = s.contact_id AND p.sub_account_id = s.sub_account_id AND p.id <> s.id
      AND p.created_at > s.created_at - interval '24 hours' AND p.created_at <= s.created_at
  ) THEN RETURN v_name; END IF;
  v_funnel := app.meta_record_funnel(s.sub_account_id, 'form', s.form_id);
  IF EXISTS (
    SELECT 1 FROM public.form_submissions p JOIN public.forms pf ON pf.id = p.form_id
    WHERE p.contact_id = s.contact_id AND p.sub_account_id = s.sub_account_id AND p.id <> s.id
      AND p.created_at > s.created_at - interval '24 hours' AND (p.created_at, p.id) < (s.created_at, s.id)
      AND coalesce(nullif(trim(pf.settings ->> 'metaEvent'), ''), 'Lead') = 'Lead'
      AND (p.form_id = s.form_id OR (v_funnel IS NOT NULL AND app.meta_record_funnel(s.sub_account_id, 'form', p.form_id) = v_funnel))
  ) THEN RETURN NULL; END IF;
  RETURN v_name;
END; $$;
--> statement-breakpoint

-- Form submissions: the form's event (above); nothing for a repeat Lead in the same funnel.
CREATE OR REPLACE FUNCTION app.meta_auto_on_submission() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_name text;
BEGIN
  v_name := app.meta_form_event_name(NEW.id);
  IF v_name IS NULL THEN RETURN NULL; END IF;
  PERFORM app.queue_meta_auto_event(NEW.sub_account_id, 'lead', v_name, 'form', NEW.id, NEW.contact_id, NULL, NEW.created_at, 'form', NEW.form_id);
  RETURN NULL;
EXCEPTION WHEN others THEN
  RAISE WARNING 'meta auto event not queued: %', SQLERRM;
  RETURN NULL;
END; $$;
--> statement-breakpoint

-- For the form's reply to the browser (server only, right after the submission): the event its Pixel fires, found by
-- the submission's event id (made in the last 10 minutes). {"event": null} for a repeat Lead; null when not found.
CREATE FUNCTION app.meta_form_event(p_form uuid, p_event_id text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('event', app.meta_form_event_name(x.id))
  FROM public.form_submissions x
  WHERE x.form_id = p_form AND p_event_id IS NOT NULL AND x.tracking ->> 'event_id' = left(p_event_id, 200)
    AND x.created_at > now() - interval '10 minutes'
  ORDER BY x.created_at DESC LIMIT 1;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.meta_form_event_name(uuid), app.meta_form_event(uuid, text) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.meta_form_event(uuid, text) TO app_service;
--> statement-breakpoint

-- Assessments, applications and surveys send SubmitApplication (not a second Lead after the opt-in): funnel templates'
-- assessment and application forms, scored surveys, and forms named so. Only forms still on Lead.
UPDATE public.forms f
SET settings = f.settings || '{"metaEvent": "SubmitApplication", "purpose": "application"}'::jsonb
WHERE coalesce(nullif(trim(f.settings ->> 'metaEvent'), ''), 'Lead') = 'Lead'
  AND (
    f.settings -> 'scoring' ->> 'enabled' = 'true'
    OR f.name ~* '(assessment|survey|application)'
    OR EXISTS (
      SELECT 1 FROM public.funnels fu
      WHERE fu.sub_account_id = f.sub_account_id
        AND (fu.assets -> 'forms' ->> 'assessment' = f.id::text OR fu.assets -> 'forms' ->> 'application' = f.id::text)
    )
  );
