-- Draft courses in the team's own portal (C&C Phase 1c; docs/COURSES.md "Team in the portal").
--
-- The team's enrollments (source 'team', 0926) already cover draft courses; until now every portal read hid drafts. A
-- draft now opens for a team enrollment only, so the team can check a course before launch. Students never see a
-- draft. Additive: the functions below are replaced with the same signatures and grants; each takes app.course_visible
-- instead of "status = 'published'", and student_home, student_space and student_course also return the course's status
-- (the portal shows a "Draft" badge). Team enrollments still start no automations and count in no reports (0926).

CREATE FUNCTION app.course_visible(p_status text, p_source text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT p_status = 'published' OR (p_status = 'draft' AND p_source = 'team');
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.course_visible(text, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.course_visible(text, text) TO app_service;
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
        'completed', (SELECT count(*) FROM public.lesson_progress p WHERE p.enrollment_id = e.id))
        ORDER BY e.enrolled_at)
      FROM public.course_enrollments e JOIN public.courses co ON co.id = e.course_id
      WHERE e.contact_id = p_contact_id AND e.sub_account_id = p_sub_account_id AND e.status = 'active' AND app.course_visible(co.status, e.source)), '[]'::jsonb));
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.student_space(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'general', (SELECT jsonb_build_object('id', cm.id, 'name', cm.name, 'description', cm.description,
        'access', app.community_is_member(p_sub_account_id, p_contact_id, cm.id), 'members', app.community_member_count(cm.id))
      FROM public.communities cm WHERE cm.sub_account_id = p_sub_account_id AND cm.kind = 'general' AND cm.status = 'published'),
    'groups', coalesce((SELECT jsonb_agg(g.j ORDER BY g.position, g.created_at) FROM (
      SELECT cm.position, cm.created_at, jsonb_build_object('id', cm.id, 'name', cm.name, 'description', cm.description,
        'cover_image_url', cm.cover_image_url, 'course_id', cm.course_id, 'members', app.community_member_count(cm.id),
        'access', app.community_is_member(p_sub_account_id, p_contact_id, cm.id),
        'offers', CASE WHEN app.community_is_member(p_sub_account_id, p_contact_id, cm.id) THEN '[]'::jsonb
                       ELSE app.access_offers(p_sub_account_id, cm.course_id, cm.id) END) AS j
      FROM public.communities cm
      WHERE cm.sub_account_id = p_sub_account_id AND cm.kind = 'group' AND cm.status = 'published'
        -- A course's group shows once the course is published.
        AND (cm.course_id IS NULL OR EXISTS (SELECT 1 FROM public.courses gc WHERE gc.id = cm.course_id AND gc.status = 'published'))) g), '[]'::jsonb),
    'courses', coalesce((SELECT jsonb_agg(c.j ORDER BY c.has DESC, c.created_at) FROM (
      SELECT (e.id IS NOT NULL) AS has, co.created_at, jsonb_build_object('id', co.id, 'status', co.status, 'title', co.title, 'description', co.description,
        'cover_image_url', co.cover_image_url, 'access', e.id IS NOT NULL,
        'group_id', (SELECT id FROM public.communities g WHERE g.course_id = co.id AND g.status = 'published'),
        'lessons', (SELECT count(*) FROM public.course_lessons l WHERE l.course_id = co.id),
        'completed', CASE WHEN e.id IS NULL THEN 0 ELSE (SELECT count(*) FROM public.lesson_progress p WHERE p.enrollment_id = e.id) END,
        'offers', CASE WHEN e.id IS NULL THEN app.access_offers(p_sub_account_id, co.id, NULL) ELSE '[]'::jsonb END) AS j
      FROM public.courses co
      LEFT JOIN public.course_enrollments e ON e.course_id = co.id AND e.contact_id = p_contact_id AND e.status = 'active'
      WHERE co.sub_account_id = p_sub_account_id AND app.course_visible(co.status, e.source)) c), '[]'::jsonb));
