-- Webinar watch time (native room): heartbeats per viewing session, the pitch moment, contact
-- fields for follow-ups and "watched X minutes" / "reached the pitch" / "left before the pitch" triggers.

ALTER TABLE public.webinar_watch_sessions ADD CONSTRAINT webinar_watch_sessions_contact_fk FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE public.webinar_watch_sessions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Beats update rows every 30 seconds, so only new and removed sessions are audited (like registrations).
CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.webinar_watch_sessions FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.webinar_watch_sessions FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.webinar_watch_sessions FROM anon, authenticated;
--> statement-breakpoint
CREATE POLICY webinar_watch_sessions_select ON public.webinar_watch_sessions FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'webinars'));
--> statement-breakpoint

-- The pitch moment (seconds into the session): the set time, else the first timed offer, else an
-- offer saved the old way (at a minute). NULL when there's none.
CREATE FUNCTION app.webinar_pitch_seconds(p_webinar_id uuid) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(w.pitch_at_seconds,
    (SELECT min(round((i ->> 'at')::numeric))::int FROM jsonb_array_elements(CASE WHEN jsonb_typeof(w.interactions) = 'array' THEN w.interactions ELSE '[]'::jsonb END) i
     WHERE i ->> 'type' = 'offer' AND jsonb_typeof(i -> 'at') = 'number'),
    CASE WHEN jsonb_typeof(w.offer -> 'atMinute') = 'number' THEN round((w.offer ->> 'atMinute')::numeric * 60)::int END)
  FROM public.webinars w WHERE w.id = p_webinar_id;
$$;
--> statement-breakpoint

