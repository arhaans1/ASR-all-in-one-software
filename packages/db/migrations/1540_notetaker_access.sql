CREATE TABLE "meeting_account_access" (
	"sub_account_id" uuid PRIMARY KEY NOT NULL,
	"agency_id" uuid NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "meeting_agency_access" (
	"agency_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Put back below with one more allowed reason: nothing that was valid stops being valid.
ALTER TABLE "meeting_recordings" DROP CONSTRAINT "meeting_recordings_cancel_check";--> statement-breakpoint
ALTER TABLE "comm_meetings" ADD COLUMN "notetaker" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "meeting_recordings" ADD COLUMN "comm_meeting_id" uuid;--> statement-breakpoint
ALTER TABLE "meeting_recordings" ADD COLUMN "counts_for_agency" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "meeting_account_access" ADD CONSTRAINT "meeting_account_access_updated_by_profiles_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_account_access" ADD CONSTRAINT "meeting_account_access_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_agency_access" ADD CONSTRAINT "meeting_agency_access_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_agency_access" ADD CONSTRAINT "meeting_agency_access_updated_by_profiles_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "meeting_account_access_agency_idx" ON "meeting_account_access" USING btree ("agency_id");--> statement-breakpoint
ALTER TABLE "meeting_recordings" ADD CONSTRAINT "meeting_recordings_comm_meeting_id_comm_meetings_id_fk" FOREIGN KEY ("comm_meeting_id") REFERENCES "public"."comm_meetings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "meeting_recordings_comm_meeting_live_key" ON "meeting_recordings" USING btree ("comm_meeting_id") WHERE comm_meeting_id is not null and status in ('scheduled', 'joining', 'recording');--> statement-breakpoint
ALTER TABLE "meeting_recordings" ADD CONSTRAINT "meeting_recordings_cancel_check" CHECK ("meeting_recordings"."cancel_reason" is null or "meeting_recordings"."cancel_reason" in ('appointment', 'manual', 'calendar_off', 'access_off'));
--> statement-breakpoint


-- ── Who may use it ──
-- Off unless both say on: the super admin for the agency, and the agency for the account. No row is off.
CREATE FUNCTION app.meeting_enabled(p_sub uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.sub_accounts s JOIN public.agencies a ON a.id = s.agency_id
    JOIN public.meeting_agency_access g ON g.agency_id = s.agency_id AND g.enabled
    JOIN public.meeting_account_access x ON x.sub_account_id = s.id AND x.enabled
    WHERE s.id = p_sub AND s.deleted_at IS NULL AND a.deleted_at IS NULL);
$$;
--> statement-breakpoint
-- The agency's own account (kind 'internal') has it: what its Client Hub meetings with clients count under.
CREATE FUNCTION app.meeting_agency_enabled(p_agency uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.agency_id = p_agency AND s.kind = 'internal' AND app.meeting_enabled(s.id));
$$;
--> statement-breakpoint
CREATE FUNCTION app.meeting_allowed(p_agency uuid, p_sub uuid, p_for_agency boolean) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN p_for_agency THEN app.meeting_agency_enabled(p_agency) ELSE app.meeting_enabled(p_sub) END;
$$;
--> statement-breakpoint
ALTER TABLE public.meeting_agency_access ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.meeting_account_access ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY meeting_agency_access_select ON public.meeting_agency_access FOR SELECT TO authenticated USING (app.is_agency_member(agency_id));
--> statement-breakpoint
CREATE POLICY meeting_account_access_select ON public.meeting_account_access FOR SELECT TO authenticated USING (app.is_agency_member(agency_id));
--> statement-breakpoint
REVOKE ALL ON public.meeting_agency_access, public.meeting_account_access FROM anon, public;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.meeting_agency_access, public.meeting_account_access FROM authenticated;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.meeting_agency_access FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.meeting_account_access FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.meeting_agency_access FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.meeting_account_access FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
-- ── The same steps as in 1537, now asking first ──
CREATE OR REPLACE FUNCTION app.meeting_record(p_sub uuid, p_kind text, p_contact uuid, p_url text, p_title text, p_starts_at timestamptz, p_minutes int) RETURNS uuid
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
  IF NOT app.meeting_enabled(p_sub) THEN RAISE EXCEPTION 'the notetaker is turned off for this account' USING ERRCODE = '22023'; END IF;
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
CREATE OR REPLACE FUNCTION app.meeting_follow_appointment(p_appointment uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  a record;
  r public.meeting_recordings;
  v_url text;
  v_who text;
  v_title text;
  v_access boolean;
  v_auto boolean;
BEGIN
  SELECT x.id, x.agency_id, x.sub_account_id, x.contact_id, x.starts_at, x.ends_at, x.status, x.created_by, c.name AS calendar, c.auto_record_meetings AS auto,
    coalesce(app.meet_link(x.meeting_url), CASE WHEN x.meeting_url IS NULL AND c.seats_per_slot = 1 THEN app.meet_link(c.location) END) AS url
  INTO a FROM public.appointments x JOIN public.calendars c ON c.id = x.calendar_id WHERE x.id = p_appointment;
  IF NOT FOUND THEN RETURN; END IF;
  -- The calendar's switch counts only while the account has the notetaker.
  v_access := app.meeting_enabled(a.sub_account_id);
  v_auto := a.auto AND v_access;
  SELECT * INTO r FROM public.meeting_recordings m WHERE m.appointment_id = p_appointment ORDER BY m.created_at DESC, m.id LIMIT 1 FOR UPDATE;
  IF r.id IS NULL AND NOT v_auto THEN RETURN; END IF;
  IF r.status = 'recording' THEN RETURN; END IF;

  v_url := CASE WHEN v_auto AND a.status = 'booked' AND a.ends_at > now() THEN a.url END;
  IF v_url IS NULL THEN
    -- A finished meeting's recording stays what it is; one still to come goes.
    IF r.status IN ('scheduled', 'joining') AND NOT (v_auto AND a.status = 'booked' AND a.url IS NOT NULL) THEN
      UPDATE public.meeting_recordings SET status = 'canceled', cancel_reason = CASE WHEN NOT v_access THEN 'access_off' WHEN a.auto THEN 'appointment' ELSE 'calendar_off' END, claim = NULL WHERE id = r.id;
    END IF;
    RETURN;
  END IF;

  SELECT coalesce(nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), ''), nullif(btrim(c.email), ''), c.phone) INTO v_who FROM public.contacts c WHERE c.id = a.contact_id;
  v_title := left(a.calendar || coalesce(': ' || v_who, ''), 200);
  IF r.status IN ('scheduled', 'joining') OR (r.status = 'canceled' AND r.cancel_reason IN ('appointment', 'calendar_off', 'access_off')) THEN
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
CREATE OR REPLACE FUNCTION app.meeting_bot_sync(p_worker text, p_version text, p_capacity int, p_free int, p_active jsonb) RETURNS jsonb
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
      -- Never for an account without it, whatever planned the meeting.
      AND app.meeting_allowed(m.agency_id, m.sub_account_id, m.counts_for_agency)
    ORDER BY m.starts_at, m.id LIMIT greatest(0, least(coalesce(p_free, 0), 20)) FOR UPDATE OF m SKIP LOCKED
  ), taken AS (
    UPDATE public.meeting_recordings m SET status = 'joining', claim = gen_random_uuid(), worker = left(p_worker, 80), heartbeat_at = now(), attempts = m.attempts + 1, stop_requested = false, error = NULL
    FROM due WHERE m.id = due.id RETURNING m.*
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'claim', t.claim, 'url', t.meet_url, 'botName', app.meeting_bot_name(t.agency_id), 'startsAt', t.starts_at, 'endsAt', t.ends_at) ORDER BY t.starts_at), '[]'::jsonb) INTO v_jobs FROM taken t;
  RETURN jsonb_build_object('jobs', v_jobs, 'stop', v_stop, 'waiting', v_waiting);
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.meeting_run_claim(p_claim uuid, p_speech boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r public.meeting_recordings;
  v_stage text;
BEGIN
  -- Turned off since: what was recorded can be played, but isn't sent to be transcribed or summed up (Retry works once it's on).
  UPDATE public.meeting_recordings x SET run_claim = NULL,
    transcript_error = CASE WHEN x.transcript_status = 'pending' THEN 'The notetaker is turned off for this account.' ELSE x.transcript_error END,
    summary_error = CASE WHEN x.summary_status = 'pending' THEN 'The notetaker is turned off for this account.' ELSE x.summary_error END,
    transcript_status = CASE WHEN x.transcript_status = 'pending' THEN 'failed' ELSE x.transcript_status END,
    summary_status = CASE WHEN x.summary_status = 'pending' THEN 'failed' ELSE x.summary_status END
  WHERE (x.transcript_status = 'pending' OR x.summary_status = 'pending') AND NOT app.meeting_allowed(x.agency_id, x.sub_account_id, x.counts_for_agency);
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
CREATE OR REPLACE FUNCTION app.meeting_retry(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.meeting_recordings := app.meeting_managed(p_id);
BEGIN
  IF r.status <> 'ready' THEN RETURN; END IF;
  IF NOT app.meeting_allowed(r.agency_id, r.sub_account_id, r.counts_for_agency) THEN RAISE EXCEPTION 'the notetaker is turned off for this account' USING ERRCODE = '22023'; END IF;
  UPDATE public.meeting_recordings SET run_claim = NULL, run_attempts = 0, next_run_at = now(),
    transcript_status = CASE WHEN transcript_status = 'failed' THEN 'pending' ELSE transcript_status END, transcript_error = CASE WHEN transcript_status = 'failed' THEN NULL ELSE transcript_error END,
    summary_status = CASE WHEN transcript_status = 'ready' AND summary_status = 'failed' THEN 'pending' ELSE summary_status END, summary_error = NULL
  WHERE id = r.id AND (transcript_status = 'failed' OR summary_status = 'failed');
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.meeting_setup(p_sub uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('name', app.meeting_bot_name(s.agency_id), 'canRename', app.comm_recording_can_set(s.agency_id),
    'enabled', app.meeting_enabled(s.id), 'hub', app.meeting_agency_enabled(s.agency_id),
    'worker', CASE WHEN w.seen IS NULL THEN 'none' WHEN w.seen > now() - interval '3 minutes' THEN 'online' ELSE 'offline' END)
  FROM public.sub_accounts s CROSS JOIN (SELECT max(x.last_seen_at) AS seen FROM public.meeting_bot_workers x) w
  WHERE s.id = p_sub AND auth.uid() IS NOT NULL AND (app.comm_team_on(p_sub) OR app.has_module(p_sub, 'contacts') OR app.has_module(p_sub, 'calendars'));
$$;
--> statement-breakpoint
-- ── Client Hub meetings ──
-- Brings a Client Hub meeting's recording in line with it, once its Google Meet link is there. `p_again`: someone pressed
-- Record, so one that was canceled or didn't work is planned anew. Client chats only: never an account's own My team.
CREATE FUNCTION app.meeting_follow_comm(p_meeting uuid, p_again boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  h record;
  r public.meeting_recordings;
  v_access boolean;
BEGIN
  SELECT m.*, app.meet_link(m.meet_url) AS url INTO h FROM public.comm_meetings m JOIN public.comm_conversations c ON c.id = m.conversation_id
  WHERE m.id = p_meeting AND c.kind = 'client' AND m.sub_account_id IS NOT NULL;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO r FROM public.meeting_recordings x WHERE x.comm_meeting_id = p_meeting ORDER BY x.created_at DESC, x.id LIMIT 1 FOR UPDATE;
  IF r.status IN ('joining', 'recording') AND h.notetaker THEN RETURN; END IF;
  v_access := app.meeting_agency_enabled(h.agency_id);
  IF NOT (h.notetaker AND v_access AND h.url IS NOT NULL) THEN
    IF r.status IN ('scheduled', 'joining') THEN
      UPDATE public.meeting_recordings SET status = 'canceled', cancel_reason = CASE WHEN v_access THEN 'manual' ELSE 'access_off' END, claim = NULL WHERE id = r.id;
    END IF;
    RETURN;
  END IF;
  IF h.ends_at <= now() OR r.status = 'scheduled' THEN RETURN; END IF;
  IF r.status = 'canceled' AND (r.cancel_reason = 'access_off' OR p_again) THEN
    UPDATE public.meeting_recordings SET status = 'scheduled', cancel_reason = NULL, claim = NULL, heartbeat_at = NULL, error = NULL, attempts = 0, stop_requested = false, meet_url = h.url WHERE id = r.id;
  ELSIF r.id IS NULL OR (p_again AND r.status IN ('ready', 'failed')) THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('meeting:' || h.sub_account_id::text || h.url, 0));
    -- Someone already sent it there by pasting the link.
    IF EXISTS (SELECT 1 FROM public.meeting_recordings x WHERE x.sub_account_id = h.sub_account_id AND x.meet_url = h.url
        AND x.status IN ('scheduled', 'joining', 'recording') AND x.starts_at < h.ends_at AND x.ends_at > h.starts_at) THEN RETURN; END IF;
    INSERT INTO public.meeting_recordings (agency_id, sub_account_id, kind, title, comm_meeting_id, counts_for_agency, meet_url, starts_at, ends_at, created_by)
    VALUES (h.agency_id, h.sub_account_id, CASE WHEN cardinality(h.client_guest_ids) > 0 THEN 'client' ELSE 'internal' END, h.title, h.id, true, h.url, h.starts_at, h.ends_at, h.created_by);
  END IF;
END; $$;
--> statement-breakpoint
-- A meeting's invites never fail because of its recording.
CREATE FUNCTION app.meeting_on_comm() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  BEGIN
    PERFORM app.meeting_follow_comm(NEW.id, false);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'meeting recording for hub meeting % not updated: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER meeting_comm_changed AFTER UPDATE OF meet_url ON public.comm_meetings FOR EACH ROW WHEN (NEW.notetaker) EXECUTE FUNCTION app.meeting_on_comm();
--> statement-breakpoint
-- Turns the notetaker on or off for a Client Hub meeting. `p_on` null: the default, on when the client is invited.
-- False when it stays off: not the agency's team on this client, or the agency's own account doesn't have it.
CREATE FUNCTION app.comm_meeting_notetaker(p_meeting uuid, p_on boolean, p_again boolean) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  h record;
  v_on boolean;
BEGIN
  SELECT m.id, m.agency_id, m.sub_account_id, m.client_guest_ids INTO h FROM public.comm_meetings m JOIN public.comm_conversations c ON c.id = m.conversation_id
  WHERE m.id = p_meeting AND c.kind = 'client' AND m.sub_account_id IS NOT NULL FOR UPDATE OF m;
  IF NOT FOUND OR NOT coalesce(app.comm_team_on(h.sub_account_id), false) THEN RETURN false; END IF;
  v_on := coalesce(p_on, cardinality(h.client_guest_ids) > 0) AND app.meeting_agency_enabled(h.agency_id);
  UPDATE public.comm_meetings SET notetaker = v_on WHERE id = h.id AND notetaker IS DISTINCT FROM v_on;
  PERFORM app.meeting_follow_comm(h.id, coalesce(p_again, false) AND v_on);
  RETURN v_on;
END; $$;
--> statement-breakpoint
-- ── The switches ──
-- After a switch moved. Off: meetings still to come are canceled, and one being recorded stops (what was recorded is
-- kept). On: bookings on auto-record calendars and Client Hub meetings still to come are planned again.
CREATE FUNCTION app.meeting_access_changed(p_agency uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.meeting_recordings m SET status = CASE WHEN m.status = 'recording' THEN m.status ELSE 'canceled' END,
    cancel_reason = CASE WHEN m.status = 'recording' THEN m.cancel_reason ELSE 'access_off' END,
    claim = CASE WHEN m.status = 'recording' THEN m.claim END, stop_requested = m.status = 'recording'
  WHERE m.agency_id = p_agency AND m.status IN ('scheduled', 'joining', 'recording') AND NOT app.meeting_allowed(m.agency_id, m.sub_account_id, m.counts_for_agency);
  PERFORM app.meeting_follow_appointment(x.id) FROM public.calendars c JOIN public.appointments x ON x.calendar_id = c.id AND x.status = 'booked' AND x.ends_at > now()
  WHERE c.agency_id = p_agency AND c.auto_record_meetings AND app.meeting_enabled(c.sub_account_id);
  IF app.meeting_agency_enabled(p_agency) THEN
    PERFORM app.meeting_follow_comm(m.id, false) FROM public.comm_meetings m WHERE m.agency_id = p_agency AND m.notetaker AND m.ends_at > now();
  END IF;
END; $$;
--> statement-breakpoint
-- The super admin's switch for an agency. What the agency picked for its accounts is kept for when it's on again.
CREATE FUNCTION app.meeting_set_agency_access(p_agency uuid, p_on boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = auth.uid() AND a.role <> 'support') THEN RAISE EXCEPTION 'only super admins can change this' USING ERRCODE = '42501'; END IF;
  IF p_on IS NULL OR NOT EXISTS (SELECT 1 FROM public.agencies a WHERE a.id = p_agency AND a.deleted_at IS NULL) THEN RAISE EXCEPTION 'that agency doesn''t exist' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.meeting_agency_access (agency_id, enabled, updated_by) VALUES (p_agency, p_on, auth.uid())
  ON CONFLICT (agency_id) DO UPDATE SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by;
  PERFORM app.meeting_access_changed(p_agency);
END; $$;
--> statement-breakpoint
-- The agency's switches for its accounts: [{ id, enabled }], only the ones that moved. Its owners and team managers.
CREATE FUNCTION app.meeting_set_account_access(p_agency uuid, p_changes jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT coalesce(app.comm_recording_can_set(p_agency), false) THEN RAISE EXCEPTION 'only the agency''s owner or team managers can change this' USING ERRCODE = '42501'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_changes) AS x(id uuid, enabled boolean) WHERE x.enabled IS NULL
      OR NOT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = x.id AND s.agency_id = p_agency AND s.deleted_at IS NULL)
      OR app.client_hidden_from(x.id, auth.uid())) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_changes) AS x(id uuid, enabled boolean) WHERE x.enabled)
    AND NOT EXISTS (SELECT 1 FROM public.meeting_agency_access g WHERE g.agency_id = p_agency AND g.enabled) THEN
    RAISE EXCEPTION 'the notetaker isn''t turned on for your agency yet' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.meeting_account_access (sub_account_id, agency_id, enabled, updated_by)
  SELECT x.id, p_agency, bool_and(x.enabled), auth.uid() FROM jsonb_to_recordset(p_changes) AS x(id uuid, enabled boolean) GROUP BY x.id
  ON CONFLICT (sub_account_id) DO UPDATE SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by;
  PERFORM app.meeting_access_changed(p_agency);