$$;
--> statement-breakpoint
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
        'id', m.id, 'title', m.title,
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
CREATE OR REPLACE FUNCTION app.student_lesson(p_sub_account_id uuid, p_contact_id uuid, p_lesson_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', l.id, 'course_id', l.course_id, 'title', l.title, 'video_url', l.video_url, 'body', l.body, 'attachments', l.attachments,
    'completed', EXISTS (SELECT 1 FROM public.lesson_progress p WHERE p.enrollment_id = e.id AND p.lesson_id = l.id),
    'quiz', app.student_quiz(l.quiz, e.id, l.id),
    'assignment', app.student_assignment(l.assignment, e.id, l.id),
    'resume_at', coalesce((SELECT v.position_seconds FROM public.lesson_video_positions v
      WHERE v.enrollment_id = e.id AND v.lesson_id = l.id AND v.position_seconds >= 10
        AND (v.duration_seconds IS NULL OR v.position_seconds < v.duration_seconds - 15)), 0))
  FROM public.course_lessons l
  JOIN public.course_modules m ON m.id = l.module_id
  JOIN public.courses co ON co.id = l.course_id
  JOIN public.course_enrollments e ON e.course_id = l.course_id AND e.contact_id = p_contact_id AND e.status = 'active'
  WHERE l.id = p_lesson_id AND l.sub_account_id = p_sub_account_id AND app.course_visible(co.status, e.source)
    AND app.student_lesson_open(e.id, l.id);
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.student_save_video_position(p_sub_account_id uuid, p_contact_id uuid, p_lesson_id uuid, p_position integer, p_duration integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_enrollment uuid;
  v_agency uuid;
  v_duration integer := CASE WHEN p_duration BETWEEN 1 AND 86400 THEN p_duration END;
  v_position integer := least(greatest(coalesce(p_position, 0), 0), coalesce(v_duration, 86400));
BEGIN
  SELECT e.id, l.agency_id INTO v_enrollment, v_agency
  FROM public.course_lessons l
  JOIN public.courses co ON co.id = l.course_id
  JOIN public.course_enrollments e ON e.course_id = l.course_id AND e.contact_id = p_contact_id AND e.status = 'active'
  WHERE l.id = p_lesson_id AND l.sub_account_id = p_sub_account_id AND app.course_visible(co.status, e.source) AND app.student_lesson_open(e.id, l.id);
  IF v_enrollment IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO public.lesson_video_positions (agency_id, sub_account_id, enrollment_id, lesson_id, position_seconds, duration_seconds)
  VALUES (v_agency, p_sub_account_id, v_enrollment, p_lesson_id, v_position, v_duration)
  ON CONFLICT (enrollment_id, lesson_id) DO UPDATE
    SET position_seconds = excluded.position_seconds, duration_seconds = coalesce(excluded.duration_seconds, public.lesson_video_positions.duration_seconds);
  RETURN true;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.student_submit_quiz(p_sub_account_id uuid, p_contact_id uuid, p_lesson_id uuid, p_answers jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; v_quiz jsonb; v_total int; v_right int := 0; v_wrong text[] := '{}'; v_score int; v_pass int; v_passed boolean;
  q jsonb; v_chosen int[]; v_correct int[]; v_clean jsonb := '{}'::jsonb;
BEGIN
  SELECT en.*, l.quiz AS lesson_quiz INTO e FROM public.course_lessons l
  JOIN public.course_modules m ON m.id = l.module_id
  JOIN public.courses co ON co.id = l.course_id
  JOIN public.course_enrollments en ON en.course_id = l.course_id AND en.contact_id = p_contact_id AND en.status = 'active'
  WHERE l.id = p_lesson_id AND l.sub_account_id = p_sub_account_id AND app.course_visible(co.status, en.source) AND app.student_lesson_open(en.id, l.id);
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
CREATE OR REPLACE FUNCTION app.student_submit_assignment(p_sub_account_id uuid, p_contact_id uuid, p_lesson_id uuid, p_answer text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; s record; v_answer text := btrim(coalesce(p_answer, ''));
BEGIN
  SELECT en.*, l.assignment AS lesson_assignment INTO e FROM public.course_lessons l
  JOIN public.course_modules m ON m.id = l.module_id
  JOIN public.courses co ON co.id = l.course_id
  JOIN public.course_enrollments en ON en.course_id = l.course_id AND en.contact_id = p_contact_id AND en.status = 'active'
  WHERE l.id = p_lesson_id AND l.sub_account_id = p_sub_account_id AND app.course_visible(co.status, en.source) AND app.student_lesson_open(en.id, l.id);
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
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.student_comment_enrollment(p_sub_account_id uuid, p_contact_id uuid, p_lesson_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT e.id FROM public.course_lessons l
  JOIN public.course_modules m ON m.id = l.module_id
  JOIN public.courses co ON co.id = l.course_id AND co.comments_enabled
  JOIN public.course_enrollments e ON e.course_id = l.course_id AND e.contact_id = p_contact_id AND e.status = 'active'
  WHERE l.id = p_lesson_id AND l.sub_account_id = p_sub_account_id AND app.course_visible(co.status, e.source) AND app.student_lesson_open(e.id, l.id);
$$;