-- Puts the watch totals on the contact (custom fields webinar_watch_minutes and webinar_reached_pitch,
-- made in the client account the first time) so If / else steps can branch on them. Only from the
-- contact's most recent webinar.
CREATE FUNCTION app.webinar_sync_watch_fields(p_registration_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record;
BEGIN
  SELECT * INTO r FROM public.webinar_registrations WHERE id = p_registration_id;
  IF NOT FOUND THEN RETURN; END IF;
  INSERT INTO public.custom_field_definitions (agency_id, sub_account_id, object, key, label, type, folder, position)
  VALUES (r.agency_id, r.sub_account_id, 'contact', 'webinar_watch_minutes', 'Webinar watch minutes', 'number', 'Webinars', 900),
         (r.agency_id, r.sub_account_id, 'contact', 'webinar_reached_pitch', 'Webinar reached pitch', 'checkbox', 'Webinars', 901)
  ON CONFLICT (sub_account_id, object, key) DO NOTHING;
  IF NOT EXISTS (SELECT 1 FROM public.webinar_registrations o WHERE o.contact_id = r.contact_id AND o.id <> r.id AND o.last_seen_at > coalesce(r.last_seen_at, '-infinity')) THEN
    UPDATE public.contacts SET custom_fields = coalesce(custom_fields, '{}'::jsonb)
      || jsonb_build_object('webinar_watch_minutes', r.watch_seconds / 60, 'webinar_reached_pitch', r.reached_pitch_at IS NOT NULL)
    WHERE id = r.contact_id;
  END IF;
  UPDATE public.webinar_registrations SET fields_synced_at = now() WHERE id = r.id;
END; $$;
--> statement-breakpoint

-- A heartbeat from the room (withService, after checking the signed room link). p_event: 'play',
-- 'beat' (every ~30 s while the video plays and the page is visible), 'pause', 'end' or 'leave'.
-- p_watched: seconds played since the last beat (capped by the time since the session's last beat),
-- p_position: where the session is (live: seconds since it started; replay: the video position),
-- p_skips: times they jumped ahead since the last beat.
CREATE FUNCTION app.webinar_watch(p_registration_id uuid, p_client uuid, p_event text, p_watched int, p_position int, p_skips int) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; w record; s record; v_live boolean; v_cap int; v_watched int; v_pos int; v_new int; v_pitch int; v_skips int;
BEGIN
  IF p_event IS NULL OR p_event NOT IN ('play', 'beat', 'pause', 'end', 'leave') OR p_client IS NULL THEN RETURN; END IF;
  SELECT * INTO r FROM public.webinar_registrations WHERE id = p_registration_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO w FROM public.webinars WHERE id = r.webinar_id;
  v_cap := w.duration_minutes * 60;
  v_pos := least(greatest(coalesce(p_position, 0), 0), v_cap * 2);
  v_skips := least(greatest(coalesce(p_skips, 0), 0), 20);
  SELECT * INTO s FROM public.webinar_watch_sessions WHERE registration_id = r.id AND client_id = p_client FOR UPDATE;
  IF NOT FOUND THEN
    v_watched := least(greatest(coalesce(p_watched, 0), 0), 60);
    INSERT INTO public.webinar_watch_sessions (agency_id, sub_account_id, webinar_id, registration_id, contact_id, client_id, watched_seconds, max_position_seconds, skips)
    VALUES (r.agency_id, r.sub_account_id, r.webinar_id, r.id, r.contact_id, p_client, v_watched, v_pos, v_skips)
    ON CONFLICT (registration_id, client_id) DO NOTHING;
  ELSE
    -- No more than the time since this session's last beat (plus a little slack), at most a minute.
    v_watched := least(greatest(coalesce(p_watched, 0), 0), 60, ceil(extract(epoch FROM now() - s.last_seen_at))::int + 5);
    UPDATE public.webinar_watch_sessions SET last_seen_at = now(), watched_seconds = watched_seconds + v_watched,
      max_position_seconds = greatest(max_position_seconds, v_pos), skips = skips + v_skips
    WHERE id = s.id;
  END IF;
  v_live := CASE WHEN w.kind = 'live' AND w.live_state ? 'status' THEN w.live_state ->> 'status' = 'live'
    ELSE now() >= r.session_at - interval '5 minutes' AND now() <= r.session_at + make_interval(mins => w.duration_minutes) END;
  v_new := least(r.watch_seconds + v_watched, v_cap * 3);
  UPDATE public.webinar_registrations SET last_seen_at = now(), watch_seconds = v_new,
    max_offset_seconds = greatest(max_offset_seconds, v_pos),
    replay_at = CASE WHEN NOT v_live AND now() > r.session_at THEN coalesce(replay_at, now()) ELSE replay_at END
  WHERE id = r.id;
  IF r.attended_at IS NULL AND v_live AND p_event <> 'leave' THEN
    UPDATE public.webinar_registrations SET attended_at = now() WHERE id = r.id;
    INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body) VALUES (r.agency_id, r.sub_account_id, r.contact_id, 'Attended the webinar "' || w.title || '"');
    PERFORM app.enroll_contact(r.sub_account_id, r.contact_id, 'webinar_attended', w.id::text, NULL);
  END IF;
  -- The pitch: the first time their furthest point passes it.
  v_pitch := app.webinar_pitch_seconds(w.id);
  IF v_pitch IS NOT NULL AND r.reached_pitch_at IS NULL AND greatest(r.max_offset_seconds, v_pos) >= v_pitch THEN
    UPDATE public.webinar_registrations SET reached_pitch_at = now() WHERE id = r.id;
    INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body) VALUES (r.agency_id, r.sub_account_id, r.contact_id, 'Stayed to the pitch in the webinar "' || w.title || '"');
    PERFORM app.webinar_sync_watch_fields(r.id);
    PERFORM app.enroll_contact(r.sub_account_id, r.contact_id, 'webinar_reached_pitch', w.id::text, NULL);
  END IF;
  -- "Watched X minutes": once per whole minute crossed, when an automation waits for that minute
  -- (the contact's watch minutes are updated first so its If / else steps see them).
  IF v_new / 60 > r.watch_seconds / 60 AND EXISTS (
    SELECT 1 FROM public.workflows wf WHERE wf.sub_account_id = r.sub_account_id AND wf.status = 'active'
      AND wf.trigger ->> 'type' = 'webinar_watch_minutes'
      AND coalesce(nullif(wf.trigger ->> 'minutes', ''), '0') ~ '^[0-9]+$'
      AND (wf.trigger ->> 'minutes')::int > r.watch_seconds / 60 AND (wf.trigger ->> 'minutes')::int <= v_new / 60) THEN
    PERFORM app.webinar_sync_watch_fields(r.id);
    FOR m IN (r.watch_seconds / 60 + 1) .. (v_new / 60) LOOP
      PERFORM app.enroll_contact(r.sub_account_id, r.contact_id, 'webinar_watch_minutes', w.id::text || ':' || m, NULL);
    END LOOP;
  END IF;
END; $$;
--> statement-breakpoint

-- Jobs tick: viewers who stopped sending beats 10 minutes ago get their watch fields updated, and
-- those who left before the pitch (once the pitch moment has passed in their session) are noted and
-- start "Left a webinar before the pitch" automations. Only the last 3 days. Returns how many it handled.
CREATE FUNCTION app.webinar_watch_finalize(p_limit int) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; v_n int := 0;
BEGIN
  FOR r IN
    SELECT * FROM (
      SELECT g.id, g.agency_id, g.sub_account_id, g.contact_id, g.webinar_id, w.title, g.fields_synced_at, g.last_seen_at,
        (p.pitch IS NOT NULL AND g.reached_pitch_at IS NULL AND g.left_early_at IS NULL
          AND (g.replay_at IS NOT NULL OR now() > coalesce(CASE WHEN w.kind = 'live' AND jsonb_typeof(w.live_state -> 'startedAt') = 'string' THEN (w.live_state ->> 'startedAt')::timestamptz END, g.session_at)
               + make_interval(secs => p.pitch) + interval '10 minutes')) AS left_early
      FROM public.webinar_registrations g
      JOIN public.webinars w ON w.id = g.webinar_id
      CROSS JOIN LATERAL (SELECT app.webinar_pitch_seconds(w.id) AS pitch) p
      WHERE g.watch_seconds > 0 AND g.last_seen_at < now() - interval '10 minutes' AND g.last_seen_at > now() - interval '3 days'
    ) x
    WHERE x.left_early OR x.fields_synced_at IS NULL OR x.fields_synced_at < x.last_seen_at
    ORDER BY x.last_seen_at
    LIMIT least(greatest(p_limit, 1), 200)
  LOOP
    IF r.left_early THEN
      UPDATE public.webinar_registrations SET left_early_at = now() WHERE id = r.id;
      INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body) VALUES (r.agency_id, r.sub_account_id, r.contact_id, 'Left the webinar "' || r.title || '" before the pitch');
      PERFORM app.enroll_contact(r.sub_account_id, r.contact_id, 'webinar_left_before_pitch', r.webinar_id::text, NULL);
    END IF;
    PERFORM app.webinar_sync_watch_fields(r.id);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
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

