-- Automations (GHL parity):
--  * Trigger "Quiz submitted": a student handed in a lesson quiz (optionally only one course's, only passed or only
--    failed). Fired by an AFTER INSERT trigger on quiz_attempts (app.student_submit_quiz grades and records them).
--    The run knows the attempt: {{quiz.score}}, {{quiz.result}}, {{quiz.lesson}}, {{quiz.course}}
--    (app.workflow_quiz_context: the contact's latest attempt).
--  * Step "AI replies on / off" (app.workflow_set_conversation_ai): stops the AI replying in the contact's
--    conversation, or lets it reply again (as "Stop AI" / "Let AI reply" in the inbox; turning it on resets its count).
-- enroll_contact is 0338's, except for the new quiz_submitted branch.
CREATE OR REPLACE FUNCTION app.enroll_contact(p_sub_account_id uuid, p_contact_id uuid, p_type text, p_ref text, p_tag text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record;
BEGIN
  -- The same event may complete other runs first (exit goals).
  PERFORM app.exit_workflows(p_sub_account_id, p_contact_id, p_type, p_tag);
  FOR r IN
    SELECT w.id, w.agency_id FROM public.workflows w
    WHERE w.sub_account_id = p_sub_account_id AND w.status = 'active' AND w.trigger ->> 'type' = p_type
      AND CASE p_type
        WHEN 'form_submitted' THEN app.trigger_ref_ok(w.trigger, 'formId', p_ref)
        WHEN 'form_started' THEN app.trigger_ref_ok(w.trigger, 'formId', p_ref)
        WHEN 'appointment_booked' THEN app.trigger_ref_ok(w.trigger, 'calendarId', p_ref)
        WHEN 'appointment_no_show' THEN app.trigger_ref_ok(w.trigger, 'calendarId', p_ref)
        WHEN 'appointment_completed' THEN app.trigger_ref_ok(w.trigger, 'calendarId', p_ref)
        WHEN 'appointment_cancelled' THEN app.trigger_ref_ok(w.trigger, 'calendarId', p_ref)
        WHEN 'appointment_rescheduled' THEN app.trigger_ref_ok(w.trigger, 'calendarId', p_ref)
        -- p_ref is the course id.
        WHEN 'course_completed' THEN coalesce(w.trigger ->> 'courseId', '') IN ('', p_ref)
        -- p_ref is "<course id>:<module number>" (1 = the course's first module).
        WHEN 'module_completed' THEN coalesce(w.trigger ->> 'courseId', '') IN ('', split_part(p_ref, ':', 1))
          AND coalesce(nullif(w.trigger ->> 'moduleNumber', ''), '0') IN ('0', split_part(p_ref, ':', 2))
        -- p_ref is the course id (0335).
        WHEN 'lesson_completed' THEN coalesce(w.trigger ->> 'courseId', '') IN ('', p_ref)
        WHEN 'course_started' THEN coalesce(w.trigger ->> 'courseId', '') IN ('', p_ref)
        WHEN 'course_access_granted' THEN coalesce(w.trigger ->> 'courseId', '') IN ('', p_ref)
        WHEN 'course_access_removed' THEN coalesce(w.trigger ->> 'courseId', '') IN ('', p_ref)
        -- p_ref is the community id (0335).
        WHEN 'community_access_granted' THEN coalesce(w.trigger ->> 'communityId', '') IN ('', p_ref)
        WHEN 'community_access_removed' THEN coalesce(w.trigger ->> 'communityId', '') IN ('', p_ref)
        WHEN 'order_paid' THEN app.trigger_ref_ok(w.trigger, 'productId', p_ref)
        WHEN 'order_refunded' THEN app.trigger_ref_ok(w.trigger, 'productId', p_ref)
        WHEN 'subscription_renewed' THEN app.trigger_ref_ok(w.trigger, 'productId', p_ref)
        WHEN 'subscription_payment_failed' THEN app.trigger_ref_ok(w.trigger, 'productId', p_ref)
        WHEN 'subscription_ended' THEN app.trigger_ref_ok(w.trigger, 'productId', p_ref)
        WHEN 'subscription_trial_started' THEN app.trigger_ref_ok(w.trigger, 'productId', p_ref)
        WHEN 'subscription_plan_changed' THEN app.trigger_ref_ok(w.trigger, 'productId', p_ref)
        WHEN 'tag_added' THEN lower(w.trigger ->> 'tag') = lower(p_tag)
        WHEN 'webinar_registered' THEN app.trigger_ref_ok(w.trigger, 'webinarId', p_ref)
        WHEN 'webinar_attended' THEN app.trigger_ref_ok(w.trigger, 'webinarId', p_ref)
        WHEN 'webinar_missed' THEN app.trigger_ref_ok(w.trigger, 'webinarId', p_ref)
        WHEN 'webinar_offer_clicked' THEN app.trigger_ref_ok(w.trigger, 'webinarId', p_ref)
        -- p_ref is "<webinar id>:<whole minutes watched>" (fired once per minute crossed).
        WHEN 'webinar_watch_minutes' THEN app.trigger_ref_ok(w.trigger, 'webinarId', split_part(p_ref, ':', 1))
          AND coalesce(nullif(w.trigger ->> 'minutes', ''), '0') = split_part(p_ref, ':', 2)
        WHEN 'webinar_reached_pitch' THEN app.trigger_ref_ok(w.trigger, 'webinarId', p_ref)
        WHEN 'webinar_left_before_pitch' THEN app.trigger_ref_ok(w.trigger, 'webinarId', p_ref)
        WHEN 'trigger_link_clicked' THEN coalesce(w.trigger ->> 'linkId', '') IN ('', p_ref)
        -- p_ref is "<pipeline id>:<stage id>" / "<pipeline id>:<status>" (empty in the trigger = any).
        WHEN 'opportunity_stage_changed' THEN coalesce(w.trigger ->> 'pipelineId', '') IN ('', split_part(p_ref, ':', 1))
          AND coalesce(w.trigger ->> 'stageId', '') IN ('', split_part(p_ref, ':', 2))
        WHEN 'opportunity_status_changed' THEN coalesce(w.trigger ->> 'pipelineId', '') IN ('', split_part(p_ref, ':', 1))
          AND coalesce(w.trigger ->> 'status', '') IN ('', split_part(p_ref, ':', 2))
        WHEN 'tag_removed' THEN lower(w.trigger ->> 'tag') = lower(p_tag)
        -- p_ref is "<channel>:<message text>" (channel 'email' or 'whatsapp': Cloud API or QR). Optional keywords: one of
        -- them appears in the text ("contains", the default) or the whole text is one of them ("exact"), any case.
        WHEN 'customer_replied' THEN coalesce(w.trigger ->> 'channel', '') IN ('', split_part(p_ref, ':', 1))
          AND (jsonb_typeof(w.trigger -> 'keywords') IS DISTINCT FROM 'array' OR jsonb_array_length(w.trigger -> 'keywords') = 0
            OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(w.trigger -> 'keywords') k
              WHERE length(btrim(k)) > 0 AND CASE WHEN w.trigger ->> 'match' = 'exact'
                THEN lower(btrim(regexp_replace(btrim(k), '[.!?]+$', ''))) = lower(btrim(regexp_replace(btrim(CASE WHEN strpos(p_ref, ':') > 0 THEN substr(p_ref, strpos(p_ref, ':') + 1) ELSE '' END), '[.!?]+$', '')))
                ELSE strpos(lower(CASE WHEN strpos(p_ref, ':') > 0 THEN substr(p_ref, strpos(p_ref, ':') + 1) ELSE '' END), lower(btrim(k))) > 0 END))
        -- p_ref is the stars (1-5) given in a review request; the trigger's range (empty = 1 / 5).
        WHEN 'review_rated' THEN p_ref::int BETWEEN coalesce(nullif(w.trigger ->> 'minRating', ''), '1')::int
          AND coalesce(nullif(w.trigger ->> 'maxRating', ''), '5')::int
        -- p_ref is "<kind>:<event>" (proposal / estimate / contract / invoice : sent / viewed / accepted / declined / signed / paid).
        WHEN 'document_status_changed' THEN coalesce(w.trigger ->> 'kind', '') IN ('', split_part(p_ref, ':', 1))
          AND coalesce(w.trigger ->> 'status', '') IN ('', split_part(p_ref, ':', 2))
        -- p_ref is the person the task was assigned to ('' when nobody).
        WHEN 'task_completed' THEN coalesce(w.trigger ->> 'assignedUserId', '') IN ('', p_ref)
        -- p_ref is the person the new task is assigned to ('' when nobody).
        WHEN 'task_added' THEN coalesce(w.trigger ->> 'assignedUserId', '') IN ('', p_ref)
        -- p_ref is "<channel>:<on|off>" (email / whatsapp; Do not disturb turned on or off for it).
        WHEN 'dnd_changed' THEN coalesce(w.trigger ->> 'channel', '') IN ('', split_part(p_ref, ':', 1))
          AND coalesce(w.trigger ->> 'to', '') IN ('', split_part(p_ref, ':', 2))
        -- p_ref is the note's text; an optional keyword must appear in it (any case).
        WHEN 'note_added' THEN coalesce(w.trigger ->> 'keyword', '') = ''
          OR strpos(lower(p_ref), lower(w.trigger ->> 'keyword')) > 0
        -- p_ref is "<old score>:<new score>": the score crossed the trigger's number on the way up. From the lead score
        -- work (0351, applied to prod ahead of its merge); kept here so this copy doesn't drop it.
        WHEN 'lead_score_reached' THEN coalesce(nullif(w.trigger ->> 'score', ''), '0')::numeric > split_part(p_ref, ':', 1)::numeric
          AND coalesce(nullif(w.trigger ->> 'score', ''), '0')::numeric <= split_part(p_ref, ':', 2)::numeric
        -- p_ref is JSON: {event: opened|clicked, broadcastId, workflowId, stepId, templateId} ('' = none) for the first
        -- open / click of a built-in email. The trigger's "source" picks which email counts: any, a broadcast (one, or
        -- any broadcast), an automation's email (one "Send email" step, or any of its emails) or an email template.
        -- Triggers saved before "source" existed have only broadcastId (set = that broadcast, null = any email).
        WHEN 'email_event' THEN coalesce(w.trigger ->> 'event', '') IN ('', p_ref::jsonb ->> 'event')
          AND CASE coalesce(w.trigger ->> 'source', CASE WHEN coalesce(w.trigger ->> 'broadcastId', '') <> '' THEN 'broadcast' ELSE 'any' END)
            WHEN 'broadcast' THEN p_ref::jsonb ->> 'broadcastId' <> ''
              AND coalesce(w.trigger ->> 'broadcastId', '') IN ('', p_ref::jsonb ->> 'broadcastId')
            WHEN 'workflow' THEN coalesce(w.trigger ->> 'workflowId', '') = p_ref::jsonb ->> 'workflowId' AND p_ref::jsonb ->> 'workflowId' <> ''
              AND coalesce(w.trigger ->> 'stepId', '') IN ('', p_ref::jsonb ->> 'stepId')
            WHEN 'template' THEN coalesce(w.trigger ->> 'templateId', '') = p_ref::jsonb ->> 'templateId' AND p_ref::jsonb ->> 'templateId' <> ''
            ELSE true END
        -- p_ref is "<course id>:<passed|failed>:<score>" (a lesson quiz handed in, 0340).
        WHEN 'quiz_submitted' THEN coalesce(w.trigger ->> 'courseId', '') IN ('', split_part(p_ref, ':', 1))
          AND coalesce(w.trigger ->> 'result', '') IN ('', split_part(p_ref, ':', 2))
        -- p_ref is "<field>:<new value>" (field keys have no colon). An optional value must equal the new one (any case),
        -- or one of a multi-choice field's choices (joined with ", ").
        WHEN 'contact_changed' THEN coalesce(w.trigger ->> 'field', '') = split_part(p_ref, ':', 1)
          AND (coalesce(w.trigger ->> 'value', '') = ''
            OR lower(trim(w.trigger ->> 'value')) = lower(substr(p_ref, strpos(p_ref, ':') + 1))
            OR lower(trim(w.trigger ->> 'value')) = ANY (string_to_array(lower(substr(p_ref, strpos(p_ref, ':') + 1)), ', ')))
        ELSE true END
  LOOP
    WITH ins AS (
      INSERT INTO public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id)
      VALUES (r.agency_id, p_sub_account_id, r.id, p_contact_id)
      ON CONFLICT (workflow_id, contact_id) WHERE status = 'active' DO NOTHING
      RETURNING id
    )
    INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, kind, detail)
    SELECT r.agency_id, p_sub_account_id, r.id, ins.id, p_contact_id, 'enrolled', p_type FROM ins;
  END LOOP;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION app.on_quiz_submitted() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record;
