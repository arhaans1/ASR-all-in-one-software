-- More "Email event" automations (GHL's email events): besides the first open and the first click, an email that hard
-- bounced, one marked as spam, and the contact unsubscribing from marketing email.
--   ses_event: 0326's, with the contact and "which email" worked out once up front and a hard bounce / complaint (the
--     first for that email) starting "bounced" / "complained" automations with the same filters.
--   unsubscribe_contact: 0034's, and the first unsubscribe starts "unsubscribed" automations (no email is known, so only
--     "any email" ones).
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
  -- Whose email it was, and which email (a broadcast and its template, or an automation's "Send email" step and its
  -- template), for "Email event" automations.
  IF p_type IN ('Open', 'Click', 'Bounce', 'Complaint') THEN
    SELECT cv.contact_id INTO v_contact FROM public.conversations cv WHERE cv.id = m.conversation_id;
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
  END IF;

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

  -- "Email event" automations: the first open (a click counts as one) and the first click of each email, and a hard
  -- bounce or spam complaint (once per email).
  IF v_contact IS NOT NULL THEN
    IF p_type IN ('Open', 'Click') AND m.opened_at IS NULL THEN
      PERFORM app.enroll_contact(m.sub_account_id, v_contact, 'email_event', (v_ref || jsonb_build_object('event', 'opened'))::text, NULL);
    END IF;
    IF p_type = 'Click' AND m.clicked_at IS NULL THEN
      PERFORM app.enroll_contact(m.sub_account_id, v_contact, 'email_event', (v_ref || jsonb_build_object('event', 'clicked'))::text, NULL);
    END IF;
    IF v_changed AND v_col IN ('bounced', 'complained') THEN
      PERFORM app.enroll_contact(m.sub_account_id, v_contact, 'email_event', (v_ref || jsonb_build_object('event', v_col))::text, NULL);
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
CREATE OR REPLACE FUNCTION app.unsubscribe_contact(p_contact_id uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record; v_was timestamptz;
BEGIN
  SELECT unsubscribed_at INTO v_was FROM public.contacts WHERE id = p_contact_id;
  UPDATE public.contacts SET unsubscribed_at = coalesce(unsubscribed_at, now()) WHERE id = p_contact_id RETURNING * INTO c;
  IF c IS NULL THEN RETURN NULL; END IF;
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
  SELECT c.agency_id, c.sub_account_id, c.id, 'Unsubscribed from marketing email'
  WHERE NOT EXISTS (SELECT 1 FROM public.contact_notes n WHERE n.contact_id = c.id AND n.body = 'Unsubscribed from marketing email');
  IF v_was IS NULL THEN
    PERFORM app.enroll_contact(c.sub_account_id, c.id, 'email_event',
      jsonb_build_object('event', 'unsubscribed', 'broadcastId', '', 'workflowId', '', 'stepId', '', 'templateId', '')::text, NULL);
  END IF;
  RETURN (SELECT name FROM public.sub_accounts WHERE id = c.sub_account_id);
END; $$;
