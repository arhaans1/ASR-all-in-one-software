-- Courses: content (admins edit, module users read), enrollments, progress, student portal.
ALTER TABLE public.products ADD CONSTRAINT products_course_fk FOREIGN KEY (course_id, sub_account_id)
  REFERENCES public.courses (id, sub_account_id) ON DELETE SET NULL (course_id);
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.courses FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.course_modules FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.course_lessons FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.course_enrollments FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.courses FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.course_modules FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.course_lessons FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OF status OR DELETE ON public.course_enrollments FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.courses ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.course_modules ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.course_lessons ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.course_enrollments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.lesson_progress ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY courses_select ON public.courses FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'courses'));
--> statement-breakpoint
CREATE POLICY courses_write ON public.courses FOR ALL TO authenticated USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY course_modules_select ON public.course_modules FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'courses'));
--> statement-breakpoint
CREATE POLICY course_modules_write ON public.course_modules FOR ALL TO authenticated USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY course_lessons_select ON public.course_lessons FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'courses'));
--> statement-breakpoint
CREATE POLICY course_lessons_write ON public.course_lessons FOR ALL TO authenticated USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY course_enrollments_select ON public.course_enrollments FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'courses'));
--> statement-breakpoint
CREATE POLICY course_enrollments_write ON public.course_enrollments FOR ALL TO authenticated USING (app.has_module(sub_account_id, 'courses')) WITH CHECK (app.has_module(sub_account_id, 'courses'));
--> statement-breakpoint
CREATE POLICY lesson_progress_select ON public.lesson_progress FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'courses'));
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.lesson_progress FROM anon, authenticated;
--> statement-breakpoint

-- Gives a contact access (or restores revoked access). Used by payments and automations.
CREATE FUNCTION app.grant_course(p_course_id uuid, p_contact_id uuid, p_source text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record; v_id uuid;
BEGIN
  SELECT co.id, co.agency_id, co.sub_account_id INTO c FROM public.courses co
  JOIN public.contacts ct ON ct.id = p_contact_id AND ct.sub_account_id = co.sub_account_id
  WHERE co.id = p_course_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO public.course_enrollments (agency_id, sub_account_id, course_id, contact_id, source)
  VALUES (c.agency_id, c.sub_account_id, c.id, p_contact_id, p_source)
  ON CONFLICT (course_id, contact_id) DO UPDATE SET status = 'active'
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.grant_course(uuid, uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint

-- Paying for a product linked to a course gives access (in addition to automation enrollment).
CREATE OR REPLACE FUNCTION app.on_order_paid() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_course uuid;
BEGIN
  IF NEW.status = 'paid' AND OLD.status <> 'paid' AND NEW.contact_id IS NOT NULL THEN
    SELECT p.course_id INTO v_course FROM public.products p WHERE p.id = NEW.product_id;
    IF v_course IS NOT NULL THEN PERFORM app.grant_course(v_course, NEW.contact_id, 'payment'); END IF;
    PERFORM app.enroll_contact(NEW.sub_account_id, NEW.contact_id, 'order_paid', NEW.product_id::text, NULL);
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.workflow_grant_course(p_id uuid, p_course_id uuid) RETURNS uuid
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.grant_course(p_course_id, e.contact_id, 'automation') FROM public.workflow_enrollments e
  JOIN public.courses c ON c.id = p_course_id AND c.sub_account_id = e.sub_account_id
  WHERE e.id = p_id;
$$;
--> statement-breakpoint

-- ── Student portal (app_service; the server checks the student's signed session first) ──

-- A contact who may sign in to the portal (has access to a published course).
CREATE FUNCTION app.student_lookup(p_sub_account_id uuid, p_email text)
RETURNS TABLE (contact_id uuid, first_name text, business_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.id, c.first_name, s.name FROM public.contacts c
  JOIN public.sub_accounts s ON s.id = c.sub_account_id
  WHERE c.sub_account_id = p_sub_account_id AND lower(c.email) = lower(trim(p_email))
    AND EXISTS (SELECT 1 FROM public.course_enrollments e JOIN public.courses co ON co.id = e.course_id
                WHERE e.contact_id = c.id AND e.status = 'active' AND co.status = 'published')
  LIMIT 1;
$$;
--> statement-breakpoint
CREATE FUNCTION app.student_home(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'business_name', (SELECT name FROM public.sub_accounts WHERE id = p_sub_account_id),
    'branding', (SELECT a.branding FROM public.agencies a JOIN public.sub_accounts s ON s.agency_id = a.id WHERE s.id = p_sub_account_id),
    'student', (SELECT jsonb_build_object('first_name', first_name, 'email', email) FROM public.contacts WHERE id = p_contact_id AND sub_account_id = p_sub_account_id),
    'courses', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', co.id, 'title', co.title, 'description', co.description, 'cover_image_url', co.cover_image_url,
        'lessons', (SELECT count(*) FROM public.course_lessons l WHERE l.course_id = co.id),
        'completed', (SELECT count(*) FROM public.lesson_progress p WHERE p.enrollment_id = e.id))
        ORDER BY e.enrolled_at)
      FROM public.course_enrollments e JOIN public.courses co ON co.id = e.course_id
      WHERE e.contact_id = p_contact_id AND e.sub_account_id = p_sub_account_id AND e.status = 'active' AND co.status = 'published'), '[]'::jsonb));