BEGIN
  SELECT ce.contact_id, ce.course_id INTO e FROM public.course_enrollments ce WHERE ce.id = NEW.enrollment_id;
  IF FOUND THEN
    PERFORM app.enroll_contact(NEW.sub_account_id, e.contact_id, 'quiz_submitted',
      e.course_id::text || ':' || CASE WHEN NEW.passed THEN 'passed' ELSE 'failed' END || ':' || NEW.score, NULL);
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_quiz_submitted() FROM public;
--> statement-breakpoint
CREATE TRIGGER quiz_attempts_enroll AFTER INSERT ON public.quiz_attempts
FOR EACH ROW EXECUTE FUNCTION app.on_quiz_submitted();
--> statement-breakpoint
-- The contact's latest quiz attempt, for {{quiz.*}} in a run (null when they have none).
CREATE FUNCTION app.workflow_quiz_context(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('score', qa.score, 'result', CASE WHEN qa.passed THEN 'passed' ELSE 'failed' END,
    'lesson', l.title, 'course', c.title)
  FROM public.workflow_enrollments we
  JOIN public.course_enrollments ce ON ce.contact_id = we.contact_id AND ce.sub_account_id = we.sub_account_id
  JOIN public.quiz_attempts qa ON qa.enrollment_id = ce.id
  JOIN public.course_lessons l ON l.id = qa.lesson_id
  JOIN public.courses c ON c.id = ce.course_id
  WHERE we.id = p_id
  ORDER BY qa.created_at DESC, qa.id DESC
  LIMIT 1;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_quiz_context(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_quiz_context(uuid) TO app_service;
--> statement-breakpoint
-- 'done', 'unchanged' (it already was) or 'none' (no conversation yet).
CREATE FUNCTION app.workflow_set_conversation_ai(p_id uuid, p_on boolean) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; c record;
BEGIN
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id;
  IF NOT FOUND THEN RETURN 'none'; END IF;
  SELECT id, ai_status INTO c FROM public.conversations WHERE contact_id = e.contact_id AND sub_account_id = e.sub_account_id;
  IF NOT FOUND THEN RETURN 'none'; END IF;
  IF p_on THEN
    IF c.ai_status IS NULL OR c.ai_status = 'active' THEN RETURN 'unchanged'; END IF;
    UPDATE public.conversations SET ai_status = NULL, ai_replies = 0 WHERE id = c.id;
  ELSE
    IF c.ai_status = 'off' THEN RETURN 'unchanged'; END IF;
    UPDATE public.conversations SET ai_status = 'off', ai_pending_at = NULL WHERE id = c.id;
  END IF;
  RETURN 'done';
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_set_conversation_ai(uuid, boolean) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_set_conversation_ai(uuid, boolean) TO app_service;
