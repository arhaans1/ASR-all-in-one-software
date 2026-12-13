-- Module thumbnails (docs/COURSES.md "Module images"), Courses & Community Phase 3b.
--
-- app.student_course (latest: 0944) also returns each module's thumbnail_url (0947), shown as the module's header in
-- the portal, and app.student_home (latest: 0944) returns each course's next lesson (the first open one not yet
-- completed, in course order: id, title, thumbnail_url) for "Continue learning". Both are replaced with the same
-- signatures and grants and their bodies otherwise unchanged. Additive.

CREATE OR REPLACE FUNCTION app.student_course(p_sub_account_id uuid, p_contact_id uuid, p_course_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; co record; v_tz text;
BEGIN
  SELECT en.* INTO e FROM public.course_enrollments en
  WHERE en.course_id = p_course_id AND en.contact_id = p_contact_id AND en.sub_account_id = p_sub_account_id AND en.status = 'active';
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO co FROM public.courses WHERE id = p_course_id AND app.course_visible(status, e.source);
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT timezone INTO v_tz FROM public.sub_accounts WHERE id = p_sub_account_id;
  UPDATE public.course_enrollments SET last_seen_at = now() WHERE id = e.id;
  RETURN jsonb_build_object(
    'id', co.id, 'status', co.status, 'title', co.title, 'description', co.description, 'enrolled_at', e.enrolled_at, 'lessons_in_order', co.lessons_in_order, 'video_completion', co.video_completion,
    'modules', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', m.id, 'title', m.title, 'thumbnail_url', m.thumbnail_url,
        'unlock_at', app.module_unlock_at(e.enrolled_at, m.drip_days, m.drip_on, v_tz),
        'unlocked', app.module_unlock_at(e.enrolled_at, m.drip_days, m.drip_on, v_tz) <= now(),
        'lessons', coalesce((
          SELECT jsonb_agg(jsonb_build_object('id', l.id, 'title', l.title, 'thumbnail_url', l.thumbnail_url,
            'completed', EXISTS (SELECT 1 FROM public.lesson_progress p WHERE p.enrollment_id = e.id AND p.lesson_id = l.id),
            'open', app.student_lesson_open(e.id, l.id)) ORDER BY l.position, l.created_at)
          FROM public.course_lessons l WHERE l.module_id = m.id), '[]'::jsonb))
        ORDER BY m.position, m.created_at)
      FROM public.course_modules m WHERE m.course_id = co.id), '[]'::jsonb));
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.student_home(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'business_name', (SELECT name FROM public.sub_accounts WHERE id = p_sub_account_id),
    'branding', (SELECT a.branding FROM public.agencies a JOIN public.sub_accounts s ON s.agency_id = a.id WHERE s.id = p_sub_account_id),
    'student', (SELECT jsonb_build_object('first_name', first_name, 'email', email) FROM public.contacts WHERE id = p_contact_id AND sub_account_id = p_sub_account_id),
    'courses', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', co.id, 'status', co.status, 'title', co.title, 'description', co.description, 'cover_image_url', co.cover_image_url,
        'lessons', (SELECT count(*) FROM public.course_lessons l WHERE l.course_id = co.id),
        'completed', (SELECT count(*) FROM public.lesson_progress p WHERE p.enrollment_id = e.id),
        'next_lesson', (SELECT jsonb_build_object('id', l.id, 'title', l.title, 'thumbnail_url', l.thumbnail_url)
          FROM public.course_lessons l JOIN public.course_modules m ON m.id = l.module_id
          WHERE l.course_id = co.id
            AND NOT EXISTS (SELECT 1 FROM public.lesson_progress p WHERE p.enrollment_id = e.id AND p.lesson_id = l.id)
            AND app.student_lesson_open(e.id, l.id)
          ORDER BY m.position, m.created_at, l.position, l.created_at LIMIT 1))
        ORDER BY e.enrolled_at)
      FROM public.course_enrollments e JOIN public.courses co ON co.id = e.course_id
      WHERE e.contact_id = p_contact_id AND e.sub_account_id = p_sub_account_id AND e.status = 'active' AND app.course_visible(co.status, e.source)), '[]'::jsonb));
$$;
