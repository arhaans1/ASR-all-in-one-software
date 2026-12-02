-- Automation triggers from real events (docs/FUNNELS.md "to do"): an appointment marked no-show,
-- an appointment marked completed (call done), and a course module completed (every lesson in it
-- done). Funnel templates used tags for these; now they can start from the events themselves.

-- Workflow matching for the new trigger types (the rest is unchanged).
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
        WHEN 'appointment_no_show' THEN coalesce(w.trigger ->> 'calendarId', '') IN ('', p_ref)
        WHEN 'appointment_completed' THEN coalesce(w.trigger ->> 'calendarId', '') IN ('', p_ref)
        -- p_ref is "<course id>:<module number>" (1 = the course's first module).
        WHEN 'module_completed' THEN coalesce(w.trigger ->> 'courseId', '') IN ('', split_part(p_ref, ':', 1))
          AND coalesce(nullif(w.trigger ->> 'moduleNumber', ''), '0') IN ('0', split_part(p_ref, ':', 2))
        WHEN 'order_paid' THEN coalesce(w.trigger ->> 'productId', '') IN ('', p_ref)
        WHEN 'tag_added' THEN lower(w.trigger ->> 'tag') = lower(p_tag)
        WHEN 'webinar_registered' THEN coalesce(w.trigger ->> 'webinarId', '') IN ('', p_ref)
        WHEN 'webinar_attended' THEN coalesce(w.trigger ->> 'webinarId', '') IN ('', p_ref)
        WHEN 'webinar_missed' THEN coalesce(w.trigger ->> 'webinarId', '') IN ('', p_ref)
        WHEN 'webinar_offer_clicked' THEN coalesce(w.trigger ->> 'webinarId', '') IN ('', p_ref)
        WHEN 'trigger_link_clicked' THEN coalesce(w.trigger ->> 'linkId', '') IN ('', p_ref)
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

-- An appointment marked no-show or completed (from the appointments list, the API or MCP).
CREATE FUNCTION app.on_appointment_status() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.contact_id IS NOT NULL AND NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status = 'no_show' THEN
      PERFORM app.enroll_contact(NEW.sub_account_id, NEW.contact_id, 'appointment_no_show', NEW.calendar_id::text, NULL);
    ELSIF NEW.status = 'completed' THEN
      PERFORM app.enroll_contact(NEW.sub_account_id, NEW.contact_id, 'appointment_completed', NEW.calendar_id::text, NULL);
    END IF;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER enroll_on_appointment_status AFTER UPDATE OF status ON public.appointments FOR EACH ROW EXECUTE FUNCTION app.on_appointment_status();
--> statement-breakpoint

-- The student's last lesson in a module: the module is completed. Its number is its place in the
-- course (by position), so templates can say "module 3" before the course exists.
CREATE FUNCTION app.on_lesson_completed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_module uuid; v_course uuid; v_contact uuid; v_left int; v_number int;
BEGIN
  SELECT l.module_id, l.course_id INTO v_module, v_course FROM public.course_lessons l WHERE l.id = NEW.lesson_id;
  IF v_module IS NULL THEN RETURN NULL; END IF;
  SELECT e.contact_id INTO v_contact FROM public.course_enrollments e WHERE e.id = NEW.enrollment_id;
  IF v_contact IS NULL THEN RETURN NULL; END IF;
  SELECT count(*) INTO v_left FROM public.course_lessons l
  WHERE l.module_id = v_module
    AND NOT EXISTS (SELECT 1 FROM public.lesson_progress p WHERE p.enrollment_id = NEW.enrollment_id AND p.lesson_id = l.id);
  IF v_left > 0 THEN RETURN NULL; END IF;
  SELECT n INTO v_number FROM (
    SELECT m.id, row_number() OVER (ORDER BY m.position, m.created_at, m.id) AS n FROM public.course_modules m WHERE m.course_id = v_course
  ) x WHERE x.id = v_module;
  PERFORM app.enroll_contact(NEW.sub_account_id, v_contact, 'module_completed', v_course::text || ':' || coalesce(v_number, 0)::text, NULL);
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER enroll_on_module_completed AFTER INSERT ON public.lesson_progress FOR EACH ROW EXECUTE FUNCTION app.on_lesson_completed();
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_appointment_status(), app.on_lesson_completed() FROM public;
