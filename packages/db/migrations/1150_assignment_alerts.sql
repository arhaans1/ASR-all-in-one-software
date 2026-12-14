ALTER TABLE "team_notifications" DROP CONSTRAINT "team_notifications_kind_check";--> statement-breakpoint
ALTER TABLE "team_notifications" ADD CONSTRAINT "team_notifications_kind_check" CHECK ("team_notifications"."kind" in ('whatsapp_qr_unlinked', 'social_post_failed', 'social_approval_requested', 'social_approval_decided', 'note_mention', 'doc_mention', 'doc_comment', 'assignment_submitted'));--> statement-breakpoint

-- Assignment alerts (docs/COURSES.md "Assignments": "When an answer comes in").
--   * The team's bell (and push, and the alert email) for the people who review answers: team members of the client
--     account with "Edit courses", or, when the account has none, the agency's people with it. One unread alert per
--     course and person: more answers to the same course while it's unread don't add more.
--   * Two automation triggers, added directly like "Watched X% of a lesson's video" (0988):
--     "Assignment handed in" (assignment_submitted: courseId) and "Assignment reviewed" (assignment_reviewed: courseId,
--     result approved | changes | null = either). Team members (their own portal identity, team access) never count;
--     previews roll back.
--   * {{assignment.*}} in a run: lesson, course, result, feedback (app.workflow_assignment_context).

CREATE FUNCTION app.assignment_activity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_contact uuid;
  v_course uuid;
  v_course_title text;
  v_lesson_title text;
  v_name text;
  v_type text;
  v_result text;
  v_users uuid[];
  v_link text;
  r record;
BEGIN
  IF NEW.status = 'submitted' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'submitted') THEN
    v_type := 'assignment_submitted';
  ELSIF TG_OP = 'UPDATE' AND NEW.status IN ('approved', 'changes') AND OLD.status = 'submitted' THEN
    v_type := 'assignment_reviewed';
    v_result := NEW.status;
  ELSE
    RETURN NULL;
  END IF;

  SELECT e.contact_id, e.course_id, co.title, nullif(trim(concat_ws(' ', c.first_name, c.last_name)), '')
  INTO v_contact, v_course, v_course_title, v_name
  FROM public.course_enrollments e
  JOIN public.contacts c ON c.id = e.contact_id
  JOIN public.courses co ON co.id = e.course_id
  WHERE e.id = NEW.enrollment_id AND e.source <> 'team' AND c.team_user_id IS NULL;
  IF v_contact IS NULL THEN
    RETURN NULL;
  END IF;

  IF v_type = 'assignment_submitted' AND EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = NEW.sub_account_id AND s.status = 'active') THEN
    SELECT l.title INTO v_lesson_title FROM public.course_lessons l WHERE l.id = NEW.lesson_id;
    v_link := '/s/' || NEW.sub_account_id || '/learning/courses/' || v_course || '?tab=assignments';
    SELECT array_agg(DISTINCT m.user_id) INTO v_users FROM public.memberships m
    WHERE m.agency_id = NEW.agency_id AND m.status = 'active' AND m.sub_account_id = NEW.sub_account_id
      AND app.membership_grants(m.id, 'courses.edit');
    IF v_users IS NULL THEN
      SELECT array_agg(DISTINCT m.user_id) INTO v_users FROM public.memberships m
      WHERE m.agency_id = NEW.agency_id AND m.status = 'active' AND m.sub_account_id IS NULL
        AND app.membership_grants(m.id, 'courses.edit');
    END IF;
    INSERT INTO public.team_notifications (agency_id, sub_account_id, user_id, kind, title, body, link)
    SELECT NEW.agency_id, NEW.sub_account_id, u, 'assignment_submitted',
      left(coalesce(v_name, 'A student') || ' handed in an assignment', 200),
      left('"' || coalesce(v_lesson_title, 'A lesson') || '" in ' || coalesce(v_course_title, 'a course') || ' is waiting for review.', 2000),
      v_link
    FROM unnest(coalesce(v_users, '{}'::uuid[])) u
    WHERE NOT EXISTS (
      SELECT 1 FROM public.team_notifications n
      WHERE n.user_id = u AND n.sub_account_id = NEW.sub_account_id AND n.kind = 'assignment_submitted' AND n.link = v_link AND n.read_at IS NULL);
  END IF;

  FOR r IN
    SELECT wf.id, wf.agency_id FROM public.workflows wf
    WHERE wf.sub_account_id = NEW.sub_account_id AND wf.status = 'active' AND wf.trigger ->> 'type' = v_type
      AND coalesce(wf.trigger ->> 'courseId', '') IN ('', v_course::text)
      AND (v_type = 'assignment_submitted' OR coalesce(wf.trigger ->> 'result', '') IN ('', v_result))
  LOOP
    WITH ins AS (
      INSERT INTO public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id, context)
      VALUES (r.agency_id, NEW.sub_account_id, r.id, v_contact,
        jsonb_build_object('submissionId', NEW.id, 'lessonId', NEW.lesson_id, 'courseId', v_course))
      ON CONFLICT (workflow_id, contact_id) WHERE status = 'active' DO NOTHING
      RETURNING id
    )
    INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, kind, detail)
    SELECT r.agency_id, NEW.sub_account_id, r.id, ins.id, v_contact, 'enrolled', v_type FROM ins;
  END LOOP;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.assignment_activity() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER assignment_activity AFTER INSERT OR UPDATE OF status ON public.assignment_submissions
  FOR EACH ROW EXECUTE FUNCTION app.assignment_activity();
--> statement-breakpoint

-- {{assignment.*}}: the answer the run was started for, else the contact's latest one.
CREATE FUNCTION app.workflow_assignment_context(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'lesson', l.title, 'course', co.title,
    'result', CASE s.status WHEN 'approved' THEN 'approved' WHEN 'changes' THEN 'changes requested' ELSE 'waiting for review' END,
    'feedback', coalesce(s.feedback, ''))
  FROM public.workflow_enrollments we
  JOIN public.course_enrollments ce ON ce.contact_id = we.contact_id AND ce.sub_account_id = we.sub_account_id
  JOIN public.assignment_submissions s ON s.enrollment_id = ce.id
  JOIN public.course_lessons l ON l.id = s.lesson_id
  JOIN public.courses co ON co.id = ce.course_id
  WHERE we.id = p_id
  ORDER BY (s.id::text = we.context ->> 'submissionId') DESC, s.updated_at DESC, s.id DESC
  LIMIT 1;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_assignment_context(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_assignment_context(uuid) TO app_service;
