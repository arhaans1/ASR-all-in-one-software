-- Course assignments (docs/COURSES.md "Assignments"). Answers are written only by the student portal's server function;
-- the team (courses module) reads them and, with "Edit courses", changes only the review: status and feedback.
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.assignment_submissions FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.assignment_submissions FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
ALTER TABLE public.assignment_submissions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY assignment_submissions_select ON public.assignment_submissions FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'courses'));
--> statement-breakpoint
CREATE POLICY assignment_submissions_update ON public.assignment_submissions FOR UPDATE TO authenticated
  USING (app.can(sub_account_id, 'courses.edit')) WITH CHECK (app.can(sub_account_id, 'courses.edit'));
--> statement-breakpoint
REVOKE ALL ON public.assignment_submissions FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON public.assignment_submissions FROM authenticated;
--> statement-breakpoint
GRANT UPDATE (status, feedback) ON public.assignment_submissions TO authenticated;
--> statement-breakpoint

-- A review by the team records who and when; it can only approve or ask for changes. Approving completes the lesson.
CREATE FUNCTION app.assignment_review_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.feedback IS DISTINCT FROM OLD.feedback) THEN
    IF NEW.status NOT IN ('approved', 'changes') THEN
      RAISE EXCEPTION 'A review approves the answer or asks for changes' USING ERRCODE = '23514';
    END IF;
    NEW.reviewed_at := now();
    NEW.reviewed_by := auth.uid();
  END IF;
  IF NEW.status = 'approved' AND OLD.status <> 'approved' THEN
    INSERT INTO public.lesson_progress (agency_id, sub_account_id, enrollment_id, lesson_id)
    SELECT e.agency_id, e.sub_account_id, e.id, NEW.lesson_id FROM public.course_enrollments e WHERE e.id = NEW.enrollment_id AND e.status = 'active'
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.assignment_review_guard() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER assignment_review_guard BEFORE UPDATE ON public.assignment_submissions FOR EACH ROW EXECUTE FUNCTION app.assignment_review_guard();
--> statement-breakpoint

