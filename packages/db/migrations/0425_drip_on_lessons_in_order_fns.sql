-- Drip on a date and lessons in order (docs/COURSES.md "Drip"). A module opens on its date (midnight in the account's
-- time zone) when it has one, else that many days after enrolling. In a course with "lessons in order", a lesson
-- opens once every lesson before it (modules, then lessons, in their order) is complete. Every student function that
-- opened a lesson by drip days now asks app.student_lesson_open, so the portal, progress, quizzes, assignments and
-- comments all follow the same rule.
CREATE FUNCTION app.module_unlock_at(p_enrolled_at timestamptz, p_drip_days integer, p_drip_on date, p_timezone text) RETURNS timestamptz
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN p_drip_on IS NOT NULL THEN p_drip_on::timestamp AT TIME ZONE coalesce(p_timezone, 'Asia/Kolkata')
    ELSE p_enrolled_at + make_interval(days => p_drip_days) END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.module_unlock_at(timestamptz, integer, date, text) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.module_unlock_at(timestamptz, integer, date, text) TO authenticated, app_service;
--> statement-breakpoint
CREATE FUNCTION app.student_lesson_open(p_enrollment_id uuid, p_lesson_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((
    SELECT app.module_unlock_at(e.enrolled_at, m.drip_days, m.drip_on, s.timezone) <= now()
      AND (NOT co.lessons_in_order OR NOT EXISTS (
        SELECT 1 FROM public.course_lessons pl JOIN public.course_modules pm ON pm.id = pl.module_id
        WHERE pl.course_id = l.course_id
          AND (pm.position, pm.created_at, pl.position, pl.created_at) < (m.position, m.created_at, l.position, l.created_at)
          AND NOT EXISTS (SELECT 1 FROM public.lesson_progress p WHERE p.enrollment_id = e.id AND p.lesson_id = pl.id)))
    FROM public.course_enrollments e
    JOIN public.course_lessons l ON l.id = p_lesson_id AND l.course_id = e.course_id
    JOIN public.course_modules m ON m.id = l.module_id
    JOIN public.courses co ON co.id = l.course_id
    JOIN public.sub_accounts s ON s.id = e.sub_account_id
    WHERE e.id = p_enrollment_id), false);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_lesson_open(uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_lesson_open(uuid, uuid) TO app_service;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.student_course(p_sub_account_id uuid, p_contact_id uuid, p_course_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; co record; v_tz text;
BEGIN
  SELECT en.* INTO e FROM public.course_enrollments en
  WHERE en.course_id = p_course_id AND en.contact_id = p_contact_id AND en.sub_account_id = p_sub_account_id AND en.status = 'active';
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO co FROM public.courses WHERE id = p_course_id AND status = 'published';
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT timezone INTO v_tz FROM public.sub_accounts WHERE id = p_sub_account_id;
  UPDATE public.course_enrollments SET last_seen_at = now() WHERE id = e.id;
  RETURN jsonb_build_object(
    'id', co.id, 'title', co.title, 'description', co.description, 'enrolled_at', e.enrolled_at, 'lessons_in_order', co.lessons_in_order,
    'modules', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', m.id, 'title', m.title,
        'unlock_at', app.module_unlock_at(e.enrolled_at, m.drip_days, m.drip_on, v_tz),
        'unlocked', app.module_unlock_at(e.enrolled_at, m.drip_days, m.drip_on, v_tz) <= now(),
        'lessons', coalesce((
          SELECT jsonb_agg(jsonb_build_object('id', l.id, 'title', l.title,
            'completed', EXISTS (SELECT 1 FROM public.lesson_progress p WHERE p.enrollment_id = e.id AND p.lesson_id = l.id),
            'open', app.student_lesson_open(e.id, l.id)) ORDER BY l.position, l.created_at)
          FROM public.course_lessons l WHERE l.module_id = m.id), '[]'::jsonb))
        ORDER BY m.position, m.created_at)
      FROM public.course_modules m WHERE m.course_id = co.id), '[]'::jsonb));
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.student_lesson(p_sub_account_id uuid, p_contact_id uuid, p_lesson_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', l.id, 'course_id', l.course_id, 'title', l.title, 'video_url', l.video_url, 'body', l.body, 'attachments', l.attachments,
    'completed', EXISTS (SELECT 1 FROM public.lesson_progress p WHERE p.enrollment_id = e.id AND p.lesson_id = l.id),
    'quiz', app.student_quiz(l.quiz, e.id, l.id),
    'assignment', app.student_assignment(l.assignment, e.id, l.id))
  FROM public.course_lessons l
  JOIN public.course_modules m ON m.id = l.module_id
  JOIN public.courses co ON co.id = l.course_id AND co.status = 'published'
  JOIN public.course_enrollments e ON e.course_id = l.course_id AND e.contact_id = p_contact_id AND e.status = 'active'
  WHERE l.id = p_lesson_id AND l.sub_account_id = p_sub_account_id
    AND app.student_lesson_open(e.id, l.id);
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.student_set_progress(p_sub_account_id uuid, p_contact_id uuid, p_lesson_id uuid, p_done boolean) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; v_quiz jsonb; v_assignment jsonb;
BEGIN
  SELECT en.*, l.quiz AS lesson_quiz, l.assignment AS lesson_assignment INTO e FROM public.course_lessons l
  JOIN public.course_modules m ON m.id = l.module_id
  JOIN public.course_enrollments en ON en.course_id = l.course_id AND en.contact_id = p_contact_id AND en.status = 'active'
  WHERE l.id = p_lesson_id AND l.sub_account_id = p_sub_account_id AND app.student_lesson_open(en.id, l.id);
  IF NOT FOUND THEN RETURN false; END IF;
  v_quiz := e.lesson_quiz;
  v_assignment := e.lesson_assignment;
  IF p_done THEN
    IF coalesce((v_quiz ->> 'required')::boolean, false) AND jsonb_array_length(coalesce(v_quiz -> 'questions', '[]'::jsonb)) > 0
      AND NOT EXISTS (SELECT 1 FROM public.quiz_attempts a WHERE a.enrollment_id = e.id AND a.lesson_id = p_lesson_id AND a.passed) THEN
      RETURN false;
    END IF;
    IF coalesce((v_assignment ->> 'required')::boolean, false) AND btrim(coalesce(v_assignment ->> 'prompt', '')) <> ''
      AND NOT EXISTS (SELECT 1 FROM public.assignment_submissions s WHERE s.enrollment_id = e.id AND s.lesson_id = p_lesson_id AND s.status = 'approved') THEN
      RETURN false;
    END IF;
    INSERT INTO public.lesson_progress (agency_id, sub_account_id, enrollment_id, lesson_id) VALUES (e.agency_id, e.sub_account_id, e.id, p_lesson_id)
    ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.lesson_progress WHERE enrollment_id = e.id AND lesson_id = p_lesson_id;
  END IF;
  RETURN true;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.student_submit_quiz(p_sub_account_id uuid, p_contact_id uuid, p_lesson_id uuid, p_answers jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; v_quiz jsonb; v_total int; v_right int := 0; v_wrong text[] := '{}'; v_score int; v_pass int; v_passed boolean;
  q jsonb; v_chosen int[]; v_correct int[]; v_clean jsonb := '{}'::jsonb;
BEGIN
  SELECT en.*, l.quiz AS lesson_quiz INTO e FROM public.course_lessons l
  JOIN public.course_modules m ON m.id = l.module_id
  JOIN public.courses co ON co.id = l.course_id AND co.status = 'published'
  JOIN public.course_enrollments en ON en.course_id = l.course_id AND en.contact_id = p_contact_id AND en.status = 'active'
  WHERE l.id = p_lesson_id AND l.sub_account_id = p_sub_account_id AND app.student_lesson_open(en.id, l.id);
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_quiz := e.lesson_quiz;
  v_total := jsonb_array_length(coalesce(v_quiz -> 'questions', '[]'::jsonb));
  IF v_total = 0 THEN RETURN NULL; END IF;
  IF (SELECT count(*) FROM public.quiz_attempts a WHERE a.enrollment_id = e.id AND a.lesson_id = p_lesson_id AND a.created_at > now() - interval '1 day') >= 20 THEN
    RAISE EXCEPTION 'too many attempts today' USING ERRCODE = '54000';
  END IF;
  FOR q IN SELECT x FROM jsonb_array_elements(v_quiz -> 'questions') x LOOP
    v_chosen := coalesce(array(SELECT DISTINCT (c #>> '{}')::int FROM jsonb_array_elements(
                  CASE WHEN jsonb_typeof(p_answers -> (q ->> 'id')) = 'array' THEN p_answers -> (q ->> 'id') ELSE '[]'::jsonb END) c
                  WHERE jsonb_typeof(c) = 'number' AND (c #>> '{}')::numeric BETWEEN 0 AND 49 AND (c #>> '{}')::numeric = trunc((c #>> '{}')::numeric) ORDER BY 1), '{}');
    v_correct := coalesce(array(SELECT DISTINCT (c #>> '{}')::int FROM jsonb_array_elements(coalesce(q -> 'correct', '[]'::jsonb)) c ORDER BY 1), '{}');
    v_clean := v_clean || jsonb_build_object(q ->> 'id', to_jsonb(v_chosen));
    IF v_chosen = v_correct AND cardinality(v_correct) > 0 THEN v_right := v_right + 1; ELSE v_wrong := v_wrong || (q ->> 'id'); END IF;
  END LOOP;
  v_score := round(100.0 * v_right / v_total);
  v_pass := least(100, greatest(0, coalesce((v_quiz ->> 'passPercent')::int, 70)));
  v_passed := v_score >= v_pass;
  INSERT INTO public.quiz_attempts (agency_id, sub_account_id, enrollment_id, lesson_id, score, passed, answers)
  VALUES (e.agency_id, e.sub_account_id, e.id, p_lesson_id, v_score, v_passed, v_clean);
  IF v_passed THEN
    INSERT INTO public.lesson_progress (agency_id, sub_account_id, enrollment_id, lesson_id) VALUES (e.agency_id, e.sub_account_id, e.id, p_lesson_id)
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN jsonb_build_object('score', v_score, 'passed', v_passed, 'pass_percent', v_pass, 'wrong', to_jsonb(v_wrong));
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.student_comment_enrollment(p_sub_account_id uuid, p_contact_id uuid, p_lesson_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT e.id FROM public.course_lessons l
  JOIN public.course_modules m ON m.id = l.module_id
  JOIN public.courses co ON co.id = l.course_id AND co.status = 'published' AND co.comments_enabled
  JOIN public.course_enrollments e ON e.course_id = l.course_id AND e.contact_id = p_contact_id AND e.status = 'active'
  WHERE l.id = p_lesson_id AND l.sub_account_id = p_sub_account_id AND app.student_lesson_open(e.id, l.id);
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.student_submit_assignment(p_sub_account_id uuid, p_contact_id uuid, p_lesson_id uuid, p_answer text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; s record; v_answer text := btrim(coalesce(p_answer, ''));
BEGIN
  SELECT en.*, l.assignment AS lesson_assignment INTO e FROM public.course_lessons l
  JOIN public.course_modules m ON m.id = l.module_id
  JOIN public.courses co ON co.id = l.course_id AND co.status = 'published'
  JOIN public.course_enrollments en ON en.course_id = l.course_id AND en.contact_id = p_contact_id AND en.status = 'active'
  WHERE l.id = p_lesson_id AND l.sub_account_id = p_sub_account_id AND app.student_lesson_open(en.id, l.id);
  IF NOT FOUND OR btrim(coalesce(e.lesson_assignment ->> 'prompt', '')) = '' THEN RETURN NULL; END IF;
  IF char_length(v_answer) NOT BETWEEN 1 AND 10000 THEN
    RAISE EXCEPTION 'Write an answer of up to 10,000 characters' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO s FROM public.assignment_submissions WHERE enrollment_id = e.id AND lesson_id = p_lesson_id FOR UPDATE;
  IF FOUND THEN
    IF s.status = 'approved' THEN RAISE EXCEPTION 'already approved' USING ERRCODE = '55000'; END IF;
    IF s.status = 'submitted' THEN RAISE EXCEPTION 'waiting for review' USING ERRCODE = '55006'; END IF;
    UPDATE public.assignment_submissions SET answer = v_answer, status = 'submitted', submitted_at = now() WHERE id = s.id;
  ELSE
    INSERT INTO public.assignment_submissions (agency_id, sub_account_id, enrollment_id, lesson_id, answer)
    VALUES (e.agency_id, e.sub_account_id, e.id, p_lesson_id, v_answer);
  END IF;
  RETURN 'submitted';
END; $$;