CREATE OR REPLACE FUNCTION app.workflow_check(p_id uuid, p_kind text, p_tag text, p_field text, p_value text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN p_kind IN ('has_tag', 'missing_tag', 'booked', 'paid', 'replied') THEN app.workflow_condition(p_id, p_kind, p_tag)
    WHEN p_kind = 'has_email' THEN coalesce(trim(c.email), '') <> ''
    WHEN p_kind = 'has_phone' THEN coalesce(trim(c.phone), '') <> ''
    WHEN p_kind IN ('field_equals', 'field_not_empty', 'field_at_least') THEN (
      WITH v AS (
        SELECT CASE p_field
          WHEN 'first_name' THEN to_jsonb(c.first_name) WHEN 'last_name' THEN to_jsonb(c.last_name)
          WHEN 'email' THEN to_jsonb(c.email) WHEN 'phone' THEN to_jsonb(c.phone)
          WHEN 'company_name' THEN to_jsonb(c.company_name) WHEN 'source' THEN to_jsonb(c.source)
          ELSE c.custom_fields -> p_field END AS j
      )
      SELECT CASE
        WHEN p_kind = 'field_not_empty' THEN coalesce(
          CASE jsonb_typeof(v.j) WHEN 'array' THEN jsonb_array_length(v.j) > 0 WHEN 'null' THEN false ELSE trim(v.j #>> '{}') <> '' END, false)
        -- Numbers: the field's value is at least the given number (e.g. webinar_watch_minutes >= 30).
        WHEN p_kind = 'field_at_least' THEN CASE WHEN trim(coalesce(v.j #>> '{}', '')) ~ '^-?[0-9]+(\.[0-9]+)?$' AND trim(coalesce(p_value, '')) ~ '^-?[0-9]+(\.[0-9]+)?$'
          THEN trim(v.j #>> '{}')::numeric >= trim(p_value)::numeric ELSE false END
        -- Yes / no fields: "yes", "true" or "1" match a ticked box; "no", "false" or "0" an unticked one.
        WHEN jsonb_typeof(v.j) = 'boolean' THEN (v.j #>> '{}')::boolean = (lower(trim(coalesce(p_value, ''))) IN ('yes', 'true', '1', 'y'))
        WHEN jsonb_typeof(v.j) = 'array' THEN EXISTS (SELECT 1 FROM jsonb_array_elements_text(v.j) x WHERE lower(trim(x)) = lower(trim(coalesce(p_value, ''))))
        ELSE lower(trim(coalesce(v.j #>> '{}', ''))) = lower(trim(coalesce(p_value, '')))
      END FROM v)
    ELSE false END
  FROM public.workflow_enrollments e
  JOIN public.contacts c ON c.id = e.contact_id
  WHERE e.id = p_id;
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.webinar_pitch_seconds(uuid), app.webinar_sync_watch_fields(uuid), app.webinar_watch(uuid, uuid, text, int, int, int), app.webinar_watch_finalize(int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.webinar_watch(uuid, uuid, text, int, int, int), app.webinar_watch_finalize(int) TO app_service;
