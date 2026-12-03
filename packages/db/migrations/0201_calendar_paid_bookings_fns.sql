-- Paid bookings (docs/CALENDARS.md "Paid bookings"). A calendar can name a one-time product: a visitor's
-- booking is then "pending_payment" (the slot is held) until the checkout order is paid, which confirms
-- it. Holds not paid within 30 minutes are released.

ALTER TABLE public.calendars ADD CONSTRAINT calendars_product_fk FOREIGN KEY (product_id, sub_account_id)
  REFERENCES public.products (id, sub_account_id) ON DELETE SET NULL (product_id);
--> statement-breakpoint
ALTER TABLE public.appointments ADD CONSTRAINT appointments_order_fk FOREIGN KEY (order_id, sub_account_id)
  REFERENCES public.orders (id, sub_account_id) ON DELETE SET NULL (order_id);
--> statement-breakpoint

-- A held slot can't be taken either (same keys as appointments_no_overlap, which covers booked only).
ALTER TABLE public.appointments ADD CONSTRAINT appointments_no_overlap_held
  EXCLUDE USING gist (calendar_id WITH =, (coalesce(assigned_user_id, '00000000-0000-0000-0000-000000000000'::uuid)) WITH =, tstzrange(starts_at, ends_at) WITH &&)
  WHERE (status IN ('booked', 'pending_payment'));
--> statement-breakpoint

