-- Calendars and appointments.

-- No two "booked" appointments may overlap on one calendar (needs btree_gist for uuid "=").
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'extensions') THEN
    CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;
  ELSE
    CREATE EXTENSION IF NOT EXISTS btree_gist;
  END IF;
END;
$$;
--> statement-breakpoint
ALTER TABLE public.appointments ADD CONSTRAINT appointments_no_overlap
  EXCLUDE USING gist (calendar_id WITH =, tstzrange(starts_at, ends_at) WITH &&) WHERE (status = 'booked');
--> statement-breakpoint

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.calendars FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.calendars FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.calendars ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY calendars_select ON public.calendars FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'calendars'));
--> statement-breakpoint
CREATE POLICY calendars_write ON public.calendars FOR ALL TO authenticated
  USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.appointments FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.appointments FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.appointments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY appointments_all ON public.appointments FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'calendars')) WITH CHECK (app.has_module(sub_account_id, 'calendars'));
--> statement-breakpoint

-- Shared by public booking: find the contact by email, then phone, or create it; add tags.
CREATE FUNCTION app.upsert_public_contact(p_agency_id uuid, p_sub_account_id uuid, p_contact jsonb, p_tags text[], p_source text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_contact uuid;
  v_email text := nullif(lower(trim(p_contact ->> 'email')), '');
  v_phone text := nullif(trim(p_contact ->> 'phone'), '');
  v_first text := left(nullif(trim(p_contact ->> 'first_name'), ''), 100);
  v_last text := left(nullif(trim(p_contact ->> 'last_name'), ''), 100);
  v_tags text[] := ARRAY(SELECT DISTINCT t FROM unnest(coalesce(p_tags, '{}')) t WHERE length(t) BETWEEN 1 AND 50);
BEGIN
  IF v_email IS NOT NULL THEN
    SELECT c.id INTO v_contact FROM public.contacts c WHERE c.sub_account_id = p_sub_account_id AND lower(c.email) = v_email;
  END IF;
  IF v_contact IS NULL AND v_phone IS NOT NULL THEN
    SELECT c.id INTO v_contact FROM public.contacts c
    WHERE c.sub_account_id = p_sub_account_id AND c.phone = v_phone ORDER BY c.created_at LIMIT 1;
  END IF;
  IF v_contact IS NULL THEN
    INSERT INTO public.contacts (agency_id, sub_account_id, first_name, last_name, email, phone, tags, source)
    VALUES (p_agency_id, p_sub_account_id, v_first, v_last, v_email, v_phone, v_tags, left(p_source, 120))
    RETURNING id INTO v_contact;
  ELSE
    UPDATE public.contacts c SET
      first_name = coalesce(v_first, c.first_name),
      last_name = coalesce(v_last, c.last_name),
      email = coalesce(c.email, v_email),
      phone = coalesce(v_phone, c.phone),
      tags = ARRAY(SELECT DISTINCT unnest(c.tags || v_tags))
    WHERE c.id = v_contact;
  END IF;
  RETURN v_contact;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.upsert_public_contact(uuid, uuid, jsonb, text[], text) FROM public;
--> statement-breakpoint

-- What a visitor needs to book: settings (no internal data), business name and branding.
CREATE FUNCTION app.get_public_calendar(p_calendar_id uuid)
RETURNS TABLE (id uuid, sub_account_id uuid, name text, description text, duration_minutes int, slot_interval_minutes int,
  buffer_minutes int, min_notice_minutes int, max_days_ahead int, timezone text, weekly_hours jsonb, blocked_dates text[],
  location text, confirmation_message text, status text, business_name text, branding jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.id, c.sub_account_id, c.name, c.description, c.duration_minutes, c.slot_interval_minutes, c.buffer_minutes,
    c.min_notice_minutes, c.max_days_ahead, c.timezone, c.weekly_hours, c.blocked_dates, c.location,
    c.confirmation_message, c.status, s.name, a.branding
  FROM public.calendars c
  JOIN public.sub_accounts s ON s.id = c.sub_account_id
  JOIN public.agencies a ON a.id = c.agency_id
  WHERE c.id = p_calendar_id;
$$;
--> statement-breakpoint

-- Busy times only (no names), for working out open slots.
CREATE FUNCTION app.calendar_busy(p_calendar_id uuid, p_from timestamptz, p_to timestamptz)
RETURNS TABLE (starts_at timestamptz, ends_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.starts_at, a.ends_at FROM public.appointments a
  WHERE a.calendar_id = p_calendar_id AND a.status = 'booked'
    AND a.starts_at < p_to AND a.ends_at > p_from AND p_to - p_from <= interval '400 days'
  ORDER BY a.starts_at;
$$;
--> statement-breakpoint

-- Books a slot for a visitor. The app checks the slot against opening hours first; this checks
-- the calendar is open for booking, the notice period and window, and that the slot (with
-- buffers) is free, under a lock so two visitors can't take the same time.
CREATE FUNCTION app.book_appointment(p_calendar_id uuid, p_starts_at timestamptz, p_contact jsonb, p_notes text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c record;
  v_ends timestamptz;
  v_contact uuid;
  v_id uuid;
BEGIN
  SELECT * INTO c FROM public.calendars WHERE id = p_calendar_id AND status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION 'calendar not available' USING ERRCODE = 'P0002'; END IF;
  IF p_starts_at < now() + make_interval(mins => c.min_notice_minutes) - interval '1 minute'
     OR p_starts_at > now() + make_interval(days => c.max_days_ahead + 1) THEN
    RAISE EXCEPTION 'outside booking window' USING ERRCODE = '22023';
  END IF;
  IF nullif(trim(p_contact ->> 'email'), '') IS NULL AND nullif(trim(p_contact ->> 'phone'), '') IS NULL THEN
    RAISE EXCEPTION 'email or phone required' USING ERRCODE = '22023';
  END IF;
  v_ends := p_starts_at + make_interval(mins => c.duration_minutes);

  PERFORM pg_advisory_xact_lock(hashtextextended(p_calendar_id::text, 0));
  IF EXISTS (
    SELECT 1 FROM public.appointments a
    WHERE a.calendar_id = c.id AND a.status = 'booked'
      AND tstzrange(a.starts_at - make_interval(mins => c.buffer_minutes), a.ends_at + make_interval(mins => c.buffer_minutes))
          && tstzrange(p_starts_at, v_ends)
  ) THEN
    RAISE EXCEPTION 'slot taken' USING ERRCODE = '23P01';
  END IF;

  v_contact := app.upsert_public_contact(c.agency_id, c.sub_account_id, p_contact, c.tags, 'Booking: ' || c.name);
  INSERT INTO public.appointments (agency_id, sub_account_id, calendar_id, contact_id, starts_at, ends_at, notes, source)
  VALUES (c.agency_id, c.sub_account_id, c.id, v_contact, p_starts_at, v_ends, left(nullif(trim(p_notes), ''), 2000), 'booking page')
  RETURNING id INTO v_id;
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
  VALUES (c.agency_id, c.sub_account_id, v_contact,
    left('Booked "' || c.name || '" for ' || to_char(p_starts_at AT TIME ZONE c.timezone, 'Dy DD Mon YYYY, HH12:MI AM') || ' (' || c.timezone || ')'
      || coalesce(E'\n\n' || nullif(trim(p_notes), ''), ''), 4000));
  RETURN v_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_public_calendar(uuid), app.calendar_busy(uuid, timestamptz, timestamptz),
  app.book_appointment(uuid, timestamptz, jsonb, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_public_calendar(uuid), app.calendar_busy(uuid, timestamptz, timestamptz),
  app.book_appointment(uuid, timestamptz, jsonb, text) TO anon, authenticated;
