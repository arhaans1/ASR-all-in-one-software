-- "Send WhatsApp (QR)" steps can send from the booked closer's number: the team member the contact's appointment is
-- assigned to (else the calendar's owner), so prospects hear from their closer even when someone else owns the contact.

-- Which number sends (0264): a person's number given with the message (a booking's team member, or the step's closer)
-- now comes before "the contact owner's number first". No caller passed both before this, so nothing else changes.
CREATE OR REPLACE FUNCTION app.whatsapp_qr_route(p_message_id uuid, p_channel_id uuid, p_user_id uuid, p_owner_first boolean)
RETURNS TABLE (channel_id uuid, default_id uuid, default_linked boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  m record;
  v_default uuid;
  v_linked boolean;
BEGIN
  SELECT x.sub_account_id, x.sent_by, x.messaging_channel_id AS picked, c.whatsapp_qr_channel_id AS sticky, ct.owner_user_id AS contact_owner
  INTO m
  FROM public.messages x
  JOIN public.conversations c ON c.id = x.conversation_id
  LEFT JOIN public.contacts ct ON ct.id = c.contact_id
  WHERE x.id = p_message_id;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT q.id, coalesce(q.settings ->> 'status' = 'connected', false) INTO v_default, v_linked
  FROM public.messaging_channels q WHERE q.sub_account_id = m.sub_account_id AND q.kind = 'whatsapp_qr' AND q.is_default;
  RETURN QUERY
  SELECT (
    SELECT q.id
    FROM (VALUES (1, coalesce(p_channel_id, m.picked), NULL::uuid),
                 (2, NULL::uuid, p_user_id),
                 (3, NULL::uuid, CASE WHEN p_owner_first THEN m.contact_owner END),
                 (4, m.sticky, NULL::uuid),
                 (5, NULL::uuid, m.contact_owner),
                 (6, NULL::uuid, m.sent_by),
                 (7, v_default, NULL::uuid)) AS c(ord, ch, usr)
    JOIN public.messaging_channels q
      ON q.sub_account_id = m.sub_account_id AND q.kind = 'whatsapp_qr' AND q.settings ->> 'status' = 'connected'
     AND (q.id = c.ch OR (c.ch IS NULL AND c.usr IS NOT NULL AND q.owner_user_id = c.usr))
    ORDER BY c.ord
    LIMIT 1), v_default, coalesce(v_linked, false);
END; $$;
--> statement-breakpoint

-- The booked closer of a workflow run: the appointment's team member (appointments.assigned_user_id), else its
-- calendar's owner. Which appointment: the one that started the run (an "Appointment …" trigger: that contact's
-- appointment on the trigger's calendars whose event time is closest to when the run started, within a day), else the
-- contact's next upcoming booked appointment, else their most recent one. NULL when there's none.
CREATE FUNCTION app.workflow_closer(p_id uuid) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e record;
  v_type text;
  v_user uuid;
BEGIN
  SELECT en.contact_id, en.sub_account_id, en.enrolled_at, w.trigger INTO e
  FROM public.workflow_enrollments en JOIN public.workflows w ON w.id = en.workflow_id
  WHERE en.id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_type := coalesce(e.trigger ->> 'type', '');

  IF v_type IN ('appointment_booked', 'appointment_rescheduled', 'appointment_cancelled', 'appointment_no_show', 'appointment_completed') THEN
    SELECT coalesce(a.assigned_user_id, c.owner_user_id) INTO v_user
    FROM public.appointments a
    JOIN public.calendars c ON c.id = a.calendar_id AND c.sub_account_id = a.sub_account_id
    CROSS JOIN LATERAL (SELECT CASE v_type
        WHEN 'appointment_booked' THEN a.created_at
        WHEN 'appointment_rescheduled' THEN coalesce(a.rescheduled_at, a.updated_at)
        ELSE a.updated_at END AS at) t
    WHERE a.sub_account_id = e.sub_account_id AND a.contact_id = e.contact_id
      AND app.trigger_ref_ok(e.trigger, 'calendarId', a.calendar_id::text)
      AND a.status = CASE v_type
        WHEN 'appointment_cancelled' THEN 'cancelled'
        WHEN 'appointment_no_show' THEN 'no_show'
        WHEN 'appointment_completed' THEN 'completed'
        ELSE a.status END
      AND t.at BETWEEN e.enrolled_at - interval '1 day' AND e.enrolled_at + interval '1 minute'
    ORDER BY abs(extract(epoch FROM e.enrolled_at - t.at)) ASC
    LIMIT 1;
    IF v_user IS NOT NULL THEN RETURN v_user; END IF;
  END IF;

  SELECT coalesce(a.assigned_user_id, c.owner_user_id) INTO v_user
  FROM public.appointments a
  JOIN public.calendars c ON c.id = a.calendar_id AND c.sub_account_id = a.sub_account_id
  WHERE a.sub_account_id = e.sub_account_id AND a.contact_id = e.contact_id
    AND a.status IN ('booked', 'pending_payment', 'completed', 'no_show')
    AND coalesce(a.assigned_user_id, c.owner_user_id) IS NOT NULL
  -- Upcoming booked ones first (soonest), then past ones (latest).
  ORDER BY (a.status IN ('booked', 'pending_payment') AND a.ends_at > now()) DESC,
    CASE WHEN a.status IN ('booked', 'pending_payment') AND a.ends_at > now() THEN a.starts_at END ASC,
    a.starts_at DESC
  LIMIT 1;
  RETURN v_user;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_closer(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_closer(uuid) TO app_service;
