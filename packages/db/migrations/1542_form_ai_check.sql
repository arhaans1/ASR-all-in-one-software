ALTER TABLE "form_submissions" ADD COLUMN "ai_check" text;--> statement-breakpoint
ALTER TABLE "form_submissions" ADD COLUMN "ai_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "form_submissions" ADD COLUMN "ai_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "form_submissions" ADD COLUMN "ai_note" text;--> statement-breakpoint
ALTER TABLE "form_submissions" ADD COLUMN "ai_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "form_submissions" ADD COLUMN "ai_approved_by" uuid;--> statement-breakpoint
ALTER TABLE "form_submissions" ADD COLUMN "ai_approved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "form_submissions" ADD CONSTRAINT "form_submissions_ai_approved_by_profiles_id_fk" FOREIGN KEY ("ai_approved_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "form_submissions_ai_pending_idx" ON "form_submissions" USING btree ("created_at") WHERE "form_submissions"."ai_check" = 'pending';--> statement-breakpoint
ALTER TABLE "form_submissions" ADD CONSTRAINT "form_submissions_ai_check_check" CHECK ("form_submissions"."ai_check" in ('pending', 'approved', 'rejected', 'skipped'));
--> statement-breakpoint
-- Forms: "AI answer check" (docs/FORMS.md "AI answer check"). A response to a form with it on is saved as 'pending' and
-- holds back what "submitted" means (the form's tags, "Form submitted" automations, the Meta Lead, the emails) until
-- the verdict: approved, skipped (no AI key, an error, too slow: the lead is let through) or rejected. A rejected lead
-- can fix their answers up to 3 times (the same response and contact), and the team can "Approve anyway".

-- The same as before (0848), except for forms with the check on: 'pending', and the form's tags wait.
CREATE OR REPLACE FUNCTION app.submit_form(p_form_id uuid, p_contact jsonb, p_custom jsonb, p_answers jsonb, p_meta jsonb, p_disqualified boolean DEFAULT false)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  f record;
  v_contact uuid;
  v_email text := nullif(lower(trim(p_contact ->> 'email')), '');
  v_phone text := nullif(trim(p_contact ->> 'phone'), '');
  v_first text := left(nullif(trim(p_contact ->> 'first_name'), ''), 100);
  v_last text := left(nullif(trim(p_contact ->> 'last_name'), ''), 100);
  v_company text := left(nullif(trim(p_contact ->> 'company_name'), ''), 200);
  v_custom jsonb;
  v_tags text[];
  v_summary text;
  v_scoring jsonb;
  v_ai boolean;
BEGIN
  SELECT * INTO f FROM public.forms WHERE id = p_form_id AND status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'form not available' USING ERRCODE = 'P0002';
  END IF;
  IF pg_column_size(p_answers) > 50000 OR pg_column_size(p_custom) > 50000 OR pg_column_size(p_meta) > 5000 THEN
    RAISE EXCEPTION 'submission too large' USING ERRCODE = '22001';
  END IF;

  -- "AI answer check" on: the response waits for its verdict, and the form's own tags with it (app.form_ai_pass).
  v_ai := NOT coalesce(p_disqualified, false) AND coalesce(f.settings -> 'aiCheck' ->> 'enabled', '') = 'true';

  v_scoring := CASE WHEN f.settings -> 'scoring' ->> 'enabled' = 'true' THEN f.settings -> 'scoring' END;
  SELECT coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) INTO v_custom
  FROM jsonb_each(coalesce(p_custom, '{}'::jsonb)
    -- Scored surveys: the total, in the number field the form chose (the server sets survey_score).
    || CASE WHEN nullif(v_scoring ->> 'scoreFieldKey', '') IS NOT NULL AND coalesce(p_meta ->> 'survey_score', '') ~ '^-?[0-9]{1,7}$'
         THEN jsonb_build_object(v_scoring ->> 'scoreFieldKey', (p_meta ->> 'survey_score')::int) ELSE '{}'::jsonb END) e
  WHERE EXISTS (
    SELECT 1 FROM public.custom_field_definitions d
    WHERE d.sub_account_id = f.sub_account_id AND d.object = 'contact' AND d.key = e.key);

  SELECT coalesce(array_agg(DISTINCT t), '{}') INTO v_tags
  FROM jsonb_array_elements_text(
    coalesce(f.settings -> 'tags', '[]'::jsonb)
    || CASE WHEN p_disqualified THEN
         CASE WHEN jsonb_array_length(coalesce(f.settings -> 'disqualify' -> 'tags', '[]'::jsonb)) > 0
           THEN f.settings -> 'disqualify' -> 'tags' ELSE '["disqualified"]'::jsonb END
       ELSE '[]'::jsonb END
    -- Scored surveys: the outcome's tags (an index into the form's own outcomes, set by the server).
    || CASE WHEN coalesce(p_meta ->> 'survey_outcome', '') ~ '^[0-9]$' THEN
         CASE WHEN jsonb_typeof(v_scoring -> 'outcomes' -> ((p_meta ->> 'survey_outcome')::int) -> 'tags') = 'array'
           THEN v_scoring -> 'outcomes' -> ((p_meta ->> 'survey_outcome')::int) -> 'tags' ELSE '[]'::jsonb END
       ELSE '[]'::jsonb END
  ) t
  WHERE length(t) BETWEEN 1 AND 50 AND NOT v_ai;

  IF v_email IS NOT NULL OR v_phone IS NOT NULL OR v_first IS NOT NULL OR v_last IS NOT NULL THEN
    v_contact := app.match_contact(f.sub_account_id, v_email, v_phone);

    IF v_contact IS NULL THEN
      INSERT INTO public.contacts (agency_id, sub_account_id, first_name, last_name, email, phone, company_name, tags, custom_fields, source)
      VALUES (f.agency_id, f.sub_account_id, v_first, v_last, v_email, v_phone, v_company, v_tags, v_custom, left('Form: ' || f.name, 120))
      RETURNING id INTO v_contact;
    ELSE
      UPDATE public.contacts c SET
        -- The name they just typed replaces the stored one; a one-word name clears the last name (0848).
        first_name = coalesce(v_first, c.first_name),
        last_name = CASE WHEN v_first IS NOT NULL THEN v_last ELSE coalesce(v_last, c.last_name) END,
        email = coalesce(c.email, v_email),
        phone = coalesce(v_phone, c.phone),
        company_name = coalesce(v_company, c.company_name),
        tags = ARRAY(SELECT DISTINCT unnest(c.tags || v_tags)),
        custom_fields = c.custom_fields || v_custom
      WHERE c.id = v_contact;
    END IF;
  END IF;

  INSERT INTO public.form_submissions (agency_id, sub_account_id, form_id, contact_id, answers, meta, disqualified, ai_check)
  VALUES (f.agency_id, f.sub_account_id, f.id, v_contact, coalesce(p_answers, '[]'::jsonb), coalesce(p_meta, '{}'::jsonb), p_disqualified, CASE WHEN v_ai THEN 'pending' END);

  IF v_contact IS NOT NULL THEN
    SELECT string_agg((a ->> 'label') || ': ' || CASE WHEN (a ->> 'value') LIKE 'signature:v1:%' THEN 'Signed (drawn signature, see the response)' ELSE left(a ->> 'value', 500) END, E'\n') INTO v_summary
    FROM jsonb_array_elements(coalesce(p_answers, '[]'::jsonb)) a;
    INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
    VALUES (f.agency_id, f.sub_account_id, v_contact,
      left('Submitted the form "' || f.name || '"' || CASE WHEN p_disqualified THEN ' (disqualified by an answer)' ELSE '' END
        || coalesce(E'\n\n' || v_summary, ''), 10000));
  END IF;
  RETURN v_contact;
