-- WhatsApp groups are contacts (0912). Saving a group inserted a contact tagged "wa group", which started every
-- "Contact created" workflow (and the tag's), and their WhatsApp steps then posted in the real group. Group contacts now
-- start only "Message in a WhatsApp group (QR)" workflows, and "Tag added" / "Tag removed" ones that tick "Also start
-- for WhatsApp groups" (trigger.includeGroups). Date reminders skip them. Adding them to a workflow by hand still works.
CREATE OR REPLACE FUNCTION app.enroll_contact(p_sub_account_id uuid, p_contact_id uuid, p_type text, p_ref text, p_tag text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; v_group boolean;
BEGIN
  -- The same event may complete other runs first (exit goals).
  PERFORM app.exit_workflows(p_sub_account_id, p_contact_id, p_type, p_tag);
  -- A WhatsApp group (0912) is a contact too, but sending to it posts in the real group. It starts only "Message in a
  -- WhatsApp group" workflows and tag triggers that opted in ("includeGroups"); never "Contact created" and the rest.
  SELECT c.wa_group_jid IS NOT NULL INTO v_group FROM public.contacts c WHERE c.id = p_contact_id;
  FOR r IN
    SELECT w.id, w.agency_id FROM public.workflows w
    WHERE w.sub_account_id = p_sub_account_id AND w.status = 'active' AND w.trigger ->> 'type' = p_type
      AND (v_group IS NOT TRUE OR p_type = 'whatsapp_group_message'
        OR (p_type IN ('tag_added', 'tag_removed') AND w.trigger -> 'includeGroups' = 'true'::jsonb))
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
CREATE OR REPLACE FUNCTION app.run_date_triggers() RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE w record; v_today date; v_target date; v_n int := 0; v_added int;
BEGIN
  FOR w IN
    SELECT wf.*, s.timezone FROM public.workflows wf JOIN public.sub_accounts s ON s.id = wf.sub_account_id
    WHERE wf.status = 'active' AND wf.trigger ->> 'type' = 'date_reminder'
      AND coalesce(wf.trigger ->> 'field', '') ~ '^[a-z0-9_]{1,60}$'
      AND (wf.date_checked_on IS NULL OR wf.date_checked_on < (now() AT TIME ZONE s.timezone)::date)
      AND extract(hour FROM now() AT TIME ZONE s.timezone) >= least(greatest(coalesce((wf.trigger ->> 'hour')::int, 9), 0), 23)
    FOR UPDATE OF wf SKIP LOCKED
  LOOP
    v_today := (now() AT TIME ZONE w.timezone)::date;
    -- Fire on date + offset, so the date we look for is today - offset.
    v_target := v_today - least(greatest(coalesce((w.trigger ->> 'offsetDays')::int, 0), -365), 365);
    UPDATE public.workflows SET date_checked_on = v_today WHERE id = w.id;
    WITH matched AS (
      SELECT c.id FROM public.contacts c
      WHERE c.sub_account_id = w.sub_account_id
        AND c.wa_group_jid IS NULL -- WhatsApp groups (0912) never start date reminders
        AND c.custom_fields ->> (w.trigger ->> 'field') ~ '^\d{4}-\d{2}-\d{2}$'
        AND CASE WHEN coalesce((w.trigger ->> 'annual')::boolean, false) THEN
              to_char((c.custom_fields ->> (w.trigger ->> 'field'))::date, 'MM-DD') = to_char(v_target, 'MM-DD')
              -- 29 February birthdays count on 28 February in other years.
              OR (to_char((c.custom_fields ->> (w.trigger ->> 'field'))::date, 'MM-DD') = '02-29' AND to_char(v_target, 'MM-DD') = '02-28'
                  AND extract(day FROM (date_trunc('year', v_target) + interval '2 months' - interval '1 day')) = 28)
            ELSE (c.custom_fields ->> (w.trigger ->> 'field'))::date = v_target END
    ), ins AS (
      INSERT INTO public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id)
      SELECT w.agency_id, w.sub_account_id, w.id, m.id FROM matched m
      ON CONFLICT (workflow_id, contact_id) WHERE status = 'active' DO NOTHING
      RETURNING id, contact_id
    ), ev AS (
      INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, kind, detail)
      SELECT w.agency_id, w.sub_account_id, w.id, ins.id, ins.contact_id, 'enrolled', 'date_reminder' FROM ins
      RETURNING 1
    )
    SELECT count(*) INTO v_added FROM ev;
    v_n := v_n + v_added;
  END LOOP;
  RETURN v_n;
END; $$;
