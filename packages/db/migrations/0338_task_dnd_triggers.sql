-- Automations (GHL parity):
--  * Trigger "Task added": a person added a task on the contact (optionally only tasks assigned to one person). Tasks
--    an automation makes (no creator) never start automations, so automations can't set each other off.
--  * Trigger "Task due": an open task's due time is X minutes away (0 = when it's due), once per task and due time (a
--    task moved to a new time can start it again). Run from the jobs tick; tasks more than a day past that moment
--    are skipped, so turning an automation on doesn't start it for old tasks. The run knows the task:
--    {{task.title}}, {{task.due}}, {{task.assignee}}, {{task.body}} (app.workflow_task_context).
--  * Trigger "Do not disturb changed": DND turned on or off for email or WhatsApp (by the team, a step or an import).
--  * Steps "Remove owner" (app.workflow_clear_owner) and "Edit conversation" (app.workflow_edit_conversation: mark
--    read / unread, star / unstar, close / reopen the contact's conversation).
-- enroll_contact is 0336's, except for the new task_added and dnd_changed branches.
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
CREATE FUNCTION app.on_task_added() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.created_by IS NOT NULL THEN
    PERFORM app.enroll_contact(NEW.sub_account_id, NEW.contact_id, 'task_added', coalesce(NEW.assigned_user_id::text, ''), NULL);
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.on_dnd_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE ch text;
BEGIN
  FOR ch IN SELECT unnest(NEW.dnd_channels) EXCEPT SELECT unnest(OLD.dnd_channels) LOOP
    PERFORM app.enroll_contact(NEW.sub_account_id, NEW.id, 'dnd_changed', ch || ':on', NULL);
  END LOOP;
  FOR ch IN SELECT unnest(OLD.dnd_channels) EXCEPT SELECT unnest(NEW.dnd_channels) LOOP
    PERFORM app.enroll_contact(NEW.sub_account_id, NEW.id, 'dnd_changed', ch || ':off', NULL);
  END LOOP;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_task_added(), app.on_dnd_changed() FROM public;
--> statement-breakpoint
CREATE TRIGGER enroll_on_task_added AFTER INSERT ON public.contact_tasks
  FOR EACH ROW EXECUTE FUNCTION app.on_task_added();
--> statement-breakpoint
CREATE TRIGGER enroll_on_dnd_changed AFTER UPDATE OF dnd_channels ON public.contacts
  FOR EACH ROW WHEN (OLD.dnd_channels IS DISTINCT FROM NEW.dnd_channels) EXECUTE FUNCTION app.on_dnd_changed();
--> statement-breakpoint
CREATE FUNCTION app.run_task_due_triggers() RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE w record; v_n int := 0; v_added int; v_before int;
BEGIN
  FOR w IN
    SELECT wf.id, wf.agency_id, wf.sub_account_id, wf.trigger FROM public.workflows wf
    WHERE wf.status = 'active' AND wf.trigger ->> 'type' = 'task_due'
    FOR UPDATE OF wf SKIP LOCKED
  LOOP
    v_before := least(greatest(coalesce(nullif(w.trigger ->> 'minutesBefore', '')::int, 0), 0), 10080);
    WITH due AS (
      SELECT DISTINCT ON (t.contact_id) t.id, t.contact_id,
        t.id::text || '@' || to_char(t.due_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS due_key
      FROM public.contact_tasks t
      WHERE t.sub_account_id = w.sub_account_id AND t.status = 'open' AND t.due_at IS NOT NULL
        AND t.due_at - make_interval(mins => v_before) <= now()
        AND t.due_at - make_interval(mins => v_before) > now() - interval '1 day'
        AND (coalesce(w.trigger ->> 'assignedUserId', '') = '' OR t.assigned_user_id::text = w.trigger ->> 'assignedUserId')
        AND NOT EXISTS (
          SELECT 1 FROM public.workflow_enrollments e
          WHERE e.workflow_id = w.id AND e.contact_id = t.contact_id
            AND e.context ->> 'taskDue' = t.id::text || '@' || to_char(t.due_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'))
        AND NOT EXISTS (SELECT 1 FROM public.workflow_enrollments e WHERE e.workflow_id = w.id AND e.contact_id = t.contact_id AND e.status = 'active')
      ORDER BY t.contact_id, t.due_at
      LIMIT 200
    ), ins AS (
      INSERT INTO public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id, context)
      SELECT w.agency_id, w.sub_account_id, w.id, d.contact_id, jsonb_build_object('taskDue', d.due_key, 'taskId', d.id)
      FROM due d
      ON CONFLICT (workflow_id, contact_id) WHERE status = 'active' DO NOTHING
      RETURNING id, contact_id
    ), ev AS (
      INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, kind, detail)
      SELECT w.agency_id, w.sub_account_id, w.id, ins.id, ins.contact_id, 'enrolled', 'task_due' FROM ins
      RETURNING 1
    )
    SELECT count(*) INTO v_added FROM ev;
    v_n := v_n + v_added;
  END LOOP;
  RETURN v_n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.run_task_due_triggers() FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.run_task_due_triggers() TO app_service;
--> statement-breakpoint
-- The task a "Task due" run was started for: title, body, due time (UTC, ISO) and the assignee's name; null if none.
CREATE FUNCTION app.workflow_task_context(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('title', t.title, 'body', t.body, 'due_at', t.due_at,
    'assignee', coalesce((SELECT coalesce(nullif(p.full_name, ''), p.email) FROM public.profiles p WHERE p.id = t.assigned_user_id), ''))
  FROM public.workflow_enrollments e
  JOIN public.contact_tasks t ON t.id::text = e.context ->> 'taskId' AND t.sub_account_id = e.sub_account_id AND t.contact_id = e.contact_id
  WHERE e.id = p_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_task_context(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_task_context(uuid) TO app_service;
--> statement-breakpoint
-- "Remove owner": clears the contact's owner. Returns 'cleared', or 'none' (no owner, or the run is gone).
CREATE FUNCTION app.workflow_clear_owner(p_id uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record;
BEGIN
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id;
  IF NOT FOUND THEN RETURN 'none'; END IF;
  UPDATE public.contacts SET owner_user_id = NULL
  WHERE id = e.contact_id AND sub_account_id = e.sub_account_id AND owner_user_id IS NOT NULL;
  RETURN CASE WHEN FOUND THEN 'cleared' ELSE 'none' END;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_clear_owner(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_clear_owner(uuid) TO app_service;
--> statement-breakpoint
-- "Edit conversation": read (no unread messages), unread (at least one), star, unstar, close, open. Returns 'done',
-- 'unchanged' (already so), or 'none' (the contact has no conversation yet).
CREATE FUNCTION app.workflow_edit_conversation(p_id uuid, p_action text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; c record;
BEGIN
  IF p_action NOT IN ('read', 'unread', 'star', 'unstar', 'close', 'open') THEN
    RAISE EXCEPTION 'unknown conversation action' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id;
  IF NOT FOUND THEN RETURN 'none'; END IF;
  SELECT id, unread_count, starred, status INTO c FROM public.conversations
  WHERE contact_id = e.contact_id AND sub_account_id = e.sub_account_id;
  IF NOT FOUND THEN RETURN 'none'; END IF;
  IF (p_action = 'read' AND c.unread_count = 0) OR (p_action = 'unread' AND c.unread_count > 0)
     OR (p_action = 'star' AND c.starred) OR (p_action = 'unstar' AND NOT c.starred)
     OR (p_action = 'close' AND c.status = 'closed') OR (p_action = 'open' AND c.status = 'open') THEN
    RETURN 'unchanged';
  END IF;
  UPDATE public.conversations SET
    unread_count = CASE p_action WHEN 'read' THEN 0 WHEN 'unread' THEN 1 ELSE unread_count END,
    starred = CASE p_action WHEN 'star' THEN true WHEN 'unstar' THEN false ELSE starred END,
    status = CASE p_action WHEN 'close' THEN 'closed' WHEN 'open' THEN 'open' ELSE status END
  WHERE id = c.id;
  RETURN 'done';
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_edit_conversation(uuid, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_edit_conversation(uuid, text) TO app_service;