END;
$$;
--> statement-breakpoint
-- As before (0921), with the two new triggers.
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
        WHEN 'form_ai_approved' THEN app.trigger_ref_ok(w.trigger, 'formId', p_ref)
        WHEN 'form_ai_rejected' THEN app.trigger_ref_ok(w.trigger, 'formId', p_ref)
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
-- As before (0032): a response that waits for its verdict starts nothing yet.
CREATE OR REPLACE FUNCTION app.on_form_submission() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.contact_id IS NOT NULL AND NEW.ai_check IS NULL THEN PERFORM app.enroll_contact(NEW.sub_account_id, NEW.contact_id, 'form_submitted', NEW.form_id::text, NULL); END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- As before (1405): an earlier response that didn't pass sent no Lead, so it doesn't count as the person's first.
CREATE OR REPLACE FUNCTION app.meta_form_event_name(p_submission uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record; v_name text; v_funnel uuid;
BEGIN
  SELECT x.id, x.sub_account_id, x.form_id, x.contact_id, x.created_at INTO s FROM public.form_submissions x WHERE x.id = p_submission;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT nullif(trim(f.settings ->> 'metaEvent'), '') INTO v_name FROM public.forms f WHERE f.id = s.form_id;
  v_name := CASE WHEN v_name ~ '^[A-Za-z][A-Za-z0-9_]{0,39}$' THEN v_name ELSE 'Lead' END;
  IF v_name <> 'Lead' OR s.contact_id IS NULL THEN RETURN v_name; END IF;
  -- Cheap first: any earlier response from this person in the last day at all.
  IF NOT EXISTS (
    SELECT 1 FROM public.form_submissions p
    WHERE p.contact_id = s.contact_id AND p.sub_account_id = s.sub_account_id AND p.id <> s.id
      AND p.created_at > s.created_at - interval '24 hours' AND p.created_at <= s.created_at
      AND coalesce(p.ai_check, '') NOT IN ('pending', 'rejected')
  ) THEN RETURN v_name; END IF;
  v_funnel := app.meta_record_funnel(s.sub_account_id, 'form', s.form_id);
  IF EXISTS (
    SELECT 1 FROM public.form_submissions p JOIN public.forms pf ON pf.id = p.form_id
    WHERE p.contact_id = s.contact_id AND p.sub_account_id = s.sub_account_id AND p.id <> s.id
      AND p.created_at > s.created_at - interval '24 hours' AND (p.created_at, p.id) < (s.created_at, s.id)
      AND coalesce(p.ai_check, '') NOT IN ('pending', 'rejected')
      AND coalesce(nullif(trim(pf.settings ->> 'metaEvent'), ''), 'Lead') = 'Lead'
      AND (p.form_id = s.form_id OR (v_funnel IS NOT NULL AND app.meta_record_funnel(s.sub_account_id, 'form', p.form_id) = v_funnel))
  ) THEN RETURN NULL; END IF;
  RETURN v_name;
END; $$;
--> statement-breakpoint
-- As before (1405): nothing until the verdict.
CREATE OR REPLACE FUNCTION app.meta_auto_on_submission() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_name text;
BEGIN
  IF NEW.ai_check IS NOT NULL THEN RETURN NULL; END IF;
  v_name := app.meta_form_event_name(NEW.id);
  IF v_name IS NULL THEN RETURN NULL; END IF;
  PERFORM app.queue_meta_auto_event(NEW.sub_account_id, 'lead', v_name, 'form', NEW.id, NEW.contact_id, NULL, NEW.created_at, 'form', NEW.form_id);
  RETURN NULL;
EXCEPTION WHEN others THEN
  RAISE WARNING 'meta auto event not queued: %', SQLERRM;
  RETURN NULL;
END; $$;
--> statement-breakpoint
-- As before (1405): also right after the verdict on a corrected response.
CREATE OR REPLACE FUNCTION app.meta_form_event(p_form uuid, p_event_id text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('event', app.meta_form_event_name(x.id))
  FROM public.form_submissions x
  WHERE x.form_id = p_form AND p_event_id IS NOT NULL AND x.tracking ->> 'event_id' = left(p_event_id, 200)
    AND greatest(x.created_at, x.ai_checked_at) > now() - interval '10 minutes'
  ORDER BY x.created_at DESC LIMIT 1;
$$;
--> statement-breakpoint
-- As before (0116), once there's a verdict; rejected ones 15 minutes later, so the person can fix their answers first.
CREATE OR REPLACE FUNCTION app.form_notifications_due(p_limit int)
RETURNS TABLE (submission_id uuid, agency_id uuid, sub_account_id uuid, form_id uuid, form_name text, account_name text, contact_id uuid,
  answers jsonb, disqualified boolean, created_at timestamptz, recipients text[])
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  WITH claimed AS (
    UPDATE public.form_submissions s SET notified_at = now()
    WHERE s.id IN (
      SELECT x.id FROM public.form_submissions x JOIN public.forms f ON f.id = x.form_id
      WHERE x.notified_at IS NULL AND greatest(x.created_at, x.ai_checked_at) > now() - interval '1 day'
        AND (x.ai_check IS NULL OR x.ai_check IN ('approved', 'skipped') OR (x.ai_check = 'rejected' AND x.ai_checked_at < now() - interval '15 minutes'))
        AND jsonb_typeof(f.settings -> 'notify' -> 'userIds') = 'array'
        AND jsonb_array_length(f.settings -> 'notify' -> 'userIds') > 0
      ORDER BY x.created_at
      LIMIT greatest(1, least(coalesce(p_limit, 50), 200))
      FOR UPDATE OF x SKIP LOCKED)
    RETURNING s.*)
  SELECT c.id, c.agency_id, c.sub_account_id, c.form_id, f.name, sa.name, c.contact_id,
    c.answers || CASE c.ai_check
      WHEN 'rejected' THEN jsonb_build_array(jsonb_build_object('label', 'AI check', 'value',
        'Not passed. ' || coalesce((SELECT string_agg(concat_ws(': ', r ->> 'label', r ->> 'reason'), ' ') FROM jsonb_array_elements(c.ai_reasons) r), '')
        || ' If this is a good lead, open the response and press Approve anyway.'))
      WHEN 'skipped' THEN '[{"label": "AI check", "value": "Skipped (the lead was let through)"}]'::jsonb
      WHEN 'approved' THEN '[{"label": "AI check", "value": "Passed"}]'::jsonb
      ELSE '[]'::jsonb END,
    c.disqualified, c.created_at,
    coalesce((
      SELECT array_agg(DISTINCT p.email ORDER BY p.email)
      FROM jsonb_array_elements_text(f.settings -> 'notify' -> 'userIds') u(id)
      JOIN public.profiles p ON p.id::text = u.id
      WHERE p.email IS NOT NULL AND app.can_host_for(c.sub_account_id, p.id)), '{}'::text[])
  FROM claimed c
  JOIN public.forms f ON f.id = c.form_id
  JOIN public.sub_accounts sa ON sa.id = c.sub_account_id;
$$;
--> statement-breakpoint
-- As before (0212), only for responses that passed (or were let through).
CREATE OR REPLACE FUNCTION app.form_confirmations_due(p_limit int)
RETURNS TABLE (submission_id uuid, sub_account_id uuid, form_id uuid, form_name text, account_name text, contact_id uuid,
  email text, first_name text, last_name text, answers jsonb, subject text, body text)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  WITH claimed AS (
    UPDATE public.form_submissions s SET confirmed_at = now()
    WHERE s.id IN (
      SELECT x.id FROM public.form_submissions x JOIN public.forms f ON f.id = x.form_id
      WHERE x.confirmed_at IS NULL AND greatest(x.created_at, x.ai_checked_at) > now() - interval '30 minutes'
        AND coalesce(x.ai_check, 'approved') IN ('approved', 'skipped')
        AND f.settings -> 'confirmation' ->> 'enabled' = 'true'
      ORDER BY x.created_at
      LIMIT greatest(1, least(coalesce(p_limit, 50), 200))
      FOR UPDATE OF x SKIP LOCKED)
    RETURNING s.*)
  SELECT c.id, c.sub_account_id, c.form_id, f.name, sa.name, c.contact_id, ct.email, ct.first_name, ct.last_name, c.answers,
    f.settings -> 'confirmation' ->> 'subject', f.settings -> 'confirmation' ->> 'body'
  FROM claimed c
  JOIN public.forms f ON f.id = c.form_id
  JOIN public.sub_accounts sa ON sa.id = c.sub_account_id
  JOIN public.contacts ct ON ct.id = c.contact_id AND ct.sub_account_id = c.sub_account_id
  WHERE NOT c.disqualified
    AND coalesce(ct.email, '') <> '' AND ct.email_status = 'ok'
    AND coalesce(f.settings -> 'confirmation' ->> 'subject', '') <> ''
    AND coalesce(f.settings -> 'confirmation' ->> 'body', '') <> ''
    -- One per person per form an hour: earlier ones (this statement sees the table before the claim)
    -- and earlier ones in this same batch.
    AND NOT EXISTS (SELECT 1 FROM public.form_submissions o
      WHERE o.form_id = c.form_id AND o.contact_id = c.contact_id AND o.id <> c.id AND NOT o.disqualified
        AND o.confirmed_at > now() - interval '1 hour')
    AND NOT EXISTS (SELECT 1 FROM claimed o
      WHERE o.form_id = c.form_id AND o.contact_id = c.contact_id AND NOT o.disqualified
        AND (o.created_at, o.id) < (c.created_at, c.id));
$$;
--> statement-breakpoint
-- Internal: everything "submitted" means, once a response passed or was let through: the form's tags (and the scored
-- outcome's), ai-approved instead of ai-rejected, "Form submitted" and "Passed the AI check" automations, and the Lead.
CREATE FUNCTION app.form_ai_pass(p_submission uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record; f record; v_tags text[]; v_scoring jsonb; v_outcome jsonb; v_name text;
BEGIN
  SELECT * INTO s FROM public.form_submissions WHERE id = p_submission;
  SELECT * INTO f FROM public.forms WHERE id = s.form_id;
  IF s.contact_id IS NOT NULL THEN
    v_scoring := CASE WHEN f.settings -> 'scoring' ->> 'enabled' = 'true' THEN f.settings -> 'scoring' END;
    v_outcome := CASE WHEN coalesce(s.meta ->> 'survey_outcome', '') ~ '^[0-9]$' THEN v_scoring -> 'outcomes' -> ((s.meta ->> 'survey_outcome')::int) -> 'tags' END;
    SELECT coalesce(array_agg(DISTINCT t), '{}') INTO v_tags
    FROM jsonb_array_elements_text(coalesce(f.settings -> 'tags', '[]'::jsonb) || CASE WHEN jsonb_typeof(v_outcome) = 'array' THEN v_outcome ELSE '[]'::jsonb END
      || CASE WHEN s.ai_check = 'approved' THEN '["ai-approved"]'::jsonb ELSE '[]'::jsonb END) t
    WHERE length(t) BETWEEN 1 AND 50;
    UPDATE public.contacts c SET tags = ARRAY(SELECT DISTINCT x FROM unnest(c.tags || v_tags) x WHERE x <> 'ai-rejected')
    WHERE c.id = s.contact_id AND c.sub_account_id = s.sub_account_id;
    INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
    VALUES (s.agency_id, s.sub_account_id, s.contact_id, left('AI check on "' || f.name || '": '
      || CASE WHEN s.ai_approved_at IS NOT NULL THEN 'approved by the team.' WHEN s.ai_check = 'approved' THEN 'passed.' ELSE 'skipped, so the lead was let through.' END, 1000));
    PERFORM app.enroll_contact(s.sub_account_id, s.contact_id, 'form_submitted', s.form_id::text, NULL);
    IF s.ai_check = 'approved' THEN PERFORM app.enroll_contact(s.sub_account_id, s.contact_id, 'form_ai_approved', s.form_id::text, NULL); END IF;
  END IF;
  v_name := app.meta_form_event_name(s.id);
  IF v_name IS NOT NULL THEN
    PERFORM app.queue_meta_auto_event(s.sub_account_id, 'lead', v_name, 'form', s.id, s.contact_id, NULL, now(), 'form', s.form_id);
  END IF;
END; $$;
--> statement-breakpoint
-- The response that just came in and waits for its verdict, with what the AI needs (the sealed key is opened by the
-- server). Someone who already used up their 3 fixes on this form in the last day is turned away without asking the AI.
CREATE FUNCTION app.form_ai_begin(p_form uuid, p_contact uuid, p_submission uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record; f record; p record; k record; v_plan text; v_used bigint; v_business text;
BEGIN
  IF p_submission IS NOT NULL THEN
    SELECT * INTO s FROM public.form_submissions x WHERE x.id = p_submission AND x.form_id = p_form AND x.ai_check = 'pending' FOR UPDATE;
  ELSE
    SELECT * INTO s FROM public.form_submissions x
    WHERE x.form_id = p_form AND x.contact_id IS NOT DISTINCT FROM p_contact AND x.ai_check = 'pending' AND x.created_at > now() - interval '2 minutes'
    ORDER BY x.created_at DESC LIMIT 1 FOR UPDATE;
  END IF;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO f FROM public.forms WHERE id = s.form_id;
  IF p_submission IS NULL AND s.contact_id IS NOT NULL THEN
    SELECT x.ai_check, x.ai_attempts, x.ai_reasons INTO p FROM public.form_submissions x
    WHERE x.form_id = s.form_id AND x.contact_id = s.contact_id AND x.id <> s.id AND x.ai_check IS NOT NULL AND x.ai_check <> 'pending'
      AND x.created_at > now() - interval '24 hours'
    ORDER BY x.created_at DESC LIMIT 1;
    IF FOUND AND p.ai_check = 'rejected' THEN
      IF p.ai_attempts >= 3 THEN
        UPDATE public.form_submissions SET ai_check = 'rejected', ai_attempts = 3, ai_reasons = p.ai_reasons, ai_checked_at = now() WHERE id = s.id;
        RETURN jsonb_build_object('submission_id', s.id, 'locked', true);
      END IF;
      UPDATE public.form_submissions SET ai_attempts = p.ai_attempts + 1 WHERE id = s.id;
      s.ai_attempts := p.ai_attempts + 1;
    END IF;
  END IF;
  SELECT r.* INTO k FROM app.ai_key_resolve(s.sub_account_id, NULL) r;
  SELECT ag.plan, sa.name INTO v_plan, v_business FROM public.sub_accounts sa JOIN public.agencies ag ON ag.id = sa.agency_id WHERE sa.id = s.sub_account_id;
  SELECT coalesce(sum(u.quantity), 0) INTO v_used FROM public.usage_events u
  WHERE u.agency_id = s.agency_id AND u.meter = 'ai_requests' AND u.occurred_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  RETURN jsonb_build_object('submission_id', s.id, 'locked', false, 'attempts', s.ai_attempts, 'form_name', f.name, 'business', v_business,
    'instructions', coalesce(f.settings -> 'aiCheck' ->> 'instructions', ''),
    'provider', k.provider, 'model', k.model, 'encrypted_key', k.encrypted_key, 'plan', v_plan, 'ai_used', v_used);
END; $$;
--> statement-breakpoint
-- The verdict on a waiting response: 'approved', 'skipped' or 'rejected' (with the reasons). Once per check.
CREATE FUNCTION app.form_ai_result(p_submission uuid, p_status text, p_reasons jsonb, p_note text, p_provider text, p_model text, p_tokens int) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record; v_form text;
BEGIN
  IF p_status NOT IN ('approved', 'skipped', 'rejected') THEN RAISE EXCEPTION 'unknown verdict' USING ERRCODE = '22023'; END IF;
  SELECT * INTO s FROM public.form_submissions WHERE id = p_submission FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF p_provider IS NOT NULL THEN
    INSERT INTO public.usage_events (agency_id, sub_account_id, meter, quantity, metadata)
    VALUES (s.agency_id, s.sub_account_id, 'ai_requests', 1, jsonb_build_object('provider', p_provider, 'model', p_model, 'feature', 'form_ai_check'));
    IF coalesce(p_tokens, 0) > 0 THEN
      INSERT INTO public.usage_events (agency_id, sub_account_id, meter, quantity, metadata)
      VALUES (s.agency_id, s.sub_account_id, 'ai_tokens', p_tokens, jsonb_build_object('provider', p_provider));
    END IF;
  END IF;
  IF s.ai_check IS DISTINCT FROM 'pending' THEN RETURN jsonb_build_object('status', s.ai_check, 'attempts', s.ai_attempts); END IF;
  UPDATE public.form_submissions SET ai_check = p_status, ai_checked_at = now(), ai_note = left(p_note, 40),
    ai_reasons = CASE WHEN p_status = 'rejected' AND jsonb_typeof(p_reasons) = 'array' THEN p_reasons ELSE '[]'::jsonb END
  WHERE id = s.id;
  IF p_status <> 'rejected' THEN
    PERFORM app.form_ai_pass(s.id);
  ELSE
    SELECT f.name INTO v_form FROM public.forms f WHERE f.id = s.form_id;
    IF s.contact_id IS NOT NULL THEN
      UPDATE public.contacts c SET tags = ARRAY(SELECT DISTINCT x FROM unnest(c.tags || '{ai-rejected}'::text[]) x WHERE x <> 'ai-approved')
      WHERE c.id = s.contact_id AND c.sub_account_id = s.sub_account_id;
      INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
      VALUES (s.agency_id, s.sub_account_id, s.contact_id, left('AI check on "' || v_form || '": not passed.'
        || coalesce(E'\n\n' || (SELECT string_agg(concat_ws(': ', r ->> 'label', r ->> 'reason'), E'\n') FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_reasons) = 'array' THEN p_reasons ELSE '[]'::jsonb END) r), ''), 5000));
      -- Once per response: later fixes that still don't pass don't start the automation again.
      IF s.ai_attempts = 0 THEN PERFORM app.enroll_contact(s.sub_account_id, s.contact_id, 'form_ai_rejected', s.form_id::text, NULL); END IF;
    END IF;
    -- A separate event, never Lead (once per response: queue_meta_auto_event).
    PERFORM app.queue_meta_auto_event(s.sub_account_id, 'lead', 'LeadRejected', 'form', s.id, s.contact_id, 'rejected:' || s.id::text, now(), 'form', s.form_id);
  END IF;
  RETURN jsonb_build_object('status', p_status, 'attempts', s.ai_attempts);
END; $$;
--> statement-breakpoint
-- The rejected response someone is fixing (after the server checked their signed link): only while it can be fixed.
CREATE FUNCTION app.form_ai_fixable(p_submission uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('form_id', s.form_id, 'contact_id', s.contact_id, 'answers', s.answers, 'status', s.ai_check, 'attempts', s.ai_attempts)
  FROM public.form_submissions s WHERE s.id = p_submission AND s.created_at > now() - interval '1 day';
$$;
--> statement-breakpoint
-- The corrected answers on the same response and contact, which then waits for its verdict again. At most 3 times. The
-- email only replaces one this same response made the contact with, so a form can't change someone else's contact.
CREATE FUNCTION app.form_ai_resubmit(p_submission uuid, p_contact jsonb, p_custom jsonb, p_answers jsonb, p_meta jsonb, p_disqualified boolean, p_tracking jsonb)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  s record; f record; c record; v_custom jsonb; v_other uuid; v_tags text[]; v_summary text; v_scoring jsonb;
  v_email text := nullif(lower(trim(p_contact ->> 'email')), '');
  v_phone text := nullif(trim(p_contact ->> 'phone'), '');
  v_first text := left(nullif(trim(p_contact ->> 'first_name'), ''), 100);
  v_last text := left(nullif(trim(p_contact ->> 'last_name'), ''), 100);
  v_company text := left(nullif(trim(p_contact ->> 'company_name'), ''), 200);
BEGIN
  IF pg_column_size(p_answers) > 50000 OR pg_column_size(p_custom) > 50000 OR pg_column_size(p_meta) > 5000 THEN
    RAISE EXCEPTION 'submission too large' USING ERRCODE = '22001';
  END IF;
  SELECT * INTO s FROM public.form_submissions WHERE id = p_submission AND created_at > now() - interval '1 day' FOR UPDATE;
  IF NOT FOUND OR s.ai_check IS DISTINCT FROM 'rejected' OR s.disqualified OR s.ai_attempts >= 3 THEN
    RAISE EXCEPTION 'these answers can''t be changed any more' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO f FROM public.forms WHERE id = s.form_id AND status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION 'form not available' USING ERRCODE = 'P0002'; END IF;
  v_scoring := CASE WHEN f.settings -> 'scoring' ->> 'enabled' = 'true' THEN f.settings -> 'scoring' END;
  SELECT coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) INTO v_custom
  FROM jsonb_each(coalesce(p_custom, '{}'::jsonb)
    || CASE WHEN nullif(v_scoring ->> 'scoreFieldKey', '') IS NOT NULL AND coalesce(p_meta ->> 'survey_score', '') ~ '^-?[0-9]{1,7}$'
         THEN jsonb_build_object(v_scoring ->> 'scoreFieldKey', (p_meta ->> 'survey_score')::int) ELSE '{}'::jsonb END) e
  WHERE EXISTS (SELECT 1 FROM public.custom_field_definitions d WHERE d.sub_account_id = f.sub_account_id AND d.object = 'contact' AND d.key = e.key);
  -- A corrected answer that turns out to disqualify them: the form's disqualify tags, as on a first response.
  SELECT coalesce(array_agg(DISTINCT t), '{}') INTO v_tags
  FROM jsonb_array_elements_text(CASE WHEN jsonb_array_length(coalesce(f.settings -> 'disqualify' -> 'tags', '[]'::jsonb)) > 0
    THEN f.settings -> 'disqualify' -> 'tags' ELSE '["disqualified"]'::jsonb END) t
  WHERE coalesce(p_disqualified, false) AND length(t) BETWEEN 1 AND 50;

  SELECT * INTO c FROM public.contacts WHERE id = s.contact_id AND sub_account_id = s.sub_account_id FOR UPDATE;
  IF FOUND THEN
    SELECT x.id INTO v_other FROM public.contacts x WHERE x.sub_account_id = s.sub_account_id AND x.id <> c.id AND v_email IS NOT NULL AND lower(x.email) = v_email LIMIT 1;
    UPDATE public.contacts SET
      first_name = coalesce(v_first, c.first_name),
      last_name = CASE WHEN v_first IS NOT NULL THEN v_last ELSE coalesce(v_last, c.last_name) END,
      email = CASE WHEN v_email IS NULL OR v_other IS NOT NULL THEN c.email WHEN c.created_at = s.created_at THEN v_email ELSE coalesce(c.email, v_email) END,
      phone = coalesce(v_phone, c.phone),
      company_name = coalesce(v_company, c.company_name),
      tags = ARRAY(SELECT DISTINCT unnest(c.tags || v_tags)),
      custom_fields = c.custom_fields || v_custom
    WHERE id = c.id;
    SELECT string_agg((a ->> 'label') || ': ' || CASE WHEN (a ->> 'value') LIKE 'signature:v1:%' THEN 'Signed (drawn signature, see the response)' ELSE left(a ->> 'value', 500) END, E'\n') INTO v_summary
    FROM jsonb_array_elements(coalesce(p_answers, '[]'::jsonb)) a;
    INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
    VALUES (s.agency_id, s.sub_account_id, c.id, left('Corrected their answers on the form "' || f.name || '"' || coalesce(E'\n\n' || v_summary, ''), 10000));
  END IF;

  UPDATE public.form_submissions SET
    answers = coalesce(p_answers, '[]'::jsonb),
    meta = (s.meta - 'survey_score' - 'survey_outcome') || jsonb_strip_nulls(jsonb_build_object('survey_score', p_meta -> 'survey_score', 'survey_outcome', p_meta -> 'survey_outcome')),
    -- The browser's Meta event on a pass uses this try's event id: the server's must be the same.
    tracking = s.tracking || CASE WHEN app.clean_tracking(p_tracking) ? 'event_id' THEN jsonb_build_object('event_id', app.clean_tracking(p_tracking) -> 'event_id') ELSE '{}'::jsonb END,
    disqualified = coalesce(p_disqualified, false),
    ai_attempts = s.ai_attempts + 1,
    ai_checked_at = now(),
    ai_check = CASE WHEN coalesce(p_disqualified, false) THEN 'rejected' ELSE 'pending' END
  WHERE id = s.id;
  RETURN s.contact_id;
END; $$;
--> statement-breakpoint
-- Responses whose check never finished (the server stopped halfway): let through after 2 minutes, so no lead is lost.
CREATE FUNCTION app.form_ai_release_stuck(p_limit int) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; v_n int := 0;
BEGIN
  FOR r IN SELECT x.id FROM public.form_submissions x
    WHERE x.ai_check = 'pending' AND greatest(x.created_at, x.ai_checked_at) < now() - interval '2 minutes'
    ORDER BY x.created_at LIMIT greatest(1, least(coalesce(p_limit, 50), 200)) FOR UPDATE SKIP LOCKED
  LOOP
    PERFORM app.form_ai_result(r.id, 'skipped', '[]'::jsonb, 'interrupted', NULL, NULL, 0);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END; $$;
--> statement-breakpoint
-- "Approve anyway" (the team, from the response): the lead passes as if the AI had said yes. True when it did.
CREATE FUNCTION app.form_ai_approve(p_submission uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record;
BEGIN
  SELECT * INTO s FROM public.form_submissions WHERE id = p_submission FOR UPDATE;
  IF NOT FOUND OR NOT app.has_module(s.sub_account_id, 'funnels') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF s.ai_check IS DISTINCT FROM 'rejected' THEN RETURN false; END IF;
  -- They get their own email with the next step, so the form's confirmation email isn't sent on top.
  UPDATE public.form_submissions SET ai_check = 'approved', ai_approved_by = (SELECT p.id FROM public.profiles p WHERE p.id = auth.uid()), ai_approved_at = now(), ai_checked_at = now(),
    disqualified = false, confirmed_at = coalesce(confirmed_at, now())
  WHERE id = s.id;
  PERFORM app.form_ai_pass(s.id);
  RETURN true;
END; $$;
--> statement-breakpoint
-- Booking pages behind an AI-checked form (docs/CALENDARS.md "Only for people who passed the AI check"): the account's
-- active forms with the check on, and the calendar's booking menus. No rows for most accounts, so it costs nothing.
CREATE FUNCTION app.form_ai_gate_forms(p_calendar uuid) RETURNS TABLE (form_id uuid, sub_account_id uuid, redirects text[], on_page boolean, menu_ids text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT f.id, f.sub_account_id,
    array_remove(ARRAY[f.settings ->> 'redirectUrl'] || ARRAY(
      SELECT o ->> 'redirectUrl' FROM jsonb_array_elements(CASE WHEN f.settings -> 'scoring' ->> 'enabled' = 'true' AND jsonb_typeof(f.settings -> 'scoring' -> 'outcomes') = 'array'
        THEN f.settings -> 'scoring' -> 'outcomes' ELSE '[]'::jsonb END) o), NULL),
    -- The form and the calendar on the same published page: the form comes first there too.
    EXISTS (SELECT 1 FROM public.pages p WHERE p.sub_account_id = f.sub_account_id AND p.published_content IS NOT NULL
      AND strpos(p.published_content::text, f.id::text) > 0 AND strpos(p.published_content::text, c.id::text) > 0),
    ARRAY(SELECT m.id::text FROM public.booking_menus m WHERE m.sub_account_id = c.sub_account_id AND c.id = ANY (m.calendar_ids))
  FROM public.calendars c JOIN public.forms f ON f.sub_account_id = c.sub_account_id
  WHERE c.id = p_calendar AND f.status = 'active' AND coalesce(f.settings -> 'aiCheck' ->> 'enabled', '') = 'true';
$$;
--> statement-breakpoint
-- Whether the person's latest finished response to one of these forms passed (or was let through, or came before the
-- check was turned on). Asked after the server checked their signed link.
CREATE FUNCTION app.form_ai_passed(p_contact uuid, p_sub uuid, p_forms uuid[]) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((SELECT NOT s.disqualified AND coalesce(s.ai_check, 'approved') IN ('approved', 'skipped')
    FROM public.form_submissions s
    WHERE s.contact_id = p_contact AND s.sub_account_id = p_sub AND s.form_id = ANY (p_forms) AND s.ai_check IS DISTINCT FROM 'pending'
    ORDER BY greatest(s.created_at, s.ai_approved_at) DESC LIMIT 1), false);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.form_ai_pass(uuid), app.form_ai_approve(uuid), app.form_ai_begin(uuid, uuid, uuid), app.form_ai_result(uuid, text, jsonb, text, text, text, int), app.form_ai_fixable(uuid),
  app.form_ai_resubmit(uuid, jsonb, jsonb, jsonb, jsonb, boolean, jsonb), app.form_ai_release_stuck(int), app.form_ai_gate_forms(uuid), app.form_ai_passed(uuid, uuid, uuid[]) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.form_ai_begin(uuid, uuid, uuid), app.form_ai_result(uuid, text, jsonb, text, text, text, int), app.form_ai_fixable(uuid),
  app.form_ai_resubmit(uuid, jsonb, jsonb, jsonb, jsonb, boolean, jsonb), app.form_ai_release_stuck(int), app.form_ai_gate_forms(uuid), app.form_ai_passed(uuid, uuid, uuid[]) TO app_service;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.form_ai_approve(uuid) TO authenticated;
--> statement-breakpoint
-- A corrected response is read and saved by the server in one go; the booking gate reads the page a form leads to.
GRANT EXECUTE ON FUNCTION app.get_public_form(uuid), app.get_published_page(uuid, text) TO app_service;