$$;
--> statement-breakpoint
-- The course outline for a student (null without access). Lessons in locked modules come without content.
CREATE FUNCTION app.student_course(p_sub_account_id uuid, p_contact_id uuid, p_course_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; co record;
BEGIN
  SELECT en.* INTO e FROM public.course_enrollments en
  WHERE en.course_id = p_course_id AND en.contact_id = p_contact_id AND en.sub_account_id = p_sub_account_id AND en.status = 'active';
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO co FROM public.courses WHERE id = p_course_id AND status = 'published';
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE public.course_enrollments SET last_seen_at = now() WHERE id = e.id;
  RETURN jsonb_build_object(
    'id', co.id, 'title', co.title, 'description', co.description, 'enrolled_at', e.enrolled_at,
    'modules', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', m.id, 'title', m.title,
        'unlock_at', e.enrolled_at + make_interval(days => m.drip_days),
        'unlocked', e.enrolled_at + make_interval(days => m.drip_days) <= now(),
        'lessons', coalesce((
          SELECT jsonb_agg(jsonb_build_object('id', l.id, 'title', l.title,
            'completed', EXISTS (SELECT 1 FROM public.lesson_progress p WHERE p.enrollment_id = e.id AND p.lesson_id = l.id)) ORDER BY l.position, l.created_at)
          FROM public.course_lessons l WHERE l.module_id = m.id), '[]'::jsonb))
        ORDER BY m.position, m.created_at)
      FROM public.course_modules m WHERE m.course_id = co.id), '[]'::jsonb));
END; $$;
--> statement-breakpoint
-- One lesson's content, only if the student has access and its module is unlocked.
CREATE FUNCTION app.student_lesson(p_sub_account_id uuid, p_contact_id uuid, p_lesson_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', l.id, 'course_id', l.course_id, 'title', l.title, 'video_url', l.video_url, 'body', l.body, 'attachments', l.attachments,
    'completed', EXISTS (SELECT 1 FROM public.lesson_progress p WHERE p.enrollment_id = e.id AND p.lesson_id = l.id))
  FROM public.course_lessons l
  JOIN public.course_modules m ON m.id = l.module_id
  JOIN public.courses co ON co.id = l.course_id AND co.status = 'published'
  JOIN public.course_enrollments e ON e.course_id = l.course_id AND e.contact_id = p_contact_id AND e.status = 'active'
  WHERE l.id = p_lesson_id AND l.sub_account_id = p_sub_account_id
    AND e.enrolled_at + make_interval(days => m.drip_days) <= now();
$$;
--> statement-breakpoint
CREATE FUNCTION app.student_set_progress(p_sub_account_id uuid, p_contact_id uuid, p_lesson_id uuid, p_done boolean) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record;
BEGIN
  SELECT en.* INTO e FROM public.course_lessons l
  JOIN public.course_modules m ON m.id = l.module_id
  JOIN public.course_enrollments en ON en.course_id = l.course_id AND en.contact_id = p_contact_id AND en.status = 'active'
  WHERE l.id = p_lesson_id AND l.sub_account_id = p_sub_account_id AND en.enrolled_at + make_interval(days => m.drip_days) <= now();
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_done THEN
    INSERT INTO public.lesson_progress (agency_id, sub_account_id, enrollment_id, lesson_id) VALUES (e.agency_id, e.sub_account_id, e.id, p_lesson_id)
    ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.lesson_progress WHERE enrollment_id = e.id AND lesson_id = p_lesson_id;
  END IF;
  RETURN true;
END; $$;
--> statement-breakpoint
-- A one-off system email (e.g. the portal sign-in link) in the contact's thread, counted as usage.
CREATE FUNCTION app.queue_system_email(p_sub_account_id uuid, p_contact_id uuid, p_subject text, p_body text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record; v_conv uuid; v_msg uuid;
BEGIN
  SELECT * INTO c FROM public.contacts WHERE id = p_contact_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO public.conversations (agency_id, sub_account_id, contact_id) VALUES (c.agency_id, c.sub_account_id, c.id)
  ON CONFLICT (contact_id) DO UPDATE SET status = public.conversations.status RETURNING id INTO v_conv;
  INSERT INTO public.messages (agency_id, sub_account_id, conversation_id, direction, channel, subject, body, status)
  VALUES (c.agency_id, c.sub_account_id, v_conv, 'outbound', 'email', left(p_subject, 200), left(p_body, 5000), 'queued') RETURNING id INTO v_msg;
  INSERT INTO public.usage_events (agency_id, sub_account_id, meter, quantity, metadata)
  VALUES (c.agency_id, c.sub_account_id, 'email', 1, jsonb_build_object('message_id', v_msg, 'kind', 'system'));
  RETURN v_msg;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_grant_course(uuid, uuid), app.student_lookup(uuid, text), app.student_home(uuid, uuid),
  app.student_course(uuid, uuid, uuid), app.student_lesson(uuid, uuid, uuid), app.student_set_progress(uuid, uuid, uuid, boolean),
  app.queue_system_email(uuid, uuid, text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_grant_course(uuid, uuid), app.student_lookup(uuid, text), app.student_home(uuid, uuid),
  app.student_course(uuid, uuid, uuid), app.student_lesson(uuid, uuid, uuid), app.student_set_progress(uuid, uuid, uuid, boolean),
  app.queue_system_email(uuid, uuid, text, text) TO app_service;
