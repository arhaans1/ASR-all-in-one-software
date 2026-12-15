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
