-- Two-way calendar moves (docs/ROADMAP.md, Calendars): when the host moves a booking's event in
-- their Google or Outlook calendar, the booking moves too. The runner checks upcoming synced
-- bookings every few minutes; the move is applied here, never by people directly.

-- The check timestamp changes every few minutes: keep it (with updated_at) out of the audit log.
CREATE OR REPLACE FUNCTION app.audit_row() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r jsonb;
  o jsonb;
  v_agency uuid;
  v_sub uuid;
  v_meta jsonb := '{}'::jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN r := to_jsonb(OLD); ELSE r := to_jsonb(NEW); END IF;

  v_agency := COALESCE((r ->> 'agency_id')::uuid,
                       CASE WHEN TG_TABLE_NAME = 'agencies' THEN (r ->> 'id')::uuid END);
  v_sub := COALESCE((r ->> 'sub_account_id')::uuid,
                    CASE WHEN TG_TABLE_NAME = 'sub_accounts' THEN (r ->> 'id')::uuid END);

  IF TG_OP = 'UPDATE' THEN
    o := to_jsonb(OLD);
    SELECT jsonb_build_object('changed', COALESCE(jsonb_agg(n.key ORDER BY n.key), '[]'::jsonb))
      INTO v_meta
      FROM jsonb_each(r) n
     WHERE n.key NOT IN ('updated_at', 'search', 'external_checked_at') AND n.value IS DISTINCT FROM o -> n.key;
    IF v_meta -> 'changed' = '[]'::jsonb THEN
      RETURN NULL;
    END IF;
  END IF;

  INSERT INTO public.audit_log (agency_id, sub_account_id, actor_user_id, impersonator_user_id, action, entity_type, entity_id, metadata)
  VALUES (v_agency, v_sub, auth.uid(), app.impersonator_id(), lower(TG_OP), TG_TABLE_NAME,
          COALESCE(r ->> 'id', r ->> 'user_id')::uuid, v_meta);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE INDEX appointments_external_check_idx ON public.appointments (external_checked_at NULLS FIRST)
  WHERE status = 'booked' AND external_event_id IS NOT NULL;
--> statement-breakpoint

-- The next upcoming synced bookings to check (each at most every 10 minutes), claimed for this run.
CREATE FUNCTION app.appointments_external_due(p_limit int) RETURNS SETOF uuid
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.appointments a SET external_checked_at = now()
  WHERE a.id IN (
    SELECT x.id FROM public.appointments x
    WHERE x.status = 'booked' AND x.external_event_id IS NOT NULL
      AND x.starts_at > now() AND x.starts_at < now() + interval '60 days'
      AND (x.external_checked_at IS NULL OR x.external_checked_at < now() - interval '10 minutes')
    ORDER BY x.external_checked_at NULLS FIRST, x.starts_at
    LIMIT greatest(1, least(coalesce(p_limit, 25), 100))
    FOR UPDATE SKIP LOCKED)
  RETURNING a.id;
$$;
--> statement-breakpoint

-- Applies a move the host made in their own calendar. The host chose the time, so the booking
-- window and notice rules don't apply, but it may not overlap another booking on this calendar.
-- Reminders start again (the visitor gets a fresh confirmation with the new time).
CREATE FUNCTION app.apply_external_move(p_appointment_id uuid, p_starts_at timestamptz, p_ends_at timestamptz, p_provider text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE a record; c record; v_where text;
BEGIN
  SELECT * INTO a FROM public.appointments WHERE id = p_appointment_id;
  IF NOT FOUND OR a.status <> 'booked' THEN RETURN 'gone'; END IF;
  IF p_starts_at IS NULL OR p_ends_at IS NULL OR p_ends_at <= p_starts_at OR p_ends_at - p_starts_at > interval '24 hours' THEN RETURN 'invalid'; END IF;
  IF a.starts_at = p_starts_at AND a.ends_at = p_ends_at THEN RETURN 'same'; END IF;
  IF p_starts_at <= now() THEN RETURN 'past'; END IF;
  SELECT * INTO c FROM public.calendars WHERE id = a.calendar_id;
  v_where := CASE p_provider WHEN 'microsoft' THEN 'Outlook calendar' ELSE 'Google Calendar' END;
  PERFORM pg_advisory_xact_lock(hashtextextended(c.id::text, 0));
  IF EXISTS (
    SELECT 1 FROM public.appointments x
    WHERE x.calendar_id = c.id AND x.status = 'booked' AND x.id <> a.id
      AND (c.kind <> 'round_robin' OR x.assigned_user_id IS NOT DISTINCT FROM a.assigned_user_id)
      AND tstzrange(x.starts_at, x.ends_at) && tstzrange(p_starts_at, p_ends_at)
  ) THEN
    IF a.contact_id IS NOT NULL THEN
      INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
      VALUES (a.agency_id, a.sub_account_id, a.contact_id,
        'The host moved "' || c.name || '" to ' || to_char(p_starts_at AT TIME ZONE c.timezone, 'Dy DD Mon YYYY, HH12:MI AM')
          || ' (' || c.timezone || ') in their ' || v_where || ', but that overlaps another booking, so the booking stayed at '
          || to_char(a.starts_at AT TIME ZONE c.timezone, 'Dy DD Mon YYYY, HH12:MI AM') || '.');
    END IF;
    RETURN 'taken';
  END IF;
  UPDATE public.appointments SET starts_at = p_starts_at, ends_at = p_ends_at, rescheduled_at = now(), reminders_sent = '{}'
  WHERE id = a.id AND status = 'booked';
  IF a.contact_id IS NOT NULL THEN
    INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
    VALUES (a.agency_id, a.sub_account_id, a.contact_id,
      'Moved "' || c.name || '" from ' || to_char(a.starts_at AT TIME ZONE c.timezone, 'Dy DD Mon YYYY, HH12:MI AM')
        || ' to ' || to_char(p_starts_at AT TIME ZONE c.timezone, 'Dy DD Mon YYYY, HH12:MI AM') || ' (' || c.timezone || ') in the host''s ' || v_where || '.');
  END IF;
  RETURN 'ok';
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.appointments_external_due(int), app.apply_external_move(uuid, timestamptz, timestamptz, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.appointments_external_due(int), app.apply_external_move(uuid, timestamptz, timestamptz, text) TO app_service;
