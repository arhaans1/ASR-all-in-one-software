-- Certificates of completion (docs/COURSES.md "Certificates"). Issued only by the database: when an active student
-- completes the last lesson, when the team turns certificates on, or when the student opens the course. The team reads
-- them with the courses module; anyone with the code can check one through app.get_certificate.
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.course_certificates FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.course_certificates ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY course_certificates_select ON public.course_certificates FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'courses'));
--> statement-breakpoint
REVOKE ALL ON public.course_certificates FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON public.course_certificates FROM authenticated;
--> statement-breakpoint

-- Issues (or returns) the certificate code for an enrolment: the course has certificates on, the enrolment is active,
-- and every lesson in the course is completed. Null otherwise.
CREATE FUNCTION app.issue_course_certificate(p_enrollment_id uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; v_code text; v_total int; v_done int;
BEGIN
  SELECT en.id, en.agency_id, en.sub_account_id, en.course_id INTO e
  FROM public.course_enrollments en JOIN public.courses co ON co.id = en.course_id
  WHERE en.id = p_enrollment_id AND en.status = 'active' AND co.certificate_enabled;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT code INTO v_code FROM public.course_certificates WHERE enrollment_id = e.id;
  IF v_code IS NOT NULL THEN RETURN v_code; END IF;
  SELECT count(*) INTO v_total FROM public.course_lessons WHERE course_id = e.course_id;
  SELECT count(*) INTO v_done FROM public.lesson_progress p JOIN public.course_lessons l ON l.id = p.lesson_id AND l.course_id = e.course_id
  WHERE p.enrollment_id = e.id;
  IF v_total = 0 OR v_done < v_total THEN RETURN NULL; END IF;
  INSERT INTO public.course_certificates (agency_id, sub_account_id, course_id, enrollment_id, code)
  VALUES (e.agency_id, e.sub_account_id, e.course_id, e.id, upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 16)))
  ON CONFLICT (enrollment_id) DO NOTHING;
  SELECT code INTO v_code FROM public.course_certificates WHERE enrollment_id = e.id;
  RETURN v_code;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.issue_course_certificate(uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint

CREATE FUNCTION app.on_lesson_progress_certificate() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM app.issue_course_certificate(NEW.enrollment_id);
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_lesson_progress_certificate() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER issue_certificate AFTER INSERT ON public.lesson_progress FOR EACH ROW EXECUTE FUNCTION app.on_lesson_progress_certificate();
--> statement-breakpoint

-- Turning certificates on issues them to students who have already finished.
CREATE FUNCTION app.on_course_certificate_enabled() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_id uuid;
BEGIN
  IF NEW.certificate_enabled AND NOT OLD.certificate_enabled THEN
    FOR v_id IN SELECT id FROM public.course_enrollments WHERE course_id = NEW.id AND status = 'active' LOOP
      PERFORM app.issue_course_certificate(v_id);
    END LOOP;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_course_certificate_enabled() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER issue_certificates AFTER UPDATE OF certificate_enabled ON public.courses FOR EACH ROW EXECUTE FUNCTION app.on_course_certificate_enabled();
--> statement-breakpoint

-- The student's certificate code for a course (issuing it if they qualify), or null. Student portal only.
CREATE FUNCTION app.student_certificate(p_sub_account_id uuid, p_contact_id uuid, p_course_id uuid) RETURNS text
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.issue_course_certificate(e.id) FROM public.course_enrollments e
  JOIN public.courses co ON co.id = e.course_id AND co.status = 'published'
  WHERE e.course_id = p_course_id AND e.contact_id = p_contact_id AND e.sub_account_id = p_sub_account_id AND e.status = 'active';
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_certificate(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_certificate(uuid, uuid, uuid) TO app_service;
--> statement-breakpoint

-- A certificate for its public page: the student's name, the course, the business and the date. Null for an unknown
-- code or a revoked enrolment. Never returns the student's email or phone.
CREATE FUNCTION app.get_certificate(p_code text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'code', c.code,
    'name', coalesce(nullif(btrim(concat_ws(' ', ct.first_name, ct.last_name)), ''), 'Student'),
    'course_title', co.title,
    'business_name', s.name,
    'logo_url', a.branding ->> 'logoUrl',
    'color', a.branding ->> 'primaryColor',
    'signer', co.certificate_signer,
    'issued_at', c.issued_at)
  FROM public.course_certificates c
  JOIN public.course_enrollments e ON e.id = c.enrollment_id AND e.status = 'active'
  JOIN public.contacts ct ON ct.id = e.contact_id
  JOIN public.courses co ON co.id = c.course_id
  JOIN public.sub_accounts s ON s.id = c.sub_account_id
  JOIN public.agencies a ON a.id = c.agency_id
  WHERE c.code = upper(regexp_replace(coalesce(p_code, ''), '[^0-9A-Fa-f]', '', 'g'));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_certificate(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_certificate(text) TO anon, authenticated, app_service;
