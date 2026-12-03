-- Lesson quizzes (docs/COURSES.md). Attempts are written only by the student portal's server function, which grades
-- them; the team reads them with the courses module.
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.quiz_attempts FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.quiz_attempts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY quiz_attempts_select ON public.quiz_attempts FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'courses'));
--> statement-breakpoint
REVOKE ALL ON public.quiz_attempts FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON public.quiz_attempts FROM authenticated;
--> statement-breakpoint

-- The quiz as a student sees it: questions and options, never the answers, plus their best attempt.
CREATE FUNCTION app.student_quiz(p_quiz jsonb, p_enrollment_id uuid, p_lesson_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN p_quiz IS NULL OR jsonb_array_length(coalesce(p_quiz -> 'questions', '[]'::jsonb)) = 0 THEN NULL ELSE jsonb_build_object(
    'questions', (SELECT jsonb_agg(jsonb_build_object('id', q ->> 'id', 'prompt', q ->> 'prompt', 'options', q -> 'options',
                    'multi', jsonb_array_length(coalesce(q -> 'correct', '[]'::jsonb)) > 1) ORDER BY o)
                  FROM jsonb_array_elements(p_quiz -> 'questions') WITH ORDINALITY AS x(q, o)),
    'pass_percent', coalesce((p_quiz ->> 'passPercent')::int, 70),
    'required', coalesce((p_quiz ->> 'required')::boolean, false),
    'attempts', (SELECT count(*) FROM public.quiz_attempts a WHERE a.enrollment_id = p_enrollment_id AND a.lesson_id = p_lesson_id),
    'best', (SELECT jsonb_build_object('score', a.score, 'passed', a.passed) FROM public.quiz_attempts a
             WHERE a.enrollment_id = p_enrollment_id AND a.lesson_id = p_lesson_id ORDER BY a.passed DESC, a.score DESC, a.created_at LIMIT 1))
  END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_quiz(jsonb, uuid, uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.student_lesson(p_sub_account_id uuid, p_contact_id uuid, p_lesson_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', l.id, 'course_id', l.course_id, 'title', l.title, 'video_url', l.video_url, 'body', l.body, 'attachments', l.attachments,
    'completed', EXISTS (SELECT 1 FROM public.lesson_progress p WHERE p.enrollment_id = e.id AND p.lesson_id = l.id),
    'quiz', app.student_quiz(l.quiz, e.id, l.id))
  FROM public.course_lessons l
  JOIN public.course_modules m ON m.id = l.module_id
  JOIN public.courses co ON co.id = l.course_id AND co.status = 'published'
  JOIN public.course_enrollments e ON e.course_id = l.course_id AND e.contact_id = p_contact_id AND e.status = 'active'
  WHERE l.id = p_lesson_id AND l.sub_account_id = p_sub_account_id
    AND e.enrolled_at + make_interval(days => m.drip_days) <= now();
$$;
--> statement-breakpoint

-- A lesson with a required quiz is completed by passing it, not by the "Mark as complete" button.
CREATE OR REPLACE FUNCTION app.student_set_progress(p_sub_account_id uuid, p_contact_id uuid, p_lesson_id uuid, p_done boolean) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; v_quiz jsonb;
BEGIN
  SELECT en.*, l.quiz AS lesson_quiz INTO e FROM public.course_lessons l
  JOIN public.course_modules m ON m.id = l.module_id
  JOIN public.course_enrollments en ON en.course_id = l.course_id AND en.contact_id = p_contact_id AND en.status = 'active'
  WHERE l.id = p_lesson_id AND l.sub_account_id = p_sub_account_id AND en.enrolled_at + make_interval(days => m.drip_days) <= now();
  IF NOT FOUND THEN RETURN false; END IF;
  v_quiz := e.lesson_quiz;
  IF p_done THEN
    IF coalesce((v_quiz ->> 'required')::boolean, false) AND jsonb_array_length(coalesce(v_quiz -> 'questions', '[]'::jsonb)) > 0
      AND NOT EXISTS (SELECT 1 FROM public.quiz_attempts a WHERE a.enrollment_id = e.id AND a.lesson_id = p_lesson_id AND a.passed) THEN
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

-- Grades a submission: a question is right when the chosen options are exactly the correct ones. Passing completes
-- the lesson. Returns { score, passed, wrong: [question ids] } (never the right answers), or null when the student
-- can't open the lesson or it has no quiz. At most 20 attempts per lesson a day.
CREATE FUNCTION app.student_submit_quiz(p_sub_account_id uuid, p_contact_id uuid, p_lesson_id uuid, p_answers jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; v_quiz jsonb; v_total int; v_right int := 0; v_wrong text[] := '{}'; v_score int; v_pass int; v_passed boolean;
  q jsonb; v_chosen int[]; v_correct int[]; v_clean jsonb := '{}'::jsonb;
BEGIN
  SELECT en.*, l.quiz AS lesson_quiz INTO e FROM public.course_lessons l
  JOIN public.course_modules m ON m.id = l.module_id
  JOIN public.courses co ON co.id = l.course_id AND co.status = 'published'
  JOIN public.course_enrollments en ON en.course_id = l.course_id AND en.contact_id = p_contact_id AND en.status = 'active'
  WHERE l.id = p_lesson_id AND l.sub_account_id = p_sub_account_id AND en.enrolled_at + make_interval(days => m.drip_days) <= now();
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
REVOKE ALL ON FUNCTION app.student_submit_quiz(uuid, uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_submit_quiz(uuid, uuid, uuid, jsonb) TO app_service;
