-- Module thumbnails (docs/COURSES.md "Thumbnails"), Courses & Community Phase 3b.
--
-- app.student_course (latest: 0944) also returns each module's thumbnail_url (0947), shown as the module's header in
-- the portal. Replaced with the same signature, grants and body otherwise. Additive.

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