-- Busy times include held slots.
CREATE OR REPLACE FUNCTION app.calendar_busy(p_calendar_id uuid, p_from timestamptz, p_to timestamptz)
RETURNS TABLE (starts_at timestamptz, ends_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.starts_at, a.ends_at FROM public.appointments a
  WHERE a.calendar_id = p_calendar_id AND a.status IN ('booked', 'pending_payment')
    AND a.starts_at < p_to AND a.ends_at > p_from AND p_to - p_from <= interval '400 days'
  ORDER BY a.starts_at;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.calendar_team_busy(p_calendar_id uuid, p_from timestamptz, p_to timestamptz)
RETURNS TABLE (member_id uuid, starts_at timestamptz, ends_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.id, a.starts_at, a.ends_at
  FROM public.calendar_members m
  JOIN public.appointments a ON a.assigned_user_id = m.user_id AND a.status IN ('booked', 'pending_payment')
  WHERE m.calendar_id = p_calendar_id AND a.starts_at < p_to AND a.ends_at > p_from AND p_to - p_from <= interval '400 days'
  ORDER BY a.starts_at;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.pick_calendar_member(p_calendar_id uuid, p_starts_at timestamptz, p_ends_at timestamptz, p_member_ids uuid[], p_except uuid, p_prefer_user uuid)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record; v_user uuid; r record;
BEGIN
  SELECT * INTO c FROM public.calendars WHERE id = p_calendar_id;
  -- Lock the candidates (in a fixed order) so two bookings can't take the same person at once.
  FOR r IN SELECT m.user_id FROM public.calendar_members m WHERE m.calendar_id = c.id AND m.id = ANY (p_member_ids) ORDER BY m.user_id LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('host:' || r.user_id::text, 0));
  END LOOP;
  SELECT m.user_id INTO v_user
  FROM public.calendar_members m
  WHERE m.calendar_id = c.id AND m.id = ANY (p_member_ids)
    AND NOT EXISTS (
      SELECT 1 FROM public.appointments a
      WHERE a.assigned_user_id = m.user_id AND a.status IN ('booked', 'pending_payment') AND a.id IS DISTINCT FROM p_except
        AND tstzrange(a.starts_at - make_interval(mins => c.buffer_minutes), a.ends_at + make_interval(mins => c.buffer_minutes))
            && tstzrange(p_starts_at, p_ends_at))
  ORDER BY
    (m.user_id IS NOT DISTINCT FROM p_prefer_user) DESC,
    CASE WHEN c.distribution = 'equal' THEN (
      SELECT count(*) FROM public.appointments a
      WHERE a.calendar_id = c.id AND a.assigned_user_id = m.user_id AND a.status NOT IN ('cancelled', 'pending_payment') AND a.created_at > now() - interval '30 days') END ASC NULLS LAST,
    m.priority ASC,
    (SELECT max(a.created_at) FROM public.appointments a WHERE a.calendar_id = c.id AND a.assigned_user_id = m.user_id) ASC NULLS FIRST,
    m.id
  LIMIT 1;
  RETURN v_user;
END; $$;
--> statement-breakpoint

-- The product a calendar's bookings are paid with, when it can be bought: active, one-time, and the
-- account's provider connected. NULL for free calendars and for paid ones whose payment isn't working.
CREATE FUNCTION app.calendar_payable_product(p_calendar_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.id FROM public.calendars c
  JOIN public.products p ON p.id = c.product_id AND p.sub_account_id = c.sub_account_id
  JOIN public.payment_accounts a ON a.sub_account_id = p.sub_account_id AND a.provider = p.provider
  WHERE c.id = p_calendar_id AND p.status = 'active' AND p.billing = 'one_time';
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.calendar_payable_product(uuid) FROM public;
--> statement-breakpoint

-- Releases held slots not paid in time (30 minutes): on one calendar, or everywhere (the tick).
-- The order stays pending; a payment that still arrives books the slot again if it's free.
CREATE FUNCTION app.release_booking_holds(p_calendar_id uuid DEFAULT NULL) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_n int;
BEGIN
  WITH gone AS (
    UPDATE public.appointments a SET status = 'cancelled'
    WHERE a.status = 'pending_payment' AND a.created_at < now() - interval '30 minutes'
      AND (p_calendar_id IS NULL OR a.calendar_id = p_calendar_id)
    RETURNING a.agency_id, a.sub_account_id, a.contact_id, a.calendar_id, a.starts_at
  ), notes AS (
    INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
    SELECT g.agency_id, g.sub_account_id, g.contact_id,
      'Booking of "' || c.name || '" for ' || to_char(g.starts_at AT TIME ZONE c.timezone, 'Dy DD Mon YYYY, HH12:MI AM')
        || ' released: not paid within 30 minutes'
    FROM gone g JOIN public.calendars c ON c.id = g.calendar_id
    WHERE g.contact_id IS NOT NULL
  )
  SELECT count(*) INTO v_n FROM gone;
  RETURN v_n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.release_booking_holds(uuid) FROM public;
--> statement-breakpoint

-- Booking functions: a paid calendar's booking is held ("pending_payment") until paid. A calendar
-- whose product can't be bought right now takes no bookings (rather than booking them for free).
CREATE OR REPLACE FUNCTION app.book_appointment(p_calendar_id uuid, p_starts_at timestamptz, p_contact jsonb, p_notes text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c record;
  v_ends timestamptz;
  v_contact uuid;
  v_id uuid;
  v_paid boolean;
  v_email text := nullif(lower(trim(p_contact ->> 'email')), '');
  v_phone text := nullif(trim(p_contact ->> 'phone'), '');
BEGIN
  SELECT * INTO c FROM public.calendars WHERE id = p_calendar_id AND status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION 'calendar not available' USING ERRCODE = 'P0002'; END IF;
  v_paid := c.product_id IS NOT NULL;
  IF v_paid AND app.calendar_payable_product(c.id) IS NULL THEN RAISE EXCEPTION 'payment not available' USING ERRCODE = 'P0004'; END IF;
  IF p_starts_at < now() + make_interval(mins => c.min_notice_minutes) - interval '1 minute'
     OR p_starts_at > now() + make_interval(days => c.max_days_ahead + 1) THEN
    RAISE EXCEPTION 'outside booking window' USING ERRCODE = '22023';
  END IF;
  IF v_email IS NULL AND v_phone IS NULL THEN
    RAISE EXCEPTION 'email or phone required' USING ERRCODE = '22023';
  END IF;
  IF v_paid AND v_email IS NULL THEN
    RAISE EXCEPTION 'email required for payment' USING ERRCODE = 'P0005';
  END IF;
  IF cardinality(c.blocked_tags) > 0 AND EXISTS (
    SELECT 1 FROM public.contacts ct
    WHERE ct.sub_account_id = c.sub_account_id AND ct.tags && c.blocked_tags
      AND ((v_email IS NOT NULL AND lower(ct.email) = v_email) OR (v_phone IS NOT NULL AND ct.phone = v_phone))
  ) THEN
    RAISE EXCEPTION 'not eligible to book' USING ERRCODE = 'P0003';
  END IF;
  v_ends := p_starts_at + make_interval(mins => c.duration_minutes);

  PERFORM pg_advisory_xact_lock(hashtextextended(p_calendar_id::text, 0));
  PERFORM app.release_booking_holds(c.id);
  IF EXISTS (
    SELECT 1 FROM public.appointments a
    WHERE a.calendar_id = c.id AND a.status IN ('booked', 'pending_payment')
      AND tstzrange(a.starts_at - make_interval(mins => c.buffer_minutes), a.ends_at + make_interval(mins => c.buffer_minutes))
          && tstzrange(p_starts_at, v_ends)
  ) THEN
    RAISE EXCEPTION 'slot taken' USING ERRCODE = '23P01';
  END IF;

  v_contact := app.upsert_public_contact(c.agency_id, c.sub_account_id, p_contact, c.tags, 'Booking: ' || c.name);
  INSERT INTO public.appointments (agency_id, sub_account_id, calendar_id, contact_id, starts_at, ends_at, notes, source, status)
  VALUES (c.agency_id, c.sub_account_id, c.id, v_contact, p_starts_at, v_ends, left(nullif(trim(p_notes), ''), 2000), 'booking page',
    CASE WHEN v_paid THEN 'pending_payment' ELSE 'booked' END)
  RETURNING id INTO v_id;
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
  VALUES (c.agency_id, c.sub_account_id, v_contact,
    left('Booked "' || c.name || '" for ' || to_char(p_starts_at AT TIME ZONE c.timezone, 'Dy DD Mon YYYY, HH12:MI AM') || ' (' || c.timezone || ')'
      || CASE WHEN v_paid THEN ', awaiting payment' ELSE '' END
      || coalesce(E'\n\n' || nullif(trim(p_notes), ''), ''), 4000));
  RETURN v_id;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.book_team_appointment(p_calendar_id uuid, p_starts_at timestamptz, p_contact jsonb, p_notes text, p_member_ids uuid[])
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c record;
  v_ends timestamptz;
  v_contact uuid;
  v_user uuid;
  v_id uuid;
  v_paid boolean;
  v_email text := nullif(lower(trim(p_contact ->> 'email')), '');
  v_phone text := nullif(trim(p_contact ->> 'phone'), '');
BEGIN
  SELECT * INTO c FROM public.calendars WHERE id = p_calendar_id AND status = 'active' AND kind = 'round_robin';
  IF NOT FOUND THEN RAISE EXCEPTION 'calendar not available' USING ERRCODE = 'P0002'; END IF;
  v_paid := c.product_id IS NOT NULL;
  IF v_paid AND app.calendar_payable_product(c.id) IS NULL THEN RAISE EXCEPTION 'payment not available' USING ERRCODE = 'P0004'; END IF;
  IF p_starts_at < now() + make_interval(mins => c.min_notice_minutes) - interval '1 minute'
     OR p_starts_at > now() + make_interval(days => c.max_days_ahead + 1) THEN
    RAISE EXCEPTION 'outside booking window' USING ERRCODE = '22023';
  END IF;
  IF v_email IS NULL AND v_phone IS NULL THEN
    RAISE EXCEPTION 'email or phone required' USING ERRCODE = '22023';
  END IF;
  IF v_paid AND v_email IS NULL THEN
    RAISE EXCEPTION 'email required for payment' USING ERRCODE = 'P0005';
  END IF;
  IF cardinality(c.blocked_tags) > 0 AND EXISTS (
    SELECT 1 FROM public.contacts ct
    WHERE ct.sub_account_id = c.sub_account_id AND ct.tags && c.blocked_tags
      AND ((v_email IS NOT NULL AND lower(ct.email) = v_email) OR (v_phone IS NOT NULL AND ct.phone = v_phone))
  ) THEN
    RAISE EXCEPTION 'not eligible to book' USING ERRCODE = 'P0003';
  END IF;
  v_ends := p_starts_at + make_interval(mins => c.duration_minutes);
  PERFORM app.release_booking_holds(c.id);
  v_user := app.pick_calendar_member(c.id, p_starts_at, v_ends, coalesce(p_member_ids, '{}'), NULL, NULL);
  IF v_user IS NULL THEN RAISE EXCEPTION 'slot taken' USING ERRCODE = '23P01'; END IF;

  v_contact := app.upsert_public_contact(c.agency_id, c.sub_account_id, p_contact, c.tags, 'Booking: ' || c.name);
  INSERT INTO public.appointments (agency_id, sub_account_id, calendar_id, contact_id, starts_at, ends_at, notes, source, assigned_user_id, status)
  VALUES (c.agency_id, c.sub_account_id, c.id, v_contact, p_starts_at, v_ends, left(nullif(trim(p_notes), ''), 2000), 'booking page', v_user,
    CASE WHEN v_paid THEN 'pending_payment' ELSE 'booked' END)
  RETURNING id INTO v_id;
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
  VALUES (c.agency_id, c.sub_account_id, v_contact,
    left('Booked "' || c.name || '" for ' || to_char(p_starts_at AT TIME ZONE c.timezone, 'Dy DD Mon YYYY, HH12:MI AM') || ' (' || c.timezone || ')'
      || ' with ' || coalesce((SELECT nullif(p.full_name, '') FROM public.profiles p WHERE p.id = v_user), (SELECT p.email FROM public.profiles p WHERE p.id = v_user), 'the team')
      || CASE WHEN v_paid THEN ', awaiting payment' ELSE '' END
      || coalesce(E'\n\n' || nullif(trim(p_notes), ''), ''), 4000));
  RETURN v_id;
END;
$$;
--> statement-breakpoint

-- Server: what a booking on this calendar costs (the product's checkout price, GST included), or no
-- row for a free calendar. Shown on the booking page.
CREATE FUNCTION app.calendar_booking_price(p_calendar_id uuid)
RETURNS TABLE (product_id uuid, amount int, currency text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_product uuid := app.calendar_payable_product(p_calendar_id);
BEGIN
  IF v_product IS NULL THEN RETURN; END IF;
  RETURN QUERY SELECT v_product, q.amount, q.currency FROM app.price_checkout(v_product, false, NULL) q;
END; $$;
--> statement-breakpoint

-- Server: ties the checkout order to the held booking (same account, the calendar's product).
CREATE FUNCTION app.link_booking_order(p_appointment_id uuid, p_order_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_ok boolean;
BEGIN
  UPDATE public.appointments a SET order_id = o.id
  FROM public.orders o, public.calendars c
  WHERE a.id = p_appointment_id AND a.status = 'pending_payment' AND a.order_id IS NULL
    AND c.id = a.calendar_id AND o.id = p_order_id AND o.sub_account_id = a.sub_account_id AND o.product_id = c.product_id
  RETURNING true INTO v_ok;
  RETURN coalesce(v_ok, false);
END; $$;
--> statement-breakpoint

-- Server: the checkout couldn't start, so the slot is freed straight away.
CREATE FUNCTION app.cancel_booking_hold(p_appointment_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.appointments SET status = 'cancelled' WHERE id = p_appointment_id AND status = 'pending_payment' AND order_id IS NULL;
$$;
--> statement-breakpoint

-- Server: the confirmed booking a paid order made (for the thank-you redirect and calendar sync).
CREATE FUNCTION app.order_booking(p_order_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.id FROM public.appointments a JOIN public.orders o ON o.id = a.order_id
  WHERE a.order_id = p_order_id AND o.status = 'paid' AND a.status = 'booked'
  LIMIT 1;
$$;
--> statement-breakpoint

-- The order is paid: the held booking is confirmed and does what a booking does (automations). A
-- payment after the hold ran out books the slot again if it's still free; if it's been taken, a note
-- tells the team to refund or rebook. Never undoes the payment.
CREATE FUNCTION app.on_order_paid_booking() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE a record; c record;
BEGIN
  SELECT * INTO a FROM public.appointments WHERE order_id = NEW.id AND status IN ('pending_payment', 'cancelled') FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO c FROM public.calendars WHERE id = a.calendar_id;
  BEGIN
    UPDATE public.appointments SET status = 'booked' WHERE id = a.id;
    IF a.contact_id IS NOT NULL THEN
      INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
      VALUES (a.agency_id, a.sub_account_id, a.contact_id,
        'Paid for "' || c.name || '" on ' || to_char(a.starts_at AT TIME ZONE c.timezone, 'Dy DD Mon YYYY, HH12:MI AM') || ': booking confirmed');
      PERFORM app.enroll_contact(a.sub_account_id, a.contact_id, 'appointment_booked', a.calendar_id::text, NULL);
    END IF;
  EXCEPTION WHEN exclusion_violation THEN
    IF a.contact_id IS NOT NULL THEN
      INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
      VALUES (a.agency_id, a.sub_account_id, a.contact_id,
        'Paid for "' || c.name || '" on ' || to_char(a.starts_at AT TIME ZONE c.timezone, 'Dy DD Mon YYYY, HH12:MI AM')
          || ' after the 30-minute hold ran out, and the time has been taken since. Refund the order or book another time with them.');
    END IF;
  END;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_order_paid_booking() FROM public;
--> statement-breakpoint
CREATE TRIGGER confirm_booking AFTER UPDATE OF status ON public.orders
  FOR EACH ROW WHEN (NEW.status = 'paid' AND OLD.status = 'pending') EXECUTE FUNCTION app.on_order_paid_booking();
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.calendar_booking_price(uuid), app.link_booking_order(uuid, uuid), app.cancel_booking_hold(uuid),
  app.order_booking(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.calendar_booking_price(uuid), app.link_booking_order(uuid, uuid), app.cancel_booking_hold(uuid),
  app.order_booking(uuid), app.release_booking_holds(uuid) TO app_service;
