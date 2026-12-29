-- The meeting notetaker (docs/NOTETAKER.md): a bot on its own server records Google Meets, the app transcribes and sums them
-- up. Only adds: the deploy before it keeps working, and nothing changes until a calendar's "Auto-record meetings" is on or
-- someone presses "Record a meeting".
CREATE TABLE "meeting_bot_settings" (
	"agency_id" uuid PRIMARY KEY NOT NULL,
	"bot_name" text NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meeting_bot_settings_name_check" CHECK (length(btrim("meeting_bot_settings"."bot_name")) between 2 and 60)
);
--> statement-breakpoint
CREATE TABLE "meeting_bot_workers" (
	"name" text PRIMARY KEY NOT NULL,
	"version" text,
	"capacity" integer DEFAULT 0 NOT NULL,
	"active" integer DEFAULT 0 NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "meeting_recordings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"contact_id" uuid,
	"appointment_id" uuid,
	"meet_url" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"cancel_reason" text,
	"stop_requested" boolean DEFAULT false NOT NULL,
	"error" text,
	"worker" text,
	"claim" uuid,
	"heartbeat_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"path" text,
	"mime" text,
	"bytes" bigint DEFAULT 0 NOT NULL,
	"duration_ms" integer DEFAULT 0 NOT NULL,
	"participants" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"speaker_turns" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"transcript_status" text DEFAULT 'waiting' NOT NULL,
	"transcript_error" text,
	"summary_status" text DEFAULT 'waiting' NOT NULL,
	"summary_error" text,
	"run_claim" uuid,
	"run_claimed_at" timestamp with time zone,
	"run_attempts" integer DEFAULT 0 NOT NULL,
	"next_run_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meeting_recordings_place_key" UNIQUE("id","sub_account_id","agency_id"),
	CONSTRAINT "meeting_recordings_kind_check" CHECK ("meeting_recordings"."kind" in ('contact', 'client', 'internal') and ("meeting_recordings"."kind" = 'contact') = ("meeting_recordings"."contact_id" is not null)),
	CONSTRAINT "meeting_recordings_status_check" CHECK ("meeting_recordings"."status" in ('scheduled', 'joining', 'recording', 'ready', 'failed', 'canceled')),
	CONSTRAINT "meeting_recordings_cancel_check" CHECK ("meeting_recordings"."cancel_reason" is null or "meeting_recordings"."cancel_reason" in ('appointment', 'manual', 'calendar_off')),
	CONSTRAINT "meeting_recordings_url_check" CHECK ("meeting_recordings"."meet_url" ~ '^https://meet\.google\.com/[a-z]{3}-[a-z]{4}-[a-z]{3}$'),
	CONSTRAINT "meeting_recordings_title_check" CHECK (length("meeting_recordings"."title") between 1 and 200),
	CONSTRAINT "meeting_recordings_times_check" CHECK ("meeting_recordings"."ends_at" > "meeting_recordings"."starts_at"),
	CONSTRAINT "meeting_recordings_transcript_check" CHECK ("meeting_recordings"."transcript_status" in ('waiting', 'pending', 'processing', 'ready', 'failed')),
	CONSTRAINT "meeting_recordings_summary_check" CHECK ("meeting_recordings"."summary_status" in ('waiting', 'pending', 'processing', 'ready', 'failed')),
	CONSTRAINT "meeting_recordings_file_check" CHECK (("meeting_recordings"."status" <> 'ready' or "meeting_recordings"."path" is not null) and "meeting_recordings"."bytes" >= 0 and "meeting_recordings"."duration_ms" >= 0)
);
--> statement-breakpoint
CREATE TABLE "meeting_transcripts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"recording_id" uuid NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"text" text NOT NULL,
	"segments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"language" text,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"summary" text,
	"action_items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"decisions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"summary_provider" text,
	"summary_model" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meeting_transcripts_lists_check" CHECK (jsonb_typeof("meeting_transcripts"."segments") = 'array' and jsonb_typeof("meeting_transcripts"."action_items") = 'array' and jsonb_typeof("meeting_transcripts"."decisions") = 'array')
);
--> statement-breakpoint
ALTER TABLE "calendars" ADD COLUMN "auto_record_meetings" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "meeting_bot_settings" ADD CONSTRAINT "meeting_bot_settings_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_bot_settings" ADD CONSTRAINT "meeting_bot_settings_updated_by_profiles_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_recordings" ADD CONSTRAINT "meeting_recordings_appointment_id_appointments_id_fk" FOREIGN KEY ("appointment_id") REFERENCES "public"."appointments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_recordings" ADD CONSTRAINT "meeting_recordings_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_recordings" ADD CONSTRAINT "meeting_recordings_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_recordings" ADD CONSTRAINT "meeting_recordings_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_transcripts" ADD CONSTRAINT "meeting_transcripts_recording_fk" FOREIGN KEY ("recording_id","sub_account_id","agency_id") REFERENCES "public"."meeting_recordings"("id","sub_account_id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_transcripts" ADD CONSTRAINT "meeting_transcripts_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "meeting_recordings_appointment_live_key" ON "meeting_recordings" USING btree ("appointment_id") WHERE appointment_id is not null and status in ('scheduled', 'joining', 'recording');--> statement-breakpoint
CREATE INDEX "meeting_recordings_appointment_idx" ON "meeting_recordings" USING btree ("appointment_id");--> statement-breakpoint
CREATE INDEX "meeting_recordings_contact_idx" ON "meeting_recordings" USING btree ("contact_id","starts_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "meeting_recordings_sub_account_idx" ON "meeting_recordings" USING btree ("sub_account_id","starts_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "meeting_recordings_live_idx" ON "meeting_recordings" USING btree ("starts_at") WHERE status in ('scheduled', 'joining', 'recording');--> statement-breakpoint
CREATE INDEX "meeting_recordings_run_idx" ON "meeting_recordings" USING btree ("next_run_at") WHERE transcript_status in ('pending', 'processing') or summary_status in ('pending', 'processing');--> statement-breakpoint
CREATE UNIQUE INDEX "meeting_transcripts_recording_key" ON "meeting_transcripts" USING btree ("recording_id");
--> statement-breakpoint

-- ── Who sees what ──
-- contact: people with Contacts who can see that contact. client / internal: the agency's team on that client
-- (app.comm_team_on), never a client's people.
CREATE FUNCTION app.meeting_can_read(p_sub uuid, p_kind text, p_contact uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT auth.uid() IS NOT NULL AND CASE WHEN p_kind = 'contact' THEN app.has_module(p_sub, 'contacts') AND app.contact_in_scope(p_sub, p_contact) ELSE app.comm_team_on(p_sub) END;
$$;
--> statement-breakpoint
CREATE FUNCTION app.meeting_can_manage(p_sub uuid, p_kind text, p_contact uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(app.meeting_can_read(p_sub, p_kind, p_contact) AND (p_kind <> 'contact' OR app.can(p_sub, 'contacts.edit')), false);
$$;
--> statement-breakpoint
ALTER TABLE public.meeting_recordings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.meeting_transcripts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.meeting_bot_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.meeting_bot_workers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY meeting_recordings_select ON public.meeting_recordings FOR SELECT TO authenticated USING (app.meeting_can_read(sub_account_id, kind, contact_id));
--> statement-breakpoint
-- Whoever can read the recording (its own policy applies here).
CREATE POLICY meeting_transcripts_select ON public.meeting_transcripts FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM public.meeting_recordings r WHERE r.id = recording_id));
--> statement-breakpoint
CREATE POLICY meeting_bot_settings_select ON public.meeting_bot_settings FOR SELECT TO authenticated USING (app.is_agency_member(agency_id));
--> statement-breakpoint
REVOKE ALL ON public.meeting_recordings, public.meeting_transcripts, public.meeting_bot_settings, public.meeting_bot_workers FROM anon, public;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.meeting_recordings, public.meeting_transcripts, public.meeting_bot_settings FROM authenticated;
--> statement-breakpoint
REVOKE ALL ON public.meeting_bot_workers FROM authenticated;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.meeting_recordings FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.meeting_transcripts FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.meeting_bot_settings FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
-- Not every check-in of the bot.
CREATE TRIGGER audit AFTER INSERT OR UPDATE OF status, starts_at, stop_requested, transcript_status, summary_status OR DELETE ON public.meeting_recordings FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.meeting_transcripts FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.meeting_bot_settings FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
-- A recording that goes (deleted, or its contact was) takes its sound with it: queued for the jobs tick, like contact files.
CREATE FUNCTION app.meeting_recording_trash() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.storage_trash (path) VALUES (OLD.path) ON CONFLICT DO NOTHING;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER meeting_recording_trash AFTER DELETE ON public.meeting_recordings FOR EACH ROW WHEN (OLD.path IS NOT NULL) EXECUTE FUNCTION app.meeting_recording_trash();
--> statement-breakpoint
-- ── Bookings on "Auto-record meetings" calendars ──
-- The Google Meet link in a text, as the bot opens it, or null.
CREATE FUNCTION app.meet_link(p_text text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT 'https://meet.google.com/' || lower(substring(p_text FROM '(?i)https://meet\.google\.com/([a-z]{3}-[a-z]{4}-[a-z]{3})(?![a-z0-9-])'));
$$;
--> statement-breakpoint
-- Brings one booking's recording in line with it: planned when it's booked with a Meet link, moved or canceled with it.
-- One already being recorded is left alone; one a person canceled stays canceled.
CREATE FUNCTION app.meeting_follow_appointment(p_appointment uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  a record;
  r public.meeting_recordings;
  v_url text;
  v_who text;
  v_title text;
BEGIN
  SELECT x.id, x.agency_id, x.sub_account_id, x.contact_id, x.starts_at, x.ends_at, x.status, x.created_by, c.name AS calendar, c.auto_record_meetings AS auto,
    coalesce(app.meet_link(x.meeting_url), CASE WHEN x.meeting_url IS NULL AND c.seats_per_slot = 1 THEN app.meet_link(c.location) END) AS url
  INTO a FROM public.appointments x JOIN public.calendars c ON c.id = x.calendar_id WHERE x.id = p_appointment;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO r FROM public.meeting_recordings m WHERE m.appointment_id = p_appointment ORDER BY m.created_at DESC, m.id LIMIT 1 FOR UPDATE;
  IF r.id IS NULL AND NOT a.auto THEN RETURN; END IF;
  IF r.status = 'recording' THEN RETURN; END IF;

  v_url := CASE WHEN a.auto AND a.status = 'booked' AND a.ends_at > now() THEN a.url END;
  IF v_url IS NULL THEN
    -- A finished meeting's recording stays what it is; one still to come goes.
    IF r.status IN ('scheduled', 'joining') AND NOT (a.auto AND a.status = 'booked' AND a.url IS NOT NULL) THEN
      UPDATE public.meeting_recordings SET status = 'canceled', cancel_reason = CASE WHEN a.auto THEN 'appointment' ELSE 'calendar_off' END, claim = NULL WHERE id = r.id;
    END IF;
    RETURN;
  END IF;

  SELECT coalesce(nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), ''), nullif(btrim(c.email), ''), c.phone) INTO v_who FROM public.contacts c WHERE c.id = a.contact_id;
  v_title := left(a.calendar || coalesce(': ' || v_who, ''), 200);
  IF r.status IN ('scheduled', 'joining') OR (r.status = 'canceled' AND r.cancel_reason IN ('appointment', 'calendar_off')) THEN
    -- The bot already on its way to the old time or link is told to leave: its claim no longer counts.
    IF r.status <> 'joining' OR r.starts_at <> a.starts_at OR r.meet_url <> v_url THEN
      UPDATE public.meeting_recordings SET status = 'scheduled', cancel_reason = NULL, claim = NULL, heartbeat_at = NULL, error = NULL,
        attempts = CASE WHEN r.status = 'scheduled' AND r.starts_at = a.starts_at THEN attempts ELSE 0 END,
        kind = CASE WHEN a.contact_id IS NULL THEN 'internal' ELSE 'contact' END, contact_id = a.contact_id, meet_url = v_url, starts_at = a.starts_at, ends_at = a.ends_at, title = v_title
      WHERE id = r.id;
    END IF;
  ELSIF r.id IS NULL OR (r.status IN ('ready', 'failed') AND r.starts_at <> a.starts_at) THEN
    INSERT INTO public.meeting_recordings (agency_id, sub_account_id, kind, title, contact_id, appointment_id, meet_url, starts_at, ends_at, created_by)
    VALUES (a.agency_id, a.sub_account_id, CASE WHEN a.contact_id IS NULL THEN 'internal' ELSE 'contact' END, v_title, a.contact_id, a.id, v_url, a.starts_at, a.ends_at, a.created_by);
  END IF;
END; $$;
--> statement-breakpoint
-- A booking never fails because of its recording.
CREATE FUNCTION app.meeting_on_appointment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  BEGIN
    IF TG_OP = 'DELETE' THEN
      UPDATE public.meeting_recordings SET status = 'canceled', cancel_reason = 'appointment', claim = NULL WHERE appointment_id = OLD.id AND status IN ('scheduled', 'joining');
    ELSE
      PERFORM app.meeting_follow_appointment(NEW.id);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'meeting recording for booking % not updated: %', coalesce(NEW.id, OLD.id), SQLERRM;
  END;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END; $$;
--> statement-breakpoint
CREATE TRIGGER meeting_appointment_changed AFTER INSERT OR UPDATE OF status, starts_at, ends_at, meeting_url, contact_id, calendar_id ON public.appointments FOR EACH ROW EXECUTE FUNCTION app.meeting_on_appointment();
--> statement-breakpoint
CREATE TRIGGER meeting_appointment_deleted BEFORE DELETE ON public.appointments FOR EACH ROW EXECUTE FUNCTION app.meeting_on_appointment();
--> statement-breakpoint
-- Turned on: bookings still to come are recorded too. Turned off: they no longer are.
CREATE FUNCTION app.meeting_on_calendar() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM app.meeting_follow_appointment(x.id) FROM public.appointments x WHERE x.calendar_id = NEW.id AND x.ends_at > now() AND x.status = 'booked';
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER meeting_calendar_changed AFTER UPDATE OF auto_record_meetings, location ON public.calendars FOR EACH ROW
  WHEN (OLD.auto_record_meetings IS DISTINCT FROM NEW.auto_record_meetings OR (NEW.auto_record_meetings AND OLD.location IS DISTINCT FROM NEW.location)) EXECUTE FUNCTION app.meeting_on_calendar();
--> statement-breakpoint
-- ── What people do ──
-- "Record a meeting": a pasted Google Meet link, now (p_starts_at null) or at a time.
CREATE FUNCTION app.meeting_record(p_sub uuid, p_kind text, p_contact uuid, p_url text, p_title text, p_starts_at timestamptz, p_minutes int) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_agency uuid;
  v_url text := app.meet_link(p_url);
  v_start timestamptz := greatest(coalesce(p_starts_at, now()), now());
  v_id uuid;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('contact', 'client', 'internal') OR (p_kind = 'contact') <> (p_contact IS NOT NULL) THEN RAISE EXCEPTION 'pick what kind of meeting this is' USING ERRCODE = '22023'; END IF;
  IF NOT app.meeting_can_manage(p_sub, p_kind, p_contact) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  SELECT s.agency_id INTO v_agency FROM public.sub_accounts s WHERE s.id = p_sub AND s.deleted_at IS NULL;
  IF v_agency IS NULL OR (p_contact IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = p_contact AND c.sub_account_id = p_sub)) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF v_url IS NULL THEN RAISE EXCEPTION 'paste a Google Meet link, like https://meet.google.com/abc-defg-hij' USING ERRCODE = '22023'; END IF;
  IF coalesce(p_minutes, 60) NOT BETWEEN 5 AND 480 OR v_start > now() + interval '90 days' THEN RAISE EXCEPTION 'pick a time in the next 90 days, and a length up to 8 hours' USING ERRCODE = '22023'; END IF;
  -- One bot per meeting, also when two people press it at once.
  PERFORM pg_advisory_xact_lock(hashtextextended('meeting:' || p_sub::text || v_url, 0));
  IF EXISTS (SELECT 1 FROM public.meeting_recordings m WHERE m.sub_account_id = p_sub AND m.meet_url = v_url
      AND (m.status IN ('joining', 'recording') OR (m.status = 'scheduled' AND m.starts_at < v_start + make_interval(mins => coalesce(p_minutes, 60)) AND m.ends_at > v_start))) THEN
    RAISE EXCEPTION 'the notetaker is already set to join this meeting' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.meeting_recordings (agency_id, sub_account_id, kind, title, contact_id, meet_url, starts_at, ends_at, created_by)
  VALUES (v_agency, p_sub, p_kind, left(coalesce(nullif(btrim(p_title), ''), CASE p_kind WHEN 'client' THEN 'Client meeting' WHEN 'internal' THEN 'Internal meeting' ELSE 'Google Meet call' END), 200),
    p_contact, v_url, v_start, v_start + make_interval(mins => coalesce(p_minutes, 60)), auth.uid())
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- The recording, locked, for someone who may change it.
CREATE FUNCTION app.meeting_managed(p_id uuid) RETURNS public.meeting_recordings
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.meeting_recordings;
BEGIN
  SELECT * INTO r FROM public.meeting_recordings m WHERE m.id = p_id FOR UPDATE;
  IF r.id IS NULL OR NOT app.meeting_can_manage(r.sub_account_id, r.kind, r.contact_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  RETURN r;
END; $$;
--> statement-breakpoint
-- Cancels one still to come; one being recorded stops, and what was recorded is kept.
CREATE FUNCTION app.meeting_stop(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.meeting_recordings := app.meeting_managed(p_id);
BEGIN
  IF r.status IN ('scheduled', 'joining') THEN UPDATE public.meeting_recordings SET status = 'canceled', cancel_reason = 'manual', claim = NULL WHERE id = r.id;
  ELSIF r.status = 'recording' THEN UPDATE public.meeting_recordings SET stop_requested = true WHERE id = r.id;
  END IF;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.meeting_delete(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.meeting_recordings := app.meeting_managed(p_id);
BEGIN
  IF r.status IN ('joining', 'recording') THEN RAISE EXCEPTION 'stop the recording first' USING ERRCODE = '22023'; END IF;
  -- A booking still to come would plan it again: it's canceled instead.
  IF r.status = 'scheduled' AND r.appointment_id IS NOT NULL THEN
    UPDATE public.meeting_recordings SET status = 'canceled', cancel_reason = 'manual' WHERE id = r.id;
  ELSE
    DELETE FROM public.meeting_recordings WHERE id = r.id;
  END IF;
END; $$;
--> statement-breakpoint
-- Transcribes again, or only sums up again when that's what failed.
CREATE FUNCTION app.meeting_retry(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.meeting_recordings := app.meeting_managed(p_id);
BEGIN
  IF r.status <> 'ready' THEN RETURN; END IF;
  UPDATE public.meeting_recordings SET run_claim = NULL, run_attempts = 0, next_run_at = now(),
    transcript_status = CASE WHEN transcript_status = 'failed' THEN 'pending' ELSE transcript_status END, transcript_error = CASE WHEN transcript_status = 'failed' THEN NULL ELSE transcript_error END,
    summary_status = CASE WHEN transcript_status = 'ready' AND summary_status = 'failed' THEN 'pending' ELSE summary_status END, summary_error = NULL
  WHERE id = r.id AND (transcript_status = 'failed' OR summary_status = 'failed');
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.meeting_bot_name(p_agency uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((SELECT s.bot_name FROM public.meeting_bot_settings s WHERE s.agency_id = p_agency),
    (SELECT CASE WHEN a.is_platform THEN 'ASR Notetaker' ELSE left(a.name, 50) || ' Notetaker' END FROM public.agencies a WHERE a.id = p_agency));
$$;
--> statement-breakpoint
-- For the page: the notetaker's name, whether a bot server is running (checked in within 3 minutes), and whether this person
-- can rename it.
CREATE FUNCTION app.meeting_setup(p_sub uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('name', app.meeting_bot_name(s.agency_id), 'canRename', app.comm_recording_can_set(s.agency_id),
    'worker', CASE WHEN w.seen IS NULL THEN 'none' WHEN w.seen > now() - interval '3 minutes' THEN 'online' ELSE 'offline' END)
  FROM public.sub_accounts s CROSS JOIN (SELECT max(x.last_seen_at) AS seen FROM public.meeting_bot_workers x) w
  WHERE s.id = p_sub AND auth.uid() IS NOT NULL AND (app.comm_team_on(p_sub) OR app.has_module(p_sub, 'contacts') OR app.has_module(p_sub, 'calendars'));
$$;
--> statement-breakpoint
CREATE FUNCTION app.meeting_set_bot_name(p_agency uuid, p_name text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.comm_recording_can_set(p_agency) THEN RAISE EXCEPTION 'only the agency''s owner or team managers can change this' USING ERRCODE = '42501'; END IF;
  IF length(btrim(coalesce(p_name, ''))) NOT BETWEEN 2 AND 60 THEN RAISE EXCEPTION 'use a name of 2 to 60 letters' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.meeting_bot_settings (agency_id, bot_name, updated_by) VALUES (p_agency, btrim(p_name), auth.uid())
  ON CONFLICT (agency_id) DO UPDATE SET bot_name = EXCLUDED.bot_name, updated_by = EXCLUDED.updated_by;
END; $$;
--> statement-breakpoint
-- ── The bot (app_service, after its secret was checked) ──
-- Meetings no bot came for, and bots that went quiet. Returns how many recordings wait for the transcriber.
CREATE FUNCTION app.meetings_settle() RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.meeting_recordings SET status = 'failed', error = 'no_worker' WHERE status = 'scheduled' AND ends_at < now();
  -- Its server restarted before it got in: another try. While recording it has 10 minutes to come back with its file, and
  -- can still hand it in later (app.meeting_bot_finish).
  UPDATE public.meeting_recordings SET status = CASE WHEN attempts < 3 AND ends_at > now() THEN 'scheduled' ELSE 'failed' END,
    error = CASE WHEN attempts < 3 AND ends_at > now() THEN NULL ELSE 'lost' END, claim = NULL
  WHERE status = 'joining' AND heartbeat_at < now() - interval '3 minutes';
  UPDATE public.meeting_recordings SET status = 'failed', error = 'lost' WHERE status = 'recording' AND heartbeat_at < now() - interval '10 minutes';
  RETURN (SELECT count(*)::int FROM public.meeting_recordings x
    WHERE ((x.transcript_status = 'pending' OR x.summary_status = 'pending') AND x.next_run_at <= now())
      OR ((x.transcript_status = 'processing' OR x.summary_status = 'processing') AND x.run_claimed_at < now() - interval '10 minutes'));
END; $$;
--> statement-breakpoint
-- A bot server checks in: what it's doing (`p_active`: [{id, claim, state}]) and how many more meetings it can take. Gets
-- the meetings to join now (from 90 seconds before they start) and the ones to leave.
CREATE FUNCTION app.meeting_bot_sync(p_worker text, p_version text, p_capacity int, p_free int, p_active jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_jobs jsonb;
  v_stop jsonb;
  v_waiting int;
BEGIN
  INSERT INTO public.meeting_bot_workers (name, version, capacity, active) VALUES (left(p_worker, 80), left(p_version, 40), p_capacity, jsonb_array_length(p_active))
  ON CONFLICT (name) DO UPDATE SET version = EXCLUDED.version, capacity = EXCLUDED.capacity, active = EXCLUDED.active, last_seen_at = now();
  DELETE FROM public.meeting_bot_workers WHERE last_seen_at < now() - interval '7 days';

  UPDATE public.meeting_recordings m SET heartbeat_at = now(), status = CASE WHEN x.state = 'recording' THEN 'recording' ELSE m.status END,
    started_at = CASE WHEN x.state = 'recording' THEN coalesce(m.started_at, now()) ELSE m.started_at END
  FROM jsonb_to_recordset(p_active) AS x(id uuid, claim uuid, state text)
  WHERE m.id = x.id AND m.claim = x.claim AND m.status IN ('joining', 'recording');
  SELECT coalesce(jsonb_agg(x.id), '[]'::jsonb) INTO v_stop FROM jsonb_to_recordset(p_active) AS x(id uuid, claim uuid, state text)
  WHERE NOT EXISTS (SELECT 1 FROM public.meeting_recordings m WHERE m.id = x.id AND m.claim = x.claim AND NOT m.stop_requested AND m.status IN ('joining', 'recording'));

  v_waiting := app.meetings_settle();
  WITH due AS (
    SELECT m.id FROM public.meeting_recordings m JOIN public.sub_accounts s ON s.id = m.sub_account_id JOIN public.agencies a ON a.id = m.agency_id
    WHERE m.status = 'scheduled' AND m.starts_at <= now() + interval '90 seconds' AND m.ends_at > now() AND s.deleted_at IS NULL AND a.deleted_at IS NULL
    ORDER BY m.starts_at, m.id LIMIT greatest(0, least(coalesce(p_free, 0), 20)) FOR UPDATE OF m SKIP LOCKED
  ), taken AS (
    UPDATE public.meeting_recordings m SET status = 'joining', claim = gen_random_uuid(), worker = left(p_worker, 80), heartbeat_at = now(), attempts = m.attempts + 1, stop_requested = false, error = NULL
    FROM due WHERE m.id = due.id RETURNING m.*
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'claim', t.claim, 'url', t.meet_url, 'botName', app.meeting_bot_name(t.agency_id), 'startsAt', t.starts_at, 'endsAt', t.ends_at) ORDER BY t.starts_at), '[]'::jsonb) INTO v_jobs FROM taken t;
  RETURN jsonb_build_object('jobs', v_jobs, 'stop', v_stop, 'waiting', v_waiting);
END; $$;
--> statement-breakpoint
-- The account whose folder this bot's file goes in, while the bot holds the recording (or just lost it).
CREATE FUNCTION app.meeting_bot_place(p_id uuid, p_claim uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.sub_account_id FROM public.meeting_recordings m WHERE m.id = p_id AND m.claim = p_claim AND (m.status IN ('joining', 'recording') OR (m.status = 'failed' AND m.error = 'lost'));
$$;
--> statement-breakpoint
CREATE FUNCTION app.meeting_bot_finish(p_id uuid, p_claim uuid, p_path text, p_mime text, p_bytes bigint, p_duration_ms int, p_participants jsonb, p_turns jsonb, p_started_at timestamptz) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.meeting_recordings SET status = 'ready', error = NULL, stop_requested = false, path = p_path, mime = p_mime, bytes = p_bytes, duration_ms = greatest(p_duration_ms, 0),
    participants = p_participants, speaker_turns = p_turns, started_at = coalesce(p_started_at, started_at, now()),
    ended_at = coalesce(p_started_at, started_at, now()) + make_interval(secs => greatest(p_duration_ms, 0) / 1000.0),
    transcript_status = 'pending', next_run_at = now(), run_attempts = 0
  WHERE id = p_id AND claim = p_claim AND (status IN ('joining', 'recording') OR (status = 'failed' AND error = 'lost'))
    AND starts_with(p_path, sub_account_id::text || '/meetings/' || id::text || '/');
  RETURN FOUND;
END; $$;
--> statement-breakpoint
-- It didn't work out. `p_retry`: worth another try while the meeting lasts (3 in all).
CREATE FUNCTION app.meeting_bot_failed(p_id uuid, p_claim uuid, p_error text, p_retry boolean) RETURNS text
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.meeting_recordings SET
    status = CASE WHEN stop_requested THEN 'canceled' WHEN p_retry AND attempts < 3 AND ends_at > now() + interval '1 minute' THEN 'scheduled' ELSE 'failed' END,
    cancel_reason = CASE WHEN stop_requested THEN 'manual' END, error = CASE WHEN stop_requested THEN NULL ELSE left(p_error, 40) END, claim = NULL, stop_requested = false
  WHERE id = p_id AND claim = p_claim AND status IN ('joining', 'recording') RETURNING status;
$$;
--> statement-breakpoint
-- ── The transcriber (app_service) ──
-- The next recording to transcribe (`p_speech`: only when the server can) or to sum up, with the agency's own AI keys
-- (sealed). A run that died is taken over after 10 minutes; after 5 tries it's failed until someone presses Retry.
CREATE FUNCTION app.meeting_run_claim(p_claim uuid, p_speech boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r public.meeting_recordings;
  v_stage text;
BEGIN
  UPDATE public.meeting_recordings SET run_claim = NULL,
    transcript_error = CASE WHEN transcript_status = 'processing' THEN 'Transcribing kept stopping. Please try again.' ELSE transcript_error END,
    summary_error = CASE WHEN summary_status = 'processing' THEN 'The summary kept stopping. Please try again.' ELSE summary_error END,
    transcript_status = CASE WHEN transcript_status = 'processing' THEN 'failed' ELSE transcript_status END,
    summary_status = CASE WHEN summary_status = 'processing' THEN 'failed' ELSE summary_status END
  WHERE (transcript_status = 'processing' OR summary_status = 'processing') AND run_claimed_at < now() - interval '10 minutes' AND run_attempts >= 5;
  SELECT x.* INTO r FROM public.meeting_recordings x
  WHERE x.status = 'ready' AND (
      (p_speech AND ((x.transcript_status = 'pending' AND x.next_run_at <= now()) OR (x.transcript_status = 'processing' AND x.run_claimed_at < now() - interval '10 minutes')))
      OR (x.summary_status = 'pending' AND x.next_run_at <= now()) OR (x.summary_status = 'processing' AND x.run_claimed_at < now() - interval '10 minutes'))
  ORDER BY x.next_run_at LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF r.id IS NULL THEN RETURN NULL; END IF;
  v_stage := CASE WHEN r.transcript_status = 'ready' THEN 'summary' ELSE 'transcript' END;
  UPDATE public.meeting_recordings SET run_claim = p_claim, run_claimed_at = now(), run_attempts = run_attempts + 1,
    transcript_status = CASE WHEN v_stage = 'transcript' THEN 'processing' ELSE transcript_status END,
    summary_status = CASE WHEN v_stage = 'summary' THEN 'processing' ELSE summary_status END
  WHERE id = r.id;
  RETURN jsonb_build_object('id', r.id, 'stage', v_stage, 'agency_id', r.agency_id, 'title', r.title, 'kind', r.kind, 'path', r.path, 'mime', r.mime, 'bytes', r.bytes, 'duration_ms', r.duration_ms,
    'participants', r.participants, 'turns', CASE WHEN v_stage = 'transcript' THEN r.speaker_turns ELSE '[]'::jsonb END,
    'transcript', CASE WHEN v_stage = 'summary' THEN (SELECT jsonb_build_object('text', t.text, 'segments', t.segments) FROM public.meeting_transcripts t WHERE t.recording_id = r.id) END,
    'keys', CASE WHEN v_stage = 'summary' THEN coalesce((SELECT jsonb_agg(jsonb_build_object('provider', k.provider, 'model', k.model, 'key', k.encrypted_key) ORDER BY k.updated_at DESC) FROM public.agency_ai_keys k WHERE k.agency_id = r.agency_id), '[]'::jsonb) END);
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.meeting_run_transcribed(p_id uuid, p_claim uuid, p_text text, p_segments jsonb, p_language text, p_provider text, p_model text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.meeting_recordings;
BEGIN
  -- Nothing was said: nothing to sum up.
  UPDATE public.meeting_recordings SET transcript_status = 'ready', transcript_error = NULL, run_claim = NULL, run_attempts = 0, summary_error = NULL,
    summary_status = CASE WHEN btrim(p_text) = '' THEN 'waiting' ELSE 'pending' END, next_run_at = CASE WHEN btrim(p_text) = '' THEN NULL ELSE now() END
  WHERE id = p_id AND run_claim = p_claim AND transcript_status = 'processing' RETURNING * INTO r;
  IF r.id IS NULL THEN RETURN false; END IF;
  INSERT INTO public.meeting_transcripts (recording_id, agency_id, sub_account_id, text, segments, language, provider, model)
  VALUES (r.id, r.agency_id, r.sub_account_id, p_text, coalesce(p_segments, '[]'::jsonb), p_language, p_provider, p_model)
  ON CONFLICT (recording_id) DO UPDATE SET text = EXCLUDED.text, segments = EXCLUDED.segments, language = EXCLUDED.language, provider = EXCLUDED.provider, model = EXCLUDED.model;
  RETURN true;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.meeting_run_summarized(p_id uuid, p_claim uuid, p_summary text, p_actions jsonb, p_decisions jsonb, p_provider text, p_model text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.meeting_recordings SET summary_status = 'ready', summary_error = NULL, run_claim = NULL, next_run_at = NULL WHERE id = p_id AND run_claim = p_claim AND summary_status = 'processing';
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.meeting_transcripts SET summary = p_summary, action_items = p_actions, decisions = p_decisions, summary_provider = p_provider, summary_model = p_model WHERE recording_id = p_id;
  RETURN true;
END; $$;
--> statement-breakpoint
-- It didn't work: again in a while (`p_retry`, up to 5 tries), or failed with a reason people can read.
CREATE FUNCTION app.meeting_run_failed(p_id uuid, p_claim uuid, p_error text, p_retry boolean) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.meeting_recordings SET run_claim = NULL,
    transcript_error = CASE WHEN transcript_status = 'processing' THEN left(p_error, 300) ELSE transcript_error END,
    summary_error = CASE WHEN summary_status = 'processing' THEN left(p_error, 300) ELSE summary_error END,
    transcript_status = CASE WHEN transcript_status <> 'processing' THEN transcript_status WHEN p_retry AND run_attempts < 5 THEN 'pending' ELSE 'failed' END,
    summary_status = CASE WHEN summary_status <> 'processing' THEN summary_status WHEN p_retry AND run_attempts < 5 THEN 'pending' ELSE 'failed' END,
    next_run_at = CASE WHEN p_retry AND run_attempts < 5 THEN now() + make_interval(mins => run_attempts * run_attempts) ELSE next_run_at END
  WHERE id = p_id AND run_claim = p_claim;
$$;
--> statement-breakpoint
-- ── Merging contacts ──
-- As in 1253, with the notetaker's recordings moving over too.
CREATE OR REPLACE FUNCTION app.merge_contacts(p_keep uuid, p_merge uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE k public.contacts; m public.contacts; kc uuid; mc uuid; v_label text;
BEGIN
  SELECT * INTO k FROM public.contacts WHERE id = p_keep;
  SELECT * INTO m FROM public.contacts WHERE id = p_merge;
  IF k.id IS NULL OR m.id IS NULL OR k.sub_account_id <> m.sub_account_id
    OR NOT app.can(k.sub_account_id, 'contacts.edit') OR NOT app.can(k.sub_account_id, 'contacts.delete')
    OR NOT app.contact_in_scope(k.sub_account_id, k.id) OR NOT app.contact_in_scope(m.sub_account_id, m.id) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF k.id = m.id THEN
    RAISE EXCEPTION 'pick two different contacts' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.merging', 'on', true);

  -- Plain links.
  UPDATE public.contact_notes SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.contact_tasks SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.contact_calls SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.contact_files SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.meeting_recordings SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.opportunities SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.appointments SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.form_submissions SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.orders SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.subscriptions SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.workflow_events SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.meta_event_log SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.meta_event_queue SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.trigger_link_clicks SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.webinar_watch_sessions SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.community_posts SET author_contact_id = k.id WHERE author_contact_id = m.id;
  UPDATE public.community_comments SET author_contact_id = k.id WHERE author_contact_id = m.id;
  UPDATE public.social_identities SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.social_comments SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.social_leads SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.billing_documents SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.lesson_comments SET author_contact_id = k.id WHERE author_contact_id = m.id;
  UPDATE public.reputation_requests SET contact_id = k.id WHERE contact_id = m.id;

  -- Automation runs: a live run of an automation the kept contact is also in is cancelled first.
  UPDATE public.workflow_enrollments e SET status = 'cancelled'
  WHERE e.contact_id = m.id AND e.status = 'active'
    AND EXISTS (SELECT 1 FROM public.workflow_enrollments x WHERE x.workflow_id = e.workflow_id AND x.contact_id = k.id AND x.status = 'active');
  UPDATE public.workflow_enrollments SET contact_id = k.id WHERE contact_id = m.id;

  -- One per contact and thing: move what the kept contact doesn't have; drop the rest.
  UPDATE public.broadcast_recipients r SET contact_id = k.id WHERE r.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.broadcast_recipients x WHERE x.broadcast_id = r.broadcast_id AND x.contact_id = k.id);
  DELETE FROM public.broadcast_recipients WHERE contact_id = m.id;
  UPDATE public.community_likes l SET contact_id = k.id WHERE l.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.community_likes x WHERE x.post_id = l.post_id AND x.contact_id = k.id);
  DELETE FROM public.community_likes WHERE contact_id = m.id;
  UPDATE public.community_comment_likes l SET contact_id = k.id WHERE l.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.community_comment_likes x WHERE x.comment_id = l.comment_id AND x.contact_id = k.id);
  DELETE FROM public.community_comment_likes WHERE contact_id = m.id;
  UPDATE public.community_post_follows f SET contact_id = k.id WHERE f.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.community_post_follows x WHERE x.post_id = f.post_id AND x.contact_id = k.id);
  DELETE FROM public.community_post_follows WHERE contact_id = m.id;
  UPDATE public.community_members c SET contact_id = k.id WHERE c.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.community_members x WHERE x.community_id = c.community_id AND x.contact_id = k.id);
  DELETE FROM public.community_members WHERE contact_id = m.id;
  UPDATE public.course_enrollments c SET contact_id = k.id WHERE c.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.course_enrollments x WHERE x.course_id = c.course_id AND x.contact_id = k.id);
  DELETE FROM public.course_enrollments WHERE contact_id = m.id;
  UPDATE public.webinar_registrations r SET contact_id = k.id WHERE r.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.webinar_registrations x WHERE x.webinar_id = r.webinar_id AND x.session_at IS NOT DISTINCT FROM r.session_at AND x.contact_id = k.id);
  DELETE FROM public.webinar_registrations WHERE contact_id = m.id;
  UPDATE public.contact_assignees a SET contact_id = k.id WHERE a.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.contact_assignees x WHERE x.user_id = a.user_id AND x.contact_id = k.id);
  UPDATE public.custom_object_record_contacts l SET contact_id = k.id WHERE l.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.custom_object_record_contacts x WHERE x.record_id = l.record_id AND x.contact_id = k.id);
  UPDATE public.member_profiles SET contact_id = k.id WHERE contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.member_profiles x WHERE x.contact_id = k.id);

  -- Conversations: one per contact. Move the duplicate's, or its messages into the kept contact's.
  SELECT id INTO kc FROM public.conversations WHERE contact_id = k.id;
  SELECT id INTO mc FROM public.conversations WHERE contact_id = m.id;
  IF mc IS NOT NULL AND kc IS NULL THEN
    UPDATE public.conversations SET contact_id = k.id WHERE id = mc;
  ELSIF mc IS NOT NULL THEN
    UPDATE public.messages SET conversation_id = kc WHERE conversation_id = mc;
    UPDATE public.conversations c SET
      unread_count = c.unread_count + d.unread_count,
      last_message_at = greatest(c.last_message_at, d.last_message_at),
      last_message_preview = CASE WHEN d.last_message_at > c.last_message_at OR c.last_message_at IS NULL THEN d.last_message_preview ELSE c.last_message_preview END,
      last_inbound_whatsapp_at = greatest(c.last_inbound_whatsapp_at, d.last_inbound_whatsapp_at),
      assigned_user_id = coalesce(c.assigned_user_id, d.assigned_user_id)
    FROM public.conversations d WHERE c.id = kc AND d.id = mc;
  END IF;

  -- Remove the duplicate (frees its email for the kept contact), then fill in the kept contact.
  DELETE FROM public.contacts WHERE id = m.id;
  UPDATE public.contacts SET
    first_name = coalesce(nullif(btrim(k.first_name), ''), m.first_name),
    last_name = coalesce(nullif(btrim(k.last_name), ''), m.last_name),
    email = coalesce(nullif(btrim(k.email), ''), m.email),
    email_status = CASE WHEN nullif(btrim(k.email), '') IS NULL AND m.email IS NOT NULL THEN m.email_status ELSE k.email_status END,
    email_status_at = CASE WHEN nullif(btrim(k.email), '') IS NULL AND m.email IS NOT NULL THEN m.email_status_at ELSE k.email_status_at END,
    phone = coalesce(nullif(btrim(k.phone), ''), m.phone),
    company_name = coalesce(nullif(btrim(k.company_name), ''), m.company_name),
    source = coalesce(nullif(btrim(k.source), ''), m.source),
    owner_user_id = coalesce(k.owner_user_id, m.owner_user_id),
    tags = k.tags || coalesce(array(SELECT t FROM unnest(m.tags) t WHERE NOT t = ANY (k.tags)), '{}'::text[]),
    custom_fields = coalesce(m.custom_fields, '{}'::jsonb) || coalesce(k.custom_fields, '{}'::jsonb),
    dnd_channels = ARRAY(SELECT DISTINCT x FROM unnest(k.dnd_channels || m.dnd_channels) x ORDER BY x),
    unsubscribed_at = CASE WHEN k.unsubscribed_at IS NULL THEN m.unsubscribed_at WHEN m.unsubscribed_at IS NULL THEN k.unsubscribed_at ELSE least(k.unsubscribed_at, m.unsubscribed_at) END,
    created_at = least(k.created_at, m.created_at)
  WHERE id = k.id;

  v_label := coalesce(nullif(btrim(concat_ws(' ', m.first_name, m.last_name)), ''), m.email, m.phone, 'a contact');
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body, author_user_id)
  VALUES (k.agency_id, k.sub_account_id, k.id,
    'Merged with ' || v_label || coalesce(' (' || nullif(concat_ws(', ', CASE WHEN m.email IS NOT NULL AND m.email IS DISTINCT FROM k.email THEN m.email END, CASE WHEN m.phone IS NOT NULL AND m.phone IS DISTINCT FROM k.phone THEN m.phone END), '') || ')', '') || '.',
    auth.uid());
  PERFORM set_config('app.merging', '', true);
  RETURN k.id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.meeting_can_read(uuid, text, uuid),
  app.meeting_can_manage(uuid, text, uuid),
  app.meeting_record(uuid, text, uuid, text, text, timestamptz, int),
  app.meeting_stop(uuid),
  app.meeting_delete(uuid),
  app.meeting_retry(uuid),
  app.meeting_setup(uuid),
  app.meeting_set_bot_name(uuid, text),
  app.meetings_settle(),
  app.meeting_bot_sync(text, text, int, int, jsonb),
  app.meeting_bot_place(uuid, uuid),
  app.meeting_bot_finish(uuid, uuid, text, text, bigint, int, jsonb, jsonb, timestamptz),
  app.meeting_bot_failed(uuid, uuid, text, boolean),
  app.meeting_run_claim(uuid, boolean),
  app.meeting_run_transcribed(uuid, uuid, text, jsonb, text, text, text),
  app.meeting_run_summarized(uuid, uuid, text, jsonb, jsonb, text, text),
  app.meeting_run_failed(uuid, uuid, text, boolean),
  app.meet_link(text),
  app.meeting_follow_appointment(uuid),
  app.meeting_on_appointment(),
  app.meeting_on_calendar(),
  app.meeting_recording_trash(),
  app.meeting_managed(uuid),
  app.meeting_bot_name(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.meeting_can_read(uuid, text, uuid),
  app.meeting_can_manage(uuid, text, uuid),
  app.meeting_record(uuid, text, uuid, text, text, timestamptz, int),
  app.meeting_stop(uuid),
  app.meeting_delete(uuid),
  app.meeting_retry(uuid),
  app.meeting_setup(uuid),
  app.meeting_set_bot_name(uuid, text) TO authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.meetings_settle(),
  app.meeting_bot_sync(text, text, int, int, jsonb),
  app.meeting_bot_place(uuid, uuid),
  app.meeting_bot_finish(uuid, uuid, text, text, bigint, int, jsonb, jsonb, timestamptz),
  app.meeting_bot_failed(uuid, uuid, text, boolean),
  app.meeting_run_claim(uuid, boolean),
  app.meeting_run_transcribed(uuid, uuid, text, jsonb, text, text, text),
  app.meeting_run_summarized(uuid, uuid, text, jsonb, jsonb, text, text),
  app.meeting_run_failed(uuid, uuid, text, boolean) TO app_service;
