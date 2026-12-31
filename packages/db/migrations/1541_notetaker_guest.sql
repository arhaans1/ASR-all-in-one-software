ALTER TABLE "meeting_recordings" ADD COLUMN "join_detail" text;--> statement-breakpoint
ALTER TABLE "meeting_recordings" ADD COLUMN "join_shot" text;--> statement-breakpoint
ALTER TABLE "meeting_recordings" ADD COLUMN "guest_email" text;--> statement-breakpoint
ALTER TABLE "meeting_recordings" ADD COLUMN "guest_event_id" text;--> statement-breakpoint
ALTER TABLE "meeting_recordings" ADD COLUMN "guest_tries" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "meeting_recordings" ADD COLUMN "guest_due_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "meeting_recordings_guest_idx" ON "meeting_recordings" USING btree ("ends_at") WHERE guest_event_id is not null;
--> statement-breakpoint
-- ── Why a try failed ──
-- As before (1537), and keeps what the page said with a picture of it.
CREATE FUNCTION app.meeting_bot_failed(p_id uuid, p_claim uuid, p_error text, p_retry boolean, p_detail text, p_shot text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.meeting_recordings SET join_detail = nullif(left(p_detail, 4000), ''),
    join_shot = CASE WHEN p_shot = sub_account_id::text || '/meetings/' || id::text || '/join.jpg' THEN p_shot ELSE join_shot END
  WHERE id = p_id AND claim = p_claim AND status IN ('joining', 'recording');
  RETURN app.meeting_bot_failed(p_id, p_claim, p_error, p_retry);
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.meeting_shot_trash() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.storage_trash (path) VALUES (OLD.join_shot) ON CONFLICT DO NOTHING;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER meeting_shot_trash AFTER DELETE ON public.meeting_recordings FOR EACH ROW WHEN (OLD.join_shot IS NOT NULL) EXECUTE FUNCTION app.meeting_shot_trash();
--> statement-breakpoint
-- ── The notetaker as a guest of the calendar event ──
-- Only events the app made itself (a booking's, a Client Hub meeting's): a pasted link has none here.
-- The next recording whose event lacks the notetaker (`want`), or still has it after the recording was canceled. Each is
-- given out once, then again after 2 minutes, 4, 8 … up to 6 hours while it doesn't work. `p_email` null: nobody is to be a guest.
CREATE FUNCTION app.meeting_guest_claim(p_email text, p_comm_meeting uuid)
RETURNS TABLE (id uuid, want boolean, event_id text, meet_url text, guest_email text, guest_event_id text, calendar_id uuid, owner_user_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE v record;
BEGIN
  SELECT m.id, (m.status <> 'canceled' AND p_email IS NOT NULL) AS want, coalesce(a.external_event_id, h.calendar_event_id) AS event_id, m.meet_url, m.guest_email, m.guest_event_id,
    a.calendar_id, CASE WHEN a.id IS NOT NULL THEN a.external_owner_user_id ELSE h.created_by END AS owner_user_id INTO v
  FROM public.meeting_recordings m LEFT JOIN public.appointments a ON a.id = m.appointment_id LEFT JOIN public.comm_meetings h ON h.id = m.comm_meeting_id
  WHERE m.ends_at > now() AND m.status IN ('scheduled', 'joining', 'canceled') AND (a.id IS NOT NULL OR h.id IS NOT NULL)
    AND (p_comm_meeting IS NULL OR m.comm_meeting_id = p_comm_meeting)
    AND (m.guest_due_at IS NULL OR m.guest_due_at <= now())
    AND CASE WHEN m.status <> 'canceled' AND p_email IS NOT NULL
      THEN coalesce(a.external_event_id, h.calendar_event_id) IS NOT NULL
        AND (m.guest_event_id IS DISTINCT FROM coalesce(a.external_event_id, h.calendar_event_id) OR m.guest_email IS DISTINCT FROM p_email)
        AND app.meeting_allowed(m.agency_id, m.sub_account_id, m.counts_for_agency)
      -- Not while another recording of the same meeting still wants the notetaker there.
      ELSE m.guest_event_id IS NOT NULL AND (p_email IS NULL OR NOT EXISTS (SELECT 1 FROM public.meeting_recordings o
        WHERE o.id <> m.id AND (o.appointment_id = m.appointment_id OR o.comm_meeting_id = m.comm_meeting_id) AND o.status IN ('scheduled', 'joining', 'recording'))) END
  ORDER BY m.starts_at, m.id LIMIT 1 FOR UPDATE OF m SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE public.meeting_recordings m SET guest_tries = m.guest_tries + 1, guest_due_at = now() + least(interval '6 hours', interval '2 minutes' * power(2, least(m.guest_tries, 10))) WHERE m.id = v.id;
  RETURN QUERY SELECT v.id, v.want, v.event_id, v.meet_url, v.guest_email, v.guest_event_id, v.calendar_id, v.owner_user_id;
END; $$;
--> statement-breakpoint
-- It worked: the notetaker is now on this event, or (both null) on none.
CREATE FUNCTION app.meeting_guest_done(p_id uuid, p_email text, p_event text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.meeting_recordings SET guest_email = p_email, guest_event_id = p_event, guest_tries = 0, guest_due_at = NULL WHERE id = p_id;
$$;
--> statement-breakpoint
-- A switch or a person turned it round: no waiting for the last failure's turn.
CREATE FUNCTION app.meeting_guest_again() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.guest_tries := 0;
  NEW.guest_due_at := NULL;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER meeting_guest_again BEFORE UPDATE OF status ON public.meeting_recordings FOR EACH ROW
  WHEN ((OLD.status = 'canceled') IS DISTINCT FROM (NEW.status = 'canceled') AND NEW.guest_due_at IS NOT NULL) EXECUTE FUNCTION app.meeting_guest_again();
--> statement-breakpoint
-- As before (1537), and a Client Hub meeting still to come is canceled like a booking: its row knows which event the
-- notetaker has to be taken off.
CREATE OR REPLACE FUNCTION app.meeting_delete(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.meeting_recordings := app.meeting_managed(p_id);
BEGIN
  IF r.status IN ('joining', 'recording') THEN RAISE EXCEPTION 'stop the recording first' USING ERRCODE = '22023'; END IF;
  IF r.status = 'canceled' AND r.guest_event_id IS NOT NULL AND r.ends_at > now() AND r.guest_tries < 3 THEN
    RAISE EXCEPTION 'the notetaker is still being taken off the calendar event; try again in a minute' USING ERRCODE = '22023';
  END IF;
  -- A booking or hub meeting still to come would plan it again: it's canceled instead.
  IF r.status = 'scheduled' AND (r.appointment_id IS NOT NULL OR r.comm_meeting_id IS NOT NULL) THEN
    UPDATE public.meeting_recordings SET status = 'canceled', cancel_reason = 'manual' WHERE id = r.id;
  ELSE
    DELETE FROM public.meeting_recordings WHERE id = r.id;
  END IF;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.meeting_bot_failed(uuid, uuid, text, boolean, text, text), app.meeting_shot_trash(), app.meeting_guest_claim(text, uuid),
  app.meeting_guest_done(uuid, text, text), app.meeting_guest_again() FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.meeting_bot_failed(uuid, uuid, text, boolean, text, text), app.meeting_guest_claim(text, uuid),
  app.meeting_guest_done(uuid, text, text) TO app_service;
