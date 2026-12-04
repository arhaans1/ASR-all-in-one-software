-- More automation triggers (docs/AUTOMATIONS.md): a deal moved to (or created in) a pipeline stage, a deal's
-- status changed (won, lost, abandoned, reopened), a tag removed, and the customer replied (email or WhatsApp).
-- enroll_contact learns the new types; the triggers on contacts, opportunities and messages fire them.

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

-- Tags added start "Tag added" automations, tags removed start "Tag removed" ones (not while a duplicate merge runs).
CREATE OR REPLACE FUNCTION app.on_contact_change() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE t text;
BEGIN
  IF coalesce(current_setting('app.merging', true), '') = 'on' THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM app.enroll_contact(NEW.sub_account_id, NEW.id, 'contact_created', NULL, NULL);
  END IF;
  FOR t IN SELECT unnest(NEW.tags) EXCEPT SELECT unnest(CASE WHEN TG_OP = 'UPDATE' THEN OLD.tags ELSE '{}'::text[] END) LOOP
    PERFORM app.enroll_contact(NEW.sub_account_id, NEW.id, 'tag_added', NULL, t);
  END LOOP;
  IF TG_OP = 'UPDATE' THEN
    FOR t IN SELECT unnest(OLD.tags) EXCEPT SELECT unnest(NEW.tags) LOOP
      PERFORM app.enroll_contact(NEW.sub_account_id, NEW.id, 'tag_removed', NULL, t);
    END LOOP;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_contact_change() FROM public, authenticated, anon;
--> statement-breakpoint

-- A deal created in a stage or moved to another one, and a deal whose status changed (a new deal that isn't open counts too).
CREATE FUNCTION app.on_opportunity_change() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.stage_id IS DISTINCT FROM OLD.stage_id THEN
    PERFORM app.enroll_contact(NEW.sub_account_id, NEW.contact_id, 'opportunity_stage_changed', NEW.pipeline_id::text || ':' || NEW.stage_id::text, NULL);
  END IF;
  IF (TG_OP = 'INSERT' AND NEW.status <> 'open') OR (TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status) THEN
    PERFORM app.enroll_contact(NEW.sub_account_id, NEW.contact_id, 'opportunity_status_changed', NEW.pipeline_id::text || ':' || NEW.status::text, NULL);
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_opportunity_change() FROM public, authenticated, anon;
--> statement-breakpoint
CREATE TRIGGER opportunity_automations AFTER INSERT OR UPDATE OF stage_id, status ON public.opportunities
  FOR EACH ROW EXECUTE FUNCTION app.on_opportunity_change();
--> statement-breakpoint

-- A reply from the contact ends runs with the "they reply" goal, then starts "Customer replied" automations.
CREATE OR REPLACE FUNCTION app.on_inbound_message() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_contact uuid;
BEGIN
  IF NEW.direction = 'inbound' THEN
    SELECT contact_id INTO v_contact FROM public.conversations WHERE id = NEW.conversation_id;
    IF v_contact IS NOT NULL THEN
      PERFORM app.exit_workflows(NEW.sub_account_id, v_contact, 'replied', NULL);
      IF NEW.channel IN ('email', 'whatsapp', 'whatsapp_qr') THEN
        PERFORM app.enroll_contact(NEW.sub_account_id, v_contact, 'customer_replied', CASE WHEN NEW.channel = 'email' THEN 'email' ELSE 'whatsapp' END, NULL);
      END IF;
    END IF;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_inbound_message() FROM public, anon, authenticated;
