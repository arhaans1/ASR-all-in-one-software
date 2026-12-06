-- "Email opened or link clicked" can now pick WHICH email (GHL's email events filters): any email, a broadcast, an
-- automation's email (one "Send email" step, or any email of that automation / email sequence) or an email template.
-- - app.workflow_email_source tags an automation email with its automation, step and template (0325's columns) right
--   after it's queued (workflow_queue_message is left as it is).
-- - ses_event is 0322's, except that it passes which email it was to enroll_contact as JSON. First open / first click
--   only, as before.
-- - enroll_contact is 0323's except for the email_event branch. Triggers saved before keep working (broadcastId only).
CREATE FUNCTION app.workflow_email_source(p_message uuid, p_enrollment uuid, p_step text, p_template uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.messages m SET workflow_id = e.workflow_id, workflow_step_id = left(nullif(btrim(coalesce(p_step, '')), ''), 40),
    email_template_id = (SELECT t.id FROM public.email_templates t WHERE t.id = p_template AND t.sub_account_id = e.sub_account_id)
  FROM public.workflow_enrollments e
  WHERE e.id = p_enrollment AND m.id = p_message AND m.sub_account_id = e.sub_account_id AND m.channel = 'email' AND m.direction = 'outbound';
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_email_source(uuid, uuid, text, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_email_source(uuid, uuid, text, uuid) TO app_service;
--> statement-breakpoint
-- Broadcast editors save which template a designed broadcast started from (other columns as in 0034 / 0059 / 0090).
GRANT UPDATE (template_id) ON public.broadcasts TO authenticated;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.ses_event(p_provider_message_id text, p_type text, p_recipients text[], p_detail text, p_hard boolean)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  m record;
  v_day date := (now() AT TIME ZONE 'UTC')::date;
  v_col text;
  v_changed boolean := false;
  v_settings public.email_settings;
  v_since date;
  t record;
  v_reason text;
  v_contact uuid;
  v_ref jsonb;
BEGIN
  SELECT id, agency_id, sub_account_id, conversation_id, status, error, opened_at, clicked_at, workflow_id, workflow_step_id, email_template_id
  INTO m FROM public.messages
  WHERE channel = 'email' AND direction = 'outbound' AND provider_message_id = p_provider_message_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('found', false); END IF;

  IF p_type = 'Delivery' THEN
    UPDATE public.messages SET status = 'delivered' WHERE id = m.id AND status IN ('queued', 'sent');
    v_changed := FOUND; v_col := 'delivered';
  ELSIF p_type = 'Open' THEN
    -- The first open counts (once per email); the time is kept for the broadcast's stats.
    UPDATE public.messages SET status = CASE WHEN status IN ('sent', 'delivered') THEN 'read' ELSE status END, opened_at = now()
    WHERE id = m.id AND opened_at IS NULL;
    v_changed := FOUND; v_col := 'opened';
  ELSIF p_type = 'Click' THEN
    -- Every click counts in the day's usage (as before); the first click's time is kept, and a click means it was opened.
    UPDATE public.messages SET status = CASE WHEN status IN ('sent', 'delivered') THEN 'read' ELSE status END,
      clicked_at = coalesce(clicked_at, now()), opened_at = coalesce(opened_at, now())
    WHERE id = m.id;
    v_changed := true; v_col := 'clicked';
  ELSIF p_type = 'Bounce' AND p_hard THEN
    UPDATE public.messages SET status = 'failed', error = left('Bounced: ' || coalesce(p_detail, 'address does not exist'), 500)
    WHERE id = m.id AND (status <> 'failed' OR error IS NULL OR error NOT LIKE 'Bounced:%');
    v_changed := FOUND; v_col := 'bounced';
    UPDATE public.contacts SET email_status = 'bounced', email_status_at = now()
    WHERE sub_account_id = m.sub_account_id AND lower(email) = ANY (SELECT lower(x) FROM unnest(p_recipients) x) AND email_status = 'ok';
  ELSIF p_type = 'Bounce' THEN
    -- Soft bounce (mailbox full, temporary): noted, not suppressed.
    UPDATE public.messages SET error = left('Soft bounce: ' || coalesce(p_detail, 'temporary problem'), 500) WHERE id = m.id AND status <> 'failed';
  ELSIF p_type = 'Complaint' THEN
    UPDATE public.messages SET error = 'Marked as spam by the recipient' WHERE id = m.id AND error IS DISTINCT FROM 'Marked as spam by the recipient';
    v_changed := FOUND; v_col := 'complained';
    UPDATE public.contacts SET email_status = 'complained', email_status_at = now(), unsubscribed_at = coalesce(unsubscribed_at, now())
    WHERE sub_account_id = m.sub_account_id AND lower(email) = ANY (SELECT lower(x) FROM unnest(p_recipients) x) AND email_status <> 'complained';
  ELSIF p_type IN ('Reject', 'Rendering Failure') THEN
    UPDATE public.messages SET status = 'failed', error = left(p_type || ': ' || coalesce(p_detail, ''), 500) WHERE id = m.id AND status <> 'failed';
  END IF;

  -- "Email opened or link clicked" automations: the first open (a click counts as one) and the first click.
  IF p_type IN ('Open', 'Click') AND (m.opened_at IS NULL OR (p_type = 'Click' AND m.clicked_at IS NULL)) THEN
    SELECT cv.contact_id INTO v_contact FROM public.conversations cv WHERE cv.id = m.conversation_id;
    IF v_contact IS NOT NULL THEN
      -- Which email it was: a broadcast (and its template), or an automation's "Send email" step (and its template).
      SELECT jsonb_build_object(
        'broadcastId', coalesce(b.id::text, ''),
        'workflowId', coalesce(m.workflow_id::text, ''),
        'stepId', coalesce(m.workflow_step_id, ''),
        'templateId', coalesce(m.email_template_id::text, b.template_id::text, ''))
      INTO v_ref
      FROM (SELECT 1) one
      LEFT JOIN public.broadcast_recipients br ON br.message_id = m.id
      LEFT JOIN public.broadcasts b ON b.id = br.broadcast_id
      LIMIT 1;
      IF m.opened_at IS NULL THEN
        PERFORM app.enroll_contact(m.sub_account_id, v_contact, 'email_event', (v_ref || jsonb_build_object('event', 'opened'))::text, NULL);
      END IF;
      IF p_type = 'Click' AND m.clicked_at IS NULL THEN
        PERFORM app.enroll_contact(m.sub_account_id, v_contact, 'email_event', (v_ref || jsonb_build_object('event', 'clicked'))::text, NULL);
      END IF;
    END IF;
  END IF;

  IF v_changed AND v_col IS NOT NULL THEN
    EXECUTE format('INSERT INTO public.email_usage (agency_id, sub_account_id, day, %1$I) VALUES ($1, $2, $3, 1)
      ON CONFLICT (sub_account_id, day) DO UPDATE SET %1$I = public.email_usage.%1$I + 1', v_col)
    USING m.agency_id, m.sub_account_id, v_day;
  END IF;

  IF NOT (v_changed AND v_col IN ('bounced', 'complained')) THEN RETURN jsonb_build_object('found', true, 'paused', false); END IF;

  -- Rolling 30-day rates (since the last resume).
  v_settings := app.ensure_email_settings(m.sub_account_id);
  IF v_settings.paused_at IS NOT NULL THEN RETURN jsonb_build_object('found', true, 'paused', false); END IF;
  v_since := greatest(v_day - 29, coalesce((v_settings.resumed_at AT TIME ZONE 'UTC')::date, v_day - 29));
  SELECT coalesce(sum(sent), 0) AS sent, coalesce(sum(bounced), 0) AS bounced, coalesce(sum(complained), 0) AS complained INTO t
  FROM public.email_usage WHERE sub_account_id = m.sub_account_id AND day >= v_since;
  IF t.sent < 200 THEN RETURN jsonb_build_object('found', true, 'paused', false); END IF;
  IF t.bounced::numeric / t.sent > 0.02 THEN
    v_reason := format('Bounce rate %s%% over the last %s sends (limit 2%%)', round(t.bounced::numeric * 100 / t.sent, 2), t.sent);
  ELSIF t.complained::numeric / t.sent > 0.001 THEN
    v_reason := format('Spam complaint rate %s%% over the last %s sends (limit 0.1%%)', round(t.complained::numeric * 100 / t.sent, 2), t.sent);
  ELSE
    RETURN jsonb_build_object('found', true, 'paused', false);
  END IF;
  UPDATE public.email_settings SET paused_at = now(), pause_reason = v_reason WHERE sub_account_id = m.sub_account_id AND paused_at IS NULL;
  IF NOT FOUND THEN RETURN jsonb_build_object('found', true, 'paused', false); END IF;
  RETURN jsonb_build_object(
    'found', true, 'paused', true, 'reason', v_reason, 'agency_id', m.agency_id, 'sub_account_id', m.sub_account_id,
    'sub_account_name', (SELECT name FROM public.sub_accounts WHERE id = m.sub_account_id),
    'notify', coalesce((
      SELECT jsonb_agg(DISTINCT p.email) FROM public.agency_members am JOIN public.profiles p ON p.id = am.user_id
      WHERE am.agency_id = m.agency_id AND am.role = 'owner' AND p.email IS NOT NULL), '[]'::jsonb));
END; $$;
--> statement-breakpoint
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
        -- p_ref is the channel: 'email' or 'whatsapp' (Cloud API or QR).
        WHEN 'customer_replied' THEN coalesce(w.trigger ->> 'channel', '') IN ('', p_ref)
        -- p_ref is "<kind>:<event>" (proposal / estimate / contract / invoice : sent / viewed / accepted / declined / signed / paid).
        WHEN 'document_status_changed' THEN coalesce(w.trigger ->> 'kind', '') IN ('', split_part(p_ref, ':', 1))
          AND coalesce(w.trigger ->> 'status', '') IN ('', split_part(p_ref, ':', 2))
        -- p_ref is the person the task was assigned to ('' when nobody).
        WHEN 'task_completed' THEN coalesce(w.trigger ->> 'assignedUserId', '') IN ('', p_ref)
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
