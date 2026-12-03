-- Lesson comments (docs/COURSES.md "Comments"). Students write through the portal's server functions; the team reads
-- with the courses module, replies as itself and removes comments with "Edit courses".
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.lesson_comments FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.lesson_comments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY lesson_comments_select ON public.lesson_comments FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'courses'));
--> statement-breakpoint
CREATE POLICY lesson_comments_insert ON public.lesson_comments FOR INSERT TO authenticated
  WITH CHECK (app.can(sub_account_id, 'courses.edit') AND author_user_id = auth.uid() AND author_contact_id IS NULL
    AND (parent_id IS NULL OR EXISTS (SELECT 1 FROM public.lesson_comments p WHERE p.id = lesson_comments.parent_id AND p.lesson_id = lesson_comments.lesson_id AND p.parent_id IS NULL)));
--> statement-breakpoint
CREATE POLICY lesson_comments_delete ON public.lesson_comments FOR DELETE TO authenticated
  USING (app.can(sub_account_id, 'courses.edit') OR author_user_id = auth.uid());
--> statement-breakpoint
REVOKE ALL ON public.lesson_comments FROM anon;
--> statement-breakpoint
REVOKE UPDATE ON public.lesson_comments FROM authenticated;
--> statement-breakpoint

-- The student's active enrolment when they can open the lesson (published course, unlocked module) and the course
-- takes comments; null otherwise.
CREATE FUNCTION app.student_comment_enrollment(p_sub_account_id uuid, p_contact_id uuid, p_lesson_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT e.id FROM public.course_lessons l
  JOIN public.course_modules m ON m.id = l.module_id
  JOIN public.courses co ON co.id = l.course_id AND co.status = 'published' AND co.comments_enabled
  JOIN public.course_enrollments e ON e.course_id = l.course_id AND e.contact_id = p_contact_id AND e.status = 'active'
  WHERE l.id = p_lesson_id AND l.sub_account_id = p_sub_account_id AND e.enrolled_at + make_interval(days => m.drip_days) <= now();
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_comment_enrollment(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint

-- A lesson's comments for a student: newest first (up to 100), each with its replies oldest first. Names as in the
-- community (first name and last initial; the team by name). Null when the student can't comment on the lesson.
CREATE FUNCTION app.student_lesson_comments(p_sub_account_id uuid, p_contact_id uuid, p_lesson_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN app.student_comment_enrollment(p_sub_account_id, p_contact_id, p_lesson_id) IS NULL THEN NULL ELSE coalesce((
    SELECT jsonb_agg(x.j ORDER BY x.created_at DESC) FROM (
      SELECT c.created_at, jsonb_build_object('id', c.id, 'body', c.body, 'created_at', c.created_at,
        'mine', coalesce(c.author_contact_id = p_contact_id, false), 'author', app.community_author(c.author_contact_id, c.author_user_id),
        'replies', coalesce((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'body', r.body, 'created_at', r.created_at,
            'mine', coalesce(r.author_contact_id = p_contact_id, false), 'author', app.community_author(r.author_contact_id, r.author_user_id)) ORDER BY r.created_at)
          FROM public.lesson_comments r WHERE r.parent_id = c.id), '[]'::jsonb)) AS j
      FROM public.lesson_comments c
      WHERE c.lesson_id = p_lesson_id AND c.sub_account_id = p_sub_account_id AND c.parent_id IS NULL
      ORDER BY c.created_at DESC LIMIT 100) x), '[]'::jsonb) END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_lesson_comments(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_lesson_comments(uuid, uuid, uuid) TO app_service;
--> statement-breakpoint

-- A student's comment or reply (to a top-level comment on the same lesson). Returns its id, or null when they can't
-- comment there. At most 30 comments a day per student.
CREATE FUNCTION app.student_add_lesson_comment(p_sub_account_id uuid, p_contact_id uuid, p_lesson_id uuid, p_parent_id uuid, p_body text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_body text := btrim(coalesce(p_body, '')); v_id uuid; v_agency uuid;
BEGIN
  IF app.student_comment_enrollment(p_sub_account_id, p_contact_id, p_lesson_id) IS NULL THEN RETURN NULL; END IF;
  IF char_length(v_body) NOT BETWEEN 1 AND 2000 THEN RAISE EXCEPTION 'comment length' USING ERRCODE = '22023'; END IF;
  IF p_parent_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.lesson_comments WHERE id = p_parent_id AND lesson_id = p_lesson_id AND parent_id IS NULL) THEN
    RETURN NULL;
  END IF;
  IF (SELECT count(*) FROM public.lesson_comments WHERE author_contact_id = p_contact_id AND created_at > now() - interval '1 day') >= 30 THEN
    RAISE EXCEPTION 'too many comments today' USING ERRCODE = '54000';
  END IF;
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account_id;
  INSERT INTO public.lesson_comments (agency_id, sub_account_id, lesson_id, parent_id, author_contact_id, body)
  VALUES (v_agency, p_sub_account_id, p_lesson_id, p_parent_id, p_contact_id, v_body) RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_add_lesson_comment(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_add_lesson_comment(uuid, uuid, uuid, uuid, text) TO app_service;
--> statement-breakpoint

-- Students delete their own comments (and the replies under them).
CREATE FUNCTION app.student_delete_lesson_comment(p_sub_account_id uuid, p_contact_id uuid, p_comment_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM public.lesson_comments WHERE id = p_comment_id AND sub_account_id = p_sub_account_id AND author_contact_id = p_contact_id;
  RETURN FOUND;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_delete_lesson_comment(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_delete_lesson_comment(uuid, uuid, uuid) TO app_service;
