-- Lesson videos pick up where the student left off (docs/COURSES.md "Picking up where they left off").
-- Rows are written only by the student portal through app.student_save_video_position (withService, after the signed
-- student session is checked). The team can read them. Positions change every few seconds while a video plays, so only
-- new and removed rows are audited (like webinar watch sessions).
ALTER TABLE public.lesson_video_positions ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.lesson_video_positions FROM anon, authenticated;--> statement-breakpoint
CREATE POLICY lesson_video_positions_select ON public.lesson_video_positions FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'courses'));--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.lesson_video_positions FOR EACH ROW EXECUTE FUNCTION app.audit_row();--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.lesson_video_positions FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();--> statement-breakpoint

-- Saves where the student is in a lesson's video. Only for a lesson they can open now. False when they can't.
CREATE FUNCTION app.student_save_video_position(p_sub_account_id uuid, p_contact_id uuid, p_lesson_id uuid, p_position integer, p_duration integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_enrollment uuid;
  v_agency uuid;
  v_duration integer := CASE WHEN p_duration BETWEEN 1 AND 86400 THEN p_duration END;
  v_position integer := least(greatest(coalesce(p_position, 0), 0), coalesce(v_duration, 86400));
BEGIN
  SELECT e.id, l.agency_id INTO v_enrollment, v_agency
  FROM public.course_lessons l
  JOIN public.courses co ON co.id = l.course_id AND co.status = 'published'
  JOIN public.course_enrollments e ON e.course_id = l.course_id AND e.contact_id = p_contact_id AND e.status = 'active'
  WHERE l.id = p_lesson_id AND l.sub_account_id = p_sub_account_id AND app.student_lesson_open(e.id, l.id);
  IF v_enrollment IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO public.lesson_video_positions (agency_id, sub_account_id, enrollment_id, lesson_id, position_seconds, duration_seconds)
  VALUES (v_agency, p_sub_account_id, v_enrollment, p_lesson_id, v_position, v_duration)
  ON CONFLICT (enrollment_id, lesson_id) DO UPDATE
    SET position_seconds = excluded.position_seconds, duration_seconds = coalesce(excluded.duration_seconds, public.lesson_video_positions.duration_seconds);
  RETURN true;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_save_video_position(uuid, uuid, uuid, integer, integer) FROM public, anon, authenticated;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_save_video_position(uuid, uuid, uuid, integer, integer) TO app_service;--> statement-breakpoint

-- Where the lesson's video picks up: the saved position, unless it's in the first 10 seconds or the last 15 (watched to
-- the end: start again from the beginning).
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
  JOIN public.courses co ON co.id = l.course_id AND co.status = 'published'
  JOIN public.course_enrollments e ON e.course_id = l.course_id AND e.contact_id = p_contact_id AND e.status = 'active'
  WHERE l.id = p_lesson_id AND l.sub_account_id = p_sub_account_id
    AND app.student_lesson_open(e.id, l.id);
$$;
