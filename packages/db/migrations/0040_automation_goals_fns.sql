-- Automations: exit goals (end a contact's run when they book, pay, reply or get a tag) and the
-- conditions used by "Stop if" steps.
CREATE FUNCTION app.exit_workflows(p_sub_account_id uuid, p_contact_id uuid, p_type text, p_tag text)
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
        WHEN 'replied' THEN 'replied' WHEN 'tag_added' THEN 'tagged “' || p_tag || '”' ELSE p_type END);
  END LOOP;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.exit_workflows(uuid, uuid, text, text) FROM public, anon, authenticated;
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
-- A reply from the contact (incoming WhatsApp today; email later) counts as the "replied" goal.
CREATE FUNCTION app.on_inbound_message() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_contact uuid;
BEGIN
  IF NEW.direction = 'inbound' THEN
    SELECT contact_id INTO v_contact FROM public.conversations WHERE id = NEW.conversation_id;
    IF v_contact IS NOT NULL THEN PERFORM app.exit_workflows(NEW.sub_account_id, v_contact, 'replied', NULL); END IF;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER exit_on_reply AFTER INSERT ON public.messages FOR EACH ROW WHEN (NEW.direction = 'inbound') EXECUTE FUNCTION app.on_inbound_message();
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_inbound_message() FROM public, anon, authenticated;
--> statement-breakpoint
-- "Stop if" checks for the runner (since the contact entered this workflow).
CREATE FUNCTION app.workflow_condition(p_id uuid, p_kind text, p_tag text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE p_kind
    WHEN 'has_tag' THEN EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = e.contact_id AND EXISTS (SELECT 1 FROM unnest(c.tags) t WHERE lower(t) = lower(p_tag)))
    WHEN 'missing_tag' THEN NOT EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = e.contact_id AND EXISTS (SELECT 1 FROM unnest(c.tags) t WHERE lower(t) = lower(p_tag)))
    WHEN 'booked' THEN EXISTS (SELECT 1 FROM public.appointments a WHERE a.contact_id = e.contact_id AND a.status IN ('booked', 'completed') AND a.created_at >= e.enrolled_at)
    WHEN 'paid' THEN EXISTS (SELECT 1 FROM public.orders o WHERE o.contact_id = e.contact_id AND o.status = 'paid' AND o.paid_at >= e.enrolled_at)
    WHEN 'replied' THEN EXISTS (SELECT 1 FROM public.messages m JOIN public.conversations cv ON cv.id = m.conversation_id
                                WHERE cv.contact_id = e.contact_id AND m.direction = 'inbound' AND m.created_at >= e.enrolled_at)
    ELSE false END
  FROM public.workflow_enrollments e WHERE e.id = p_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_condition(uuid, text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_condition(uuid, text, text) TO app_service;
