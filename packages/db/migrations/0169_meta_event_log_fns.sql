-- The "Send Meta event" workflow step (T6): the delivery log, its rules, and the trusted helpers the
-- runner uses. Rows hold only which kinds of customer information matched (match_keys), never the
-- hashes, the payload or the token.

CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.meta_event_log FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.meta_event_log ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Admins of the client account (and agency staff who manage it) read the log; nobody writes it but the server.
CREATE POLICY meta_event_log_select ON public.meta_event_log FOR SELECT TO authenticated USING (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
REVOKE ALL ON public.meta_event_log FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT ON public.meta_event_log TO authenticated;
--> statement-breakpoint
-- Same client account only; the log line stays (without the link) when the dataset, contact or workflow goes.
ALTER TABLE public.meta_event_log ADD CONSTRAINT meta_event_log_dataset_fk
  FOREIGN KEY (dataset_id, sub_account_id) REFERENCES public.meta_datasets (id, sub_account_id) ON DELETE SET NULL (dataset_id);
--> statement-breakpoint
ALTER TABLE public.meta_event_log ADD CONSTRAINT meta_event_log_contact_fk
  FOREIGN KEY (contact_id, sub_account_id) REFERENCES public.contacts (id, sub_account_id) ON DELETE SET NULL (contact_id);
--> statement-breakpoint
ALTER TABLE public.meta_event_log ADD CONSTRAINT meta_event_log_workflow_fk
  FOREIGN KEY (workflow_id, sub_account_id) REFERENCES public.workflows (id, sub_account_id) ON DELETE SET NULL (workflow_id);
--> statement-breakpoint
ALTER TABLE public.meta_event_log ADD CONSTRAINT meta_event_log_enrollment_fk
  FOREIGN KEY (enrollment_id) REFERENCES public.workflow_enrollments (id) ON DELETE SET NULL;
--> statement-breakpoint

-- Records one event (server only: the workflow runner now, automatic and browser-relayed events in T7).
-- The dataset, contact and workflow must be in the given client account; unknown match keys are dropped.
CREATE FUNCTION app.record_meta_event(p jsonb) RETURNS uuid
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
    event_name, event_id, action_source, status, test, http_status, events_received, fbtrace_id, error, match_keys)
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
    v_keys)
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint

-- What a "Send Meta event" step needs about its run, in one read:
--  * the dataset: the step's own (if it's in this client account), else the funnel's (funnel settings
--    metaDatasetId), and where it came from;
--  * the trigger's type and time (when the contact entered);
--  * the contact, and the tracking of the record that started the run when there is one: the form
--    submission (its event id), the paid order (id, amount, currency), the booking, the webinar
--    registration or the subscription. These happen in the same transaction as the enrollment, so
--    the same timestamp finds them; otherwise the latest within the day before.
--  * how many times this step already failed for this run, and whether it was already sent.
CREATE FUNCTION app.workflow_meta_context(p_id uuid, p_step_id text, p_dataset_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e record; w record; c record;
  v_type text; v_dataset uuid; v_from text := 'none'; v_funnel_ds text;
  v_record jsonb := NULL;
BEGIN
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO w FROM public.workflows WHERE id = e.workflow_id;
  SELECT * INTO c FROM public.contacts WHERE id = e.contact_id AND sub_account_id = e.sub_account_id;
  v_type := w.trigger ->> 'type';

  IF p_dataset_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT d.id INTO v_dataset FROM public.meta_datasets d WHERE d.id = p_dataset_id::uuid AND d.sub_account_id = e.sub_account_id;
    IF v_dataset IS NOT NULL THEN v_from := 'step'; END IF;
  ELSE
    SELECT f.settings ->> 'metaDatasetId' INTO v_funnel_ds FROM public.funnels f
    WHERE f.sub_account_id = e.sub_account_id AND (f.assets -> 'workflowIds') ? e.workflow_id::text
    ORDER BY f.created_at LIMIT 1;
    IF v_funnel_ds ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      SELECT d.id INTO v_dataset FROM public.meta_datasets d WHERE d.id = v_funnel_ds::uuid AND d.sub_account_id = e.sub_account_id;
      IF v_dataset IS NOT NULL THEN v_from := 'funnel'; END IF;
    END IF;
  END IF;

  IF v_type IN ('form_submitted', 'form_started') THEN
    SELECT jsonb_build_object('kind', 'submission', 'id', s.id, 'at', s.created_at, 'event_id', s.tracking ->> 'event_id', 'tracking', s.tracking) INTO v_record
    FROM public.form_submissions s
    WHERE s.contact_id = e.contact_id AND s.sub_account_id = e.sub_account_id
      AND s.created_at BETWEEN e.enrolled_at - interval '1 day' AND e.enrolled_at + interval '1 minute'
    ORDER BY (s.created_at = e.enrolled_at) DESC, s.created_at DESC LIMIT 1;
  ELSIF v_type = 'order_paid' THEN
    SELECT jsonb_build_object('kind', 'order', 'id', o.id, 'at', o.paid_at, 'amount', o.amount, 'currency', o.currency, 'tracking', o.tracking) INTO v_record
    FROM public.orders o
    WHERE o.contact_id = e.contact_id AND o.sub_account_id = e.sub_account_id AND o.status = 'paid'
      AND o.paid_at BETWEEN e.enrolled_at - interval '1 day' AND e.enrolled_at + interval '1 minute'
    ORDER BY (o.paid_at = e.enrolled_at) DESC, o.paid_at DESC LIMIT 1;
  ELSIF v_type = 'appointment_booked' THEN
    SELECT jsonb_build_object('kind', 'appointment', 'id', a.id, 'at', a.created_at, 'tracking', a.tracking) INTO v_record
    FROM public.appointments a
    WHERE a.contact_id = e.contact_id AND a.sub_account_id = e.sub_account_id
      AND a.created_at BETWEEN e.enrolled_at - interval '1 day' AND e.enrolled_at + interval '1 minute'
    ORDER BY (a.created_at = e.enrolled_at) DESC, a.created_at DESC LIMIT 1;
  ELSIF v_type = 'webinar_registered' THEN
    SELECT jsonb_build_object('kind', 'webinar_registration', 'id', r.id, 'at', r.registered_at, 'tracking', r.tracking) INTO v_record
    FROM public.webinar_registrations r
    WHERE r.contact_id = e.contact_id AND r.sub_account_id = e.sub_account_id
      AND r.registered_at BETWEEN e.enrolled_at - interval '1 day' AND e.enrolled_at + interval '1 minute'
    ORDER BY (r.registered_at = e.enrolled_at) DESC, r.registered_at DESC LIMIT 1;
  ELSIF v_type = 'subscription_trial_started' THEN
    SELECT jsonb_build_object('kind', 'subscription', 'id', s.id, 'at', s.created_at, 'tracking', s.tracking) INTO v_record
    FROM public.subscriptions s
    WHERE s.contact_id = e.contact_id AND s.sub_account_id = e.sub_account_id
      AND s.created_at BETWEEN e.enrolled_at - interval '1 day' AND e.enrolled_at + interval '1 minute'
    ORDER BY (s.created_at = e.enrolled_at) DESC, s.created_at DESC LIMIT 1;
  END IF;

  RETURN jsonb_build_object(
    'enrollment_id', e.id, 'workflow_id', e.workflow_id, 'contact_id', e.contact_id, 'sub_account_id', e.sub_account_id,
    'trigger_type', v_type, 'trigger_at', e.enrolled_at,
    'dataset_id', v_dataset, 'dataset_from', v_from,
    'contact', CASE WHEN c.id IS NULL THEN NULL ELSE jsonb_build_object('email', c.email, 'phone', c.phone, 'first_name', c.first_name, 'last_name', c.last_name, 'custom_fields', c.custom_fields) END,
    'record', v_record,
    'failures', (SELECT count(*)::int FROM public.meta_event_log l WHERE l.enrollment_id = e.id AND l.step_id = p_step_id AND l.status = 'failed'),
    'sent', EXISTS (SELECT 1 FROM public.meta_event_log l WHERE l.enrollment_id = e.id AND l.step_id = p_step_id AND l.status = 'sent'));
END; $$;
--> statement-breakpoint

-- Keeps the delivery log to 90 days (the tick job calls it every minute; a few thousand rows at a time).
CREATE FUNCTION app.meta_event_log_prune(p_limit int) RETURNS int
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  WITH old AS (
    SELECT id FROM public.meta_event_log WHERE created_at < now() - interval '90 days' ORDER BY created_at LIMIT greatest(least(p_limit, 5000), 0)
  ), gone AS (
    DELETE FROM public.meta_event_log l USING old WHERE l.id = old.id RETURNING 1
  )
  SELECT count(*)::int FROM gone;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.record_meta_event(jsonb), app.workflow_meta_context(uuid, text, text), app.meta_event_log_prune(int) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.record_meta_event(jsonb), app.workflow_meta_context(uuid, text, text), app.meta_event_log_prune(int) TO app_service;