-- The assignment as a student sees it, with their answer and the team's review.
CREATE FUNCTION app.student_assignment(p_assignment jsonb, p_enrollment_id uuid, p_lesson_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN btrim(coalesce(p_assignment ->> 'prompt', '')) = '' THEN NULL ELSE jsonb_build_object(
    'prompt', p_assignment ->> 'prompt',
    'required', coalesce((p_assignment ->> 'required')::boolean, false),
    'submission', (SELECT jsonb_build_object('answer', s.answer, 'status', s.status, 'feedback', s.feedback,
                     'submitted_at', s.submitted_at, 'reviewed_at', s.reviewed_at)
                   FROM public.assignment_submissions s WHERE s.enrollment_id = p_enrollment_id AND s.lesson_id = p_lesson_id))
  END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_assignment(jsonb, uuid, uuid) FROM PUBLIC, anon, authenticated;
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
    AND e.enrolled_at + make_interval(days => m.drip_days) <= now();
$$;
--> statement-breakpoint

-- A lesson with a required quiz is completed by passing it, and one with a required assignment by the team approving
-- the answer, not by the "Mark as complete" button.
CREATE OR REPLACE FUNCTION app.student_set_progress(p_sub_account_id uuid, p_contact_id uuid, p_lesson_id uuid, p_done boolean) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; v_quiz jsonb; v_assignment jsonb;
BEGIN
  SELECT en.*, l.quiz AS lesson_quiz, l.assignment AS lesson_assignment INTO e FROM public.course_lessons l
  JOIN public.course_modules m ON m.id = l.module_id
  JOIN public.course_enrollments en ON en.course_id = l.course_id AND en.contact_id = p_contact_id AND en.status = 'active'
  WHERE l.id = p_lesson_id AND l.sub_account_id = p_sub_account_id AND en.enrolled_at + make_interval(days => m.drip_days) <= now();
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

-- Hands in the student's answer. It can be handed in again only after the team asks for changes (back to "waiting for
-- review"; the last feedback stays for context), which also keeps students from rewriting it endlessly. Returns
-- 'submitted', or null when the student can't open the lesson or it has no assignment.
CREATE FUNCTION app.student_submit_assignment(p_sub_account_id uuid, p_contact_id uuid, p_lesson_id uuid, p_answer text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; s record; v_answer text := btrim(coalesce(p_answer, ''));
BEGIN
  SELECT en.*, l.assignment AS lesson_assignment INTO e FROM public.course_lessons l
  JOIN public.course_modules m ON m.id = l.module_id
  JOIN public.courses co ON co.id = l.course_id AND co.status = 'published'
  JOIN public.course_enrollments en ON en.course_id = l.course_id AND en.contact_id = p_contact_id AND en.status = 'active'
  WHERE l.id = p_lesson_id AND l.sub_account_id = p_sub_account_id AND en.enrolled_at + make_interval(days => m.drip_days) <= now();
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
REVOKE ALL ON FUNCTION app.student_submit_assignment(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_submit_assignment(uuid, uuid, uuid, text) TO app_service;
--> statement-breakpoint

-- The bell (docs/COMMUNITY.md "Notifications") also tells students when the team reviewed their assignment. Same
-- signature and return type as 0196, so grants stay.
CREATE OR REPLACE FUNCTION app.student_notifications(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH seen AS (
    SELECT notifications_seen_at AS at FROM public.member_profiles WHERE contact_id = p_contact_id AND sub_account_id = p_sub_account_id
  ), me AS (
    -- "@" and the member's community name (first name and last initial), as a case-insensitive whole-word pattern.
    SELECT '(^|[^[:alnum:]_])@' || regexp_replace(n.name, '([.^$*+?()\[\]{}|\\-])', '\\\1', 'g') || '($|[^[:alnum:]_])' AS pattern
    FROM (SELECT app.community_author(p_contact_id, NULL) ->> 'name' AS name) n
    WHERE char_length(n.name) >= 2 AND n.name <> 'Member'
  ), items AS (
    -- Someone commented on the member's post.
    SELECT c.created_at, jsonb_build_object('kind', 'comment', 'id', c.id, 'created_at', c.created_at,
      'by', app.community_author(c.author_contact_id, c.author_user_id) ->> 'name', 'title', coalesce(p.title, left(p.body, 80)),
      'text', left(c.body, 140), 'community_id', p.community_id, 'post_id', p.id) AS j
    FROM public.community_posts p JOIN public.community_comments c ON c.post_id = p.id
    WHERE p.sub_account_id = p_sub_account_id AND p.author_contact_id = p_contact_id
      AND c.author_contact_id IS DISTINCT FROM p_contact_id AND c.created_at > now() - interval '30 days'
      AND app.community_is_member(p_sub_account_id, p_contact_id, p.community_id)
    UNION ALL
    -- Someone replied under the member's question on a lesson.
    SELECT r.created_at, jsonb_build_object('kind', 'lesson_reply', 'id', r.id, 'created_at', r.created_at,
      'by', app.community_author(r.author_contact_id, r.author_user_id) ->> 'name', 'title', l.title,
      'text', left(r.body, 140), 'course_id', l.course_id, 'lesson_id', l.id)
    FROM public.lesson_comments q JOIN public.lesson_comments r ON r.parent_id = q.id
    JOIN public.course_lessons l ON l.id = q.lesson_id
    WHERE q.sub_account_id = p_sub_account_id AND q.author_contact_id = p_contact_id
      AND r.author_contact_id IS DISTINCT FROM p_contact_id AND r.created_at > now() - interval '30 days'
      AND app.student_comment_enrollment(p_sub_account_id, p_contact_id, l.id) IS NOT NULL
    UNION ALL
    -- The team posted in a space the member is in.
    SELECT p.created_at, jsonb_build_object('kind', 'team_post', 'id', p.id, 'created_at', p.created_at,
      'by', app.community_author(NULL, p.author_user_id) ->> 'name', 'title', coalesce(p.title, left(p.body, 80)),
      'text', left(p.body, 140), 'community_id', p.community_id, 'post_id', p.id, 'space', cm.name)
    FROM public.community_posts p JOIN public.communities cm ON cm.id = p.community_id AND cm.status = 'published'
    WHERE p.sub_account_id = p_sub_account_id AND p.author_user_id IS NOT NULL AND p.created_at > now() - interval '30 days'
      AND app.community_is_member(p_sub_account_id, p_contact_id, p.community_id)
    UNION ALL
    -- Someone mentioned the member in a post or a comment (not on the member's own posts: those come as "comment").
    SELECT x.created_at, jsonb_build_object('kind', 'mention', 'id', x.id, 'created_at', x.created_at,
      'by', app.community_author(x.author_contact_id, x.author_user_id) ->> 'name', 'title', coalesce(p.title, left(p.body, 80)),
      'text', left(x.body, 140), 'community_id', p.community_id, 'post_id', p.id)
    FROM me, (
      SELECT p2.id, p2.id AS post_id, p2.body, p2.created_at, p2.author_contact_id, p2.author_user_id FROM public.community_posts p2
      WHERE p2.sub_account_id = p_sub_account_id AND p2.created_at > now() - interval '30 days'
      UNION ALL
      SELECT c2.id, c2.post_id, c2.body, c2.created_at, c2.author_contact_id, c2.author_user_id FROM public.community_comments c2
      WHERE c2.sub_account_id = p_sub_account_id AND c2.created_at > now() - interval '30 days'
    ) x
    JOIN public.community_posts p ON p.id = x.post_id
    WHERE x.author_contact_id IS DISTINCT FROM p_contact_id AND x.body ~* me.pattern
      AND NOT (x.id <> p.id AND p.author_contact_id IS NOT DISTINCT FROM p_contact_id)
      AND NOT (x.id = p.id AND p.author_user_id IS NOT NULL)
      AND app.community_is_member(p_sub_account_id, p_contact_id, p.community_id)
    UNION ALL
    -- A new event (still to come) in a space the member is in.
    SELECT ev.created_at, jsonb_build_object('kind', 'event', 'id', ev.id, 'created_at', ev.created_at, 'title', ev.title,
      'starts_at', ev.starts_at, 'space', cm.name)
    FROM public.community_events ev JOIN public.communities cm ON cm.id = ev.community_id AND cm.status = 'published'
    WHERE ev.sub_account_id = p_sub_account_id AND ev.created_at > now() - interval '30 days'
      AND ev.starts_at + make_interval(mins => ev.duration_minutes) > now()
      AND app.community_is_member(p_sub_account_id, p_contact_id, cm.id)
    UNION ALL
    -- The team reviewed the member's assignment (approved, or asked for changes).
    SELECT s.reviewed_at, jsonb_build_object('kind', 'assignment', 'id', s.id, 'created_at', s.reviewed_at, 'status', s.status,
      'title', l.title, 'text', left(coalesce(s.feedback, ''), 140), 'course_id', l.course_id, 'lesson_id', l.id)
    FROM public.assignment_submissions s
    JOIN public.course_enrollments e ON e.id = s.enrollment_id AND e.contact_id = p_contact_id AND e.status = 'active'
    JOIN public.course_lessons l ON l.id = s.lesson_id
    JOIN public.courses co ON co.id = l.course_id AND co.status = 'published'
    WHERE s.sub_account_id = p_sub_account_id AND s.status IN ('approved', 'changes')
      AND s.reviewed_at > now() - interval '30 days'
  )
  SELECT jsonb_build_object(
    'unread', (SELECT count(*)::int FROM items WHERE items.created_at > coalesce((SELECT at FROM seen), '-infinity'::timestamptz)),
    'seen_at', (SELECT at FROM seen),
    'items', coalesce((SELECT jsonb_agg(x.j ORDER BY x.created_at DESC) FROM (SELECT * FROM items ORDER BY created_at DESC LIMIT 30) x), '[]'::jsonb));
$$;
