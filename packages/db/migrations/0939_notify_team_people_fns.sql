-- "Notify team" (docs/AUTOMATIONS-MCP.md, notify_team): who to tell, in any mix. One row per person (the first reason
-- wins), with their email (NULL when they have none: the runner logs and skips them) and the phone and time zone they
-- saved on My profile (user_preferences: phone, timeZone; NULL when not set). Only people who work in the account
-- (active memberships at the account or agency level) can be picked by name.
CREATE FUNCTION app.workflow_notify_people(p_id uuid, p_kinds text[], p_user_ids uuid[])
RETURNS TABLE (user_id uuid, email text, name text, reason text, phone text, time_zone text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e record;
  v_host uuid;
BEGIN
  SELECT en.contact_id, en.sub_account_id, en.agency_id INTO e FROM public.workflow_enrollments en WHERE en.id = p_id;
  IF NOT FOUND THEN RETURN; END IF;
  IF 'host' = ANY (p_kinds) THEN v_host := app.workflow_closer(p_id); END IF;
  RETURN QUERY
  WITH picked AS (
    SELECT x.uid, x.why, x.ord FROM (
      SELECT m.user_id AS uid, 'admin'::text AS why, 1 AS ord FROM public.sub_account_members m
      WHERE 'admins' = ANY (p_kinds) AND m.sub_account_id = e.sub_account_id AND m.role = 'admin'
      UNION ALL
      SELECT am.user_id, 'admin', 1 FROM public.agency_members am
      WHERE 'admins' = ANY (p_kinds) AND am.agency_id = e.agency_id AND am.role = 'owner'
      UNION ALL
      SELECT v_host, 'host', 2 WHERE v_host IS NOT NULL
      UNION ALL
      SELECT c.owner_user_id, 'owner', 3 FROM public.contacts c
      WHERE 'owner' = ANY (p_kinds) AND c.id = e.contact_id AND c.owner_user_id IS NOT NULL
      UNION ALL
      SELECT u, 'member', 4 FROM unnest(coalesce(p_user_ids, '{}'::uuid[])) u
      WHERE 'members' = ANY (p_kinds) AND EXISTS (
        SELECT 1 FROM public.memberships ms WHERE ms.user_id = u AND ms.agency_id = e.agency_id AND ms.status = 'active'
          AND (ms.sub_account_id = e.sub_account_id OR ms.sub_account_id IS NULL))
    ) x),
  one AS (SELECT DISTINCT ON (p.uid) p.uid, p.why, p.ord FROM picked p ORDER BY p.uid, p.ord)
  SELECT o.uid, nullif(btrim(pr.email), ''), coalesce(nullif(btrim(pr.full_name), ''), pr.email, 'Team member'), o.why,
    nullif(btrim(up.prefs ->> 'phone'), ''), nullif(btrim(up.prefs ->> 'timeZone'), '')
  FROM one o JOIN public.profiles pr ON pr.id = o.uid
  LEFT JOIN public.user_preferences up ON up.user_id = o.uid
  ORDER BY o.ord, 3
  LIMIT 30;
END; $$;
--> statement-breakpoint

-- What "Notify team" can say about this run: the appointment it's about (for appointment triggers the one that fired
-- it, the same match as app.workflow_closer; else the contact's next booked one) and the lead's latest answers (the
-- form submission behind a form trigger, else their latest within a day of the run starting; plus the booking's
-- questions). The app formats times in the host's own time zone (My profile), else the calendar's, else the account's.
CREATE FUNCTION app.workflow_notify_context(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e record;
  v_type text;
  v_appt jsonb;
  v_form jsonb;
BEGIN
  SELECT en.contact_id, en.sub_account_id, en.enrolled_at, w.trigger INTO e
  FROM public.workflow_enrollments en JOIN public.workflows w ON w.id = en.workflow_id
  WHERE en.id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_type := coalesce(e.trigger ->> 'type', '');

  IF v_type IN ('appointment_booked', 'appointment_rescheduled', 'appointment_cancelled', 'appointment_no_show', 'appointment_completed') THEN
    SELECT jsonb_build_object('starts_at', a.starts_at, 'timezone', c.timezone, 'calendar', c.name, 'location', c.location,
        'meeting_url', a.meeting_url, 'status', a.status, 'answers', a.answers,
        'host_name', (SELECT coalesce(nullif(p.full_name, ''), p.email) FROM public.profiles p WHERE p.id = coalesce(a.assigned_user_id, c.owner_user_id)),
        'host_time_zone', (SELECT nullif(btrim(up.prefs ->> 'timeZone'), '') FROM public.user_preferences up WHERE up.user_id = coalesce(a.assigned_user_id, c.owner_user_id)))
      INTO v_appt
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
  END IF;
  IF v_appt IS NULL THEN
    SELECT jsonb_build_object('starts_at', a.starts_at, 'timezone', c.timezone, 'calendar', c.name, 'location', c.location,
        'meeting_url', a.meeting_url, 'status', a.status, 'answers', a.answers,
        'host_name', (SELECT coalesce(nullif(p.full_name, ''), p.email) FROM public.profiles p WHERE p.id = coalesce(a.assigned_user_id, c.owner_user_id)),
        'host_time_zone', (SELECT nullif(btrim(up.prefs ->> 'timeZone'), '') FROM public.user_preferences up WHERE up.user_id = coalesce(a.assigned_user_id, c.owner_user_id)))
      INTO v_appt
    FROM public.appointments a
    JOIN public.calendars c ON c.id = a.calendar_id AND c.sub_account_id = a.sub_account_id
    WHERE a.sub_account_id = e.sub_account_id AND a.contact_id = e.contact_id AND a.status IN ('booked', 'pending_payment')
      AND a.ends_at > now()
    ORDER BY a.starts_at ASC
    LIMIT 1;
  END IF;

  SELECT jsonb_build_object('form', f.name, 'answers', s.answers) INTO v_form
  FROM public.form_submissions s JOIN public.forms f ON f.id = s.form_id
  WHERE s.sub_account_id = e.sub_account_id AND s.contact_id = e.contact_id
    AND (v_type <> 'form_submitted' OR app.trigger_ref_ok(e.trigger, 'formId', s.form_id::text))
    AND s.created_at BETWEEN e.enrolled_at - interval '1 day' AND e.enrolled_at + interval '1 minute'
  ORDER BY s.created_at DESC
  LIMIT 1;

  RETURN jsonb_build_object('appointment', v_appt, 'form', v_form);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_notify_people(uuid, text[], uuid[]), app.workflow_notify_context(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_notify_people(uuid, text[], uuid[]), app.workflow_notify_context(uuid) TO app_service;
