-- Automations engine: workflows, enrollments (each contact's position) and step history.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.workflows FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.workflows FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.workflows ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workflows_select ON public.workflows FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'automations'));
--> statement-breakpoint
CREATE POLICY workflows_write ON public.workflows FOR ALL TO authenticated
  USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint

-- Enrollments and events are high-volume engine state: readable with the module, written only
-- by the functions below (so no per-row audit; workflow changes themselves are audited).
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.workflow_enrollments FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
ALTER TABLE public.workflow_enrollments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.workflow_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.workflow_enrollments, public.workflow_events FROM anon, authenticated;
--> statement-breakpoint
CREATE POLICY workflow_enrollments_select ON public.workflow_enrollments FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'automations'));
--> statement-breakpoint
CREATE POLICY workflow_events_select ON public.workflow_events FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'automations'));
--> statement-breakpoint

-- Enrolls a contact in every active workflow of the client account whose trigger matches.
CREATE FUNCTION app.enroll_contact(p_sub_account_id uuid, p_contact_id uuid, p_type text, p_ref text, p_tag text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT w.id, w.agency_id FROM public.workflows w
    WHERE w.sub_account_id = p_sub_account_id AND w.status = 'active' AND w.trigger ->> 'type' = p_type
      AND CASE p_type
        WHEN 'form_submitted' THEN coalesce(w.trigger ->> 'formId', '') IN ('', p_ref)
        WHEN 'appointment_booked' THEN coalesce(w.trigger ->> 'calendarId', '') IN ('', p_ref)
        WHEN 'order_paid' THEN coalesce(w.trigger ->> 'productId', '') IN ('', p_ref)
        WHEN 'tag_added' THEN lower(w.trigger ->> 'tag') = lower(p_tag)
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
REVOKE ALL ON FUNCTION app.enroll_contact(uuid, uuid, text, text, text) FROM public, authenticated, anon;
--> statement-breakpoint

CREATE FUNCTION app.on_form_submission() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.contact_id IS NOT NULL THEN PERFORM app.enroll_contact(NEW.sub_account_id, NEW.contact_id, 'form_submitted', NEW.form_id::text, NULL); END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER enroll_on_submission AFTER INSERT ON public.form_submissions FOR EACH ROW EXECUTE FUNCTION app.on_form_submission();
--> statement-breakpoint
CREATE FUNCTION app.on_appointment_booked() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.contact_id IS NOT NULL AND NEW.status = 'booked' THEN PERFORM app.enroll_contact(NEW.sub_account_id, NEW.contact_id, 'appointment_booked', NEW.calendar_id::text, NULL); END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER enroll_on_appointment AFTER INSERT ON public.appointments FOR EACH ROW EXECUTE FUNCTION app.on_appointment_booked();
--> statement-breakpoint
CREATE FUNCTION app.on_order_paid() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.status = 'paid' AND OLD.status <> 'paid' AND NEW.contact_id IS NOT NULL THEN
    PERFORM app.enroll_contact(NEW.sub_account_id, NEW.contact_id, 'order_paid', NEW.product_id::text, NULL);
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER enroll_on_order_paid AFTER UPDATE OF status ON public.orders FOR EACH ROW EXECUTE FUNCTION app.on_order_paid();
--> statement-breakpoint
CREATE FUNCTION app.on_contact_change() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE t text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM app.enroll_contact(NEW.sub_account_id, NEW.id, 'contact_created', NULL, NULL);
  END IF;
  FOR t IN SELECT unnest(NEW.tags) EXCEPT SELECT unnest(CASE WHEN TG_OP = 'UPDATE' THEN OLD.tags ELSE '{}'::text[] END) LOOP
    PERFORM app.enroll_contact(NEW.sub_account_id, NEW.id, 'tag_added', NULL, t);
  END LOOP;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER enroll_on_contact_insert AFTER INSERT ON public.contacts FOR EACH ROW EXECUTE FUNCTION app.on_contact_change();
--> statement-breakpoint
CREATE TRIGGER enroll_on_contact_tags AFTER UPDATE OF tags ON public.contacts FOR EACH ROW WHEN (NEW.tags IS DISTINCT FROM OLD.tags) EXECUTE FUNCTION app.on_contact_change();
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_form_submission(), app.on_appointment_booked(), app.on_order_paid(), app.on_contact_change() FROM public, authenticated, anon;
--> statement-breakpoint

-- Managers can stop a contact's run.
CREATE FUNCTION app.cancel_enrollment(p_enrollment_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record;
BEGIN
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_enrollment_id;
  IF NOT FOUND OR NOT app.can_manage_sub_account(e.sub_account_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  UPDATE public.workflow_enrollments SET status = 'cancelled' WHERE id = e.id AND status = 'active';
  INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, step_index, kind, detail)
  VALUES (e.agency_id, e.sub_account_id, e.workflow_id, e.id, e.contact_id, e.current_step, 'cancelled', 'Stopped by ' || coalesce((SELECT full_name FROM public.profiles WHERE id = auth.uid()), 'a team member'));
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.cancel_enrollment(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.cancel_enrollment(uuid) TO authenticated;
--> statement-breakpoint

-- ── Runner (app_service) ─────────────────────────────────────────────────────────────

-- Claims due work (skipping rows another runner holds) and leases it for 5 minutes.
CREATE FUNCTION app.claim_due_enrollments(p_limit int)
RETURNS TABLE (id uuid, agency_id uuid, sub_account_id uuid, workflow_id uuid, contact_id uuid, current_step int, steps jsonb, plan text, contact jsonb,
  location_name text, custom_values jsonb)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  WITH due AS (
    SELECT e.id FROM public.workflow_enrollments e
    JOIN public.workflows w ON w.id = e.workflow_id AND w.status = 'active'
    WHERE e.status = 'active' AND e.next_run_at <= now()
    ORDER BY e.next_run_at
    LIMIT least(greatest(p_limit, 1), 200)
    FOR UPDATE OF e SKIP LOCKED
  ), leased AS (
    UPDATE public.workflow_enrollments e SET next_run_at = now() + interval '5 minutes'
    FROM due WHERE e.id = due.id
    RETURNING e.*
  )
  SELECT l.id, l.agency_id, l.sub_account_id, l.workflow_id, l.contact_id, l.current_step, w.steps, a.plan,
    jsonb_build_object('first_name', c.first_name, 'last_name', c.last_name, 'email', c.email, 'phone', c.phone,
      'company_name', c.company_name, 'tags', to_jsonb(c.tags), 'custom_fields', c.custom_fields),
    s.name,
    coalesce((SELECT jsonb_object_agg(v.key, v.value) FROM public.custom_values v WHERE v.sub_account_id = l.sub_account_id), '{}'::jsonb)
  FROM leased l
  JOIN public.sub_accounts s ON s.id = l.sub_account_id
  JOIN public.workflows w ON w.id = l.workflow_id
  JOIN public.agencies a ON a.id = l.agency_id
  JOIN public.contacts c ON c.id = l.contact_id;
$$;
--> statement-breakpoint

-- Moves an enrollment on (next step, waiting, completed or failed) and logs what happened.
CREATE FUNCTION app.advance_enrollment(p_id uuid, p_step int, p_status text, p_next_run timestamptz, p_error text, p_kind text, p_detail text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record;
BEGIN
  UPDATE public.workflow_enrollments SET current_step = p_step, status = p_status, next_run_at = coalesce(p_next_run, now()), last_error = left(p_error, 500)
  WHERE id = p_id AND status = 'active'
  RETURNING * INTO e;
  IF e IS NULL THEN RETURN; END IF;
  INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, step_index, kind, detail)
  VALUES (e.agency_id, e.sub_account_id, e.workflow_id, e.id, e.contact_id, p_step, p_kind, left(p_detail, 1000));
END; $$;
--> statement-breakpoint

-- Step actions, always scoped to the enrollment's own contact and client account.
CREATE FUNCTION app.workflow_set_tags(p_id uuid, p_add text[], p_remove text[]) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.contacts c SET tags = ARRAY(
    SELECT DISTINCT t FROM unnest(c.tags || coalesce(p_add, '{}')) t
    WHERE length(t) BETWEEN 1 AND 50 AND lower(t) <> ALL (SELECT lower(x) FROM unnest(coalesce(p_remove, '{}')) x))
  FROM public.workflow_enrollments e WHERE e.id = p_id AND c.id = e.contact_id AND c.sub_account_id = e.sub_account_id;
$$;
--> statement-breakpoint
CREATE FUNCTION app.workflow_create_opportunity(p_id uuid, p_pipeline_id uuid, p_stage_id uuid, p_title text, p_value numeric) RETURNS uuid
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.opportunities (agency_id, sub_account_id, pipeline_id, stage_id, contact_id, title, value)
  SELECT e.agency_id, e.sub_account_id, p_pipeline_id, p_stage_id, e.contact_id, left(p_title, 200), coalesce(p_value, 0)
  FROM public.workflow_enrollments e WHERE e.id = p_id
  RETURNING id;
$$;
--> statement-breakpoint

-- Queues an automated message in the contact's thread (checking the plan's monthly limit) and
-- counts the usage. Returns the message id, or raises P0004 when over the limit.
CREATE FUNCTION app.workflow_queue_message(p_id uuid, p_channel text, p_subject text, p_body text, p_limit int)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e record;
  v_conv uuid;
  v_msg uuid;
BEGIN
  IF p_channel NOT IN ('email', 'whatsapp') THEN RAISE EXCEPTION 'bad channel' USING ERRCODE = '22023'; END IF;
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF p_limit IS NOT NULL AND (
    SELECT coalesce(sum(u.quantity), 0) FROM public.usage_events u
    WHERE u.agency_id = e.agency_id AND u.meter = p_channel AND u.occurred_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
  ) + 1 > p_limit THEN
    RAISE EXCEPTION 'plan limit reached' USING ERRCODE = 'P0004';
  END IF;
  INSERT INTO public.conversations (agency_id, sub_account_id, contact_id) VALUES (e.agency_id, e.sub_account_id, e.contact_id)
  ON CONFLICT (contact_id) DO UPDATE SET status = public.conversations.status
  RETURNING id INTO v_conv;
  INSERT INTO public.messages (agency_id, sub_account_id, conversation_id, direction, channel, subject, body, status)
  VALUES (e.agency_id, e.sub_account_id, v_conv, 'outbound', p_channel, left(p_subject, 200), left(p_body, 10000), 'queued')
  RETURNING id INTO v_msg;
  INSERT INTO public.usage_events (agency_id, sub_account_id, meter, quantity, metadata)
  VALUES (e.agency_id, e.sub_account_id, p_channel, 1, jsonb_build_object('message_id', v_msg, 'workflow_id', e.workflow_id));
  RETURN v_msg;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.claim_due_enrollments(int), app.advance_enrollment(uuid, int, text, timestamptz, text, text, text),
  app.workflow_set_tags(uuid, text[], text[]), app.workflow_create_opportunity(uuid, uuid, uuid, text, numeric),
  app.workflow_queue_message(uuid, text, text, text, int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.claim_due_enrollments(int), app.advance_enrollment(uuid, int, text, timestamptz, text, text, text),
  app.workflow_set_tags(uuid, text[], text[]), app.workflow_create_opportunity(uuid, uuid, uuid, text, numeric),
  app.workflow_queue_message(uuid, text, text, text, int) TO app_service;
