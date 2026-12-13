-- Most bookings a day (docs/CALENDARS.md "Most bookings a day"): calendars.max_per_day caps the bookings visitors can
-- make on one day, in the calendar's time zone. Bookings waiting for payment count too. The booking page leaves full
-- days out (app.calendar_full_days) and the trigger below refuses a visitor's booking or move into a full day,
-- whichever path makes it. The team can still book over it (Booking for a contact, moves in the app, MCP staff tools),
-- and so can the host moving the event in their own Google or Outlook calendar.

-- The days that already have the most bookings a day, from yesterday through the booking window (calendar-zone dates,
-- YYYY-MM-DD). Same grants as get_public_calendar, which the booking page reads with it.
CREATE FUNCTION app.calendar_full_days(p_calendar_id uuid) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(array_agg(x.d ORDER BY x.d), '{}'::text[]) FROM (
    SELECT to_char(a.starts_at AT TIME ZONE c.timezone, 'YYYY-MM-DD') AS d
    FROM public.calendars c
    JOIN public.appointments a ON a.calendar_id = c.id
    WHERE c.id = p_calendar_id AND c.max_per_day IS NOT NULL
      AND a.status IN ('booked', 'pending_payment')
      AND a.starts_at >= now() - interval '1 day'
      AND a.starts_at < now() + make_interval(days => c.max_days_ahead + 2)
    GROUP BY 1, c.max_per_day
    HAVING count(*) >= c.max_per_day
  ) x;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.calendar_full_days(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.calendar_full_days(uuid) TO anon, authenticated;
--> statement-breakpoint

-- Checks a new booking, or one moved to another day or calendar, against the calendar's most bookings a day: always
-- for visitors (role anon: the booking page, the MCP book_appointment tool) and when the transaction asks for it
-- (app.booking_limits = 'on': the visitor's reschedule on their manage link, which runs as app_service). A full day
-- is refused with P0007. Changes that don't add a booking to a day (a paid hold becoming booked, a status set again,
-- a move within the same day) aren't checked.
CREATE FUNCTION app.appointment_day_limit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_max int; v_tz text; v_day date;
BEGIN
  IF NEW.status NOT IN ('booked', 'pending_payment') THEN RETURN NEW; END IF;
  IF current_setting('role', true) IS DISTINCT FROM 'anon' AND coalesce(current_setting('app.booking_limits', true), '') <> 'on' THEN
    RETURN NEW;
  END IF;
  SELECT c.max_per_day, c.timezone INTO v_max, v_tz FROM public.calendars c WHERE c.id = NEW.calendar_id;
  IF v_max IS NULL THEN RETURN NEW; END IF;
  v_day := (NEW.starts_at AT TIME ZONE v_tz)::date;
  IF TG_OP = 'UPDATE' AND OLD.status IN ('booked', 'pending_payment') AND OLD.calendar_id = NEW.calendar_id
     AND (OLD.starts_at AT TIME ZONE v_tz)::date = v_day THEN
    RETURN NEW;
  END IF;
  -- The same lock as app.appointment_seats, so two visitors can't both take a day's last booking.
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.calendar_id::text, 0));
  IF (
    SELECT count(*) FROM public.appointments x
    WHERE x.calendar_id = NEW.calendar_id AND x.id <> NEW.id AND x.status IN ('booked', 'pending_payment')
      AND x.starts_at >= (v_day::timestamp AT TIME ZONE v_tz) AND x.starts_at < ((v_day + 1)::timestamp AT TIME ZONE v_tz)
  ) >= v_max THEN
    RAISE EXCEPTION 'day full' USING ERRCODE = 'P0007';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.appointment_day_limit() FROM public;
--> statement-breakpoint
CREATE TRIGGER appointment_day_limit BEFORE INSERT OR UPDATE OF calendar_id, starts_at, status ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION app.appointment_day_limit();