END; $$;
--> statement-breakpoint
-- Which agencies have it, for the super admin's list; nothing for anyone else.
CREATE FUNCTION app.meeting_agencies_on() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT g.agency_id FROM public.meeting_agency_access g WHERE g.enabled AND app.is_platform_admin();
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.meeting_enabled(uuid), app.meeting_agency_enabled(uuid), app.meeting_allowed(uuid, uuid, boolean), app.meeting_follow_comm(uuid, boolean),
  app.meeting_on_comm(), app.comm_meeting_notetaker(uuid, boolean, boolean), app.meeting_access_changed(uuid), app.meeting_set_agency_access(uuid, boolean),
  app.meeting_set_account_access(uuid, jsonb), app.meeting_agencies_on() FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.comm_meeting_notetaker(uuid, boolean, boolean), app.meeting_set_agency_access(uuid, boolean),
  app.meeting_set_account_access(uuid, jsonb), app.meeting_agencies_on() TO authenticated;
--> statement-breakpoint
-- ── Who starts with it ──
-- ASR Media Pro, its own account, and the Meta App Review Demo account for live testing. Everyone else is off.
INSERT INTO public.meeting_agency_access (agency_id, enabled) SELECT a.id, true FROM public.agencies a WHERE a.id = 'fd0d9f97-02c7-4c59-9c75-62238ebedd3a' ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO public.meeting_account_access (sub_account_id, agency_id, enabled)
SELECT s.id, s.agency_id, true FROM public.sub_accounts s
WHERE s.agency_id = 'fd0d9f97-02c7-4c59-9c75-62238ebedd3a' AND s.id IN ('49d4dca5-8a99-426f-9f57-5b77f3e5662b', 'ac941944-0b1b-4f23-a0f2-73196937a76a') ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Auto-record on ASR Media Pro's "CAM™ Coaching Business Scaling Call" calendar; bookings still to come are planned with it.
UPDATE public.calendars SET auto_record_meetings = true
WHERE id = 'e94c0296-9ed6-40ab-a58e-410a6aa1fe31' AND sub_account_id = '49d4dca5-8a99-426f-9f57-5b77f3e5662b' AND NOT auto_record_meetings;
--> statement-breakpoint
-- Meetings already planned for accounts that are off now.
SELECT app.meeting_access_changed(x.agency_id) FROM (SELECT DISTINCT m.agency_id FROM public.meeting_recordings m WHERE m.status IN ('scheduled', 'joining', 'recording')) x;
