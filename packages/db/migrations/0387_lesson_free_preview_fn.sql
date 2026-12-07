-- Free preview lessons (docs/COURSES.md "Free preview"). For a published course, the portal lists the lessons the team
-- marked as a free preview and opens one of them (video, text and files; never quizzes, assignments or progress) for
-- any contact of the account signed in to the portal, whether or not they have the course. Server only (the portal
-- calls it with withService after checking the signed student session). Null when the course isn't there or live.
CREATE FUNCTION app.student_course_preview(p_sub_account_id uuid, p_contact_id uuid, p_course_id uuid, p_lesson_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'lessons', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', l.id, 'title', l.title, 'module_title', m.title) ORDER BY m.position, l.position)
      FROM public.course_lessons l JOIN public.course_modules m ON m.id = l.module_id
      WHERE l.course_id = co.id AND l.free_preview), '[]'::jsonb),
    'lesson', (
      SELECT jsonb_build_object('id', l.id, 'title', l.title, 'video_url', l.video_url, 'body', l.body, 'attachments', l.attachments)
      FROM public.course_lessons l
      WHERE l.id = p_lesson_id AND l.course_id = co.id AND l.free_preview))
  FROM public.courses co
  WHERE co.id = p_course_id AND co.sub_account_id = p_sub_account_id AND co.status = 'published'
    AND EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = p_contact_id AND c.sub_account_id = p_sub_account_id);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_course_preview(uuid, uuid, uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_course_preview(uuid, uuid, uuid, uuid) TO app_service;
