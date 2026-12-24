-- Recordings of client calls and their transcripts (docs/COMM-HUB.md "Call recordings"): made by the page of one of the
-- agency's people on the call, kept in a private bucket, transcribed in the background. Only the agency's team on that
-- client can read any of it; clients are told while a call is recorded and get nothing else. Only adds: the deploy before
-- it keeps working.
CREATE TABLE "comm_call_recording_settings" (
	"agency_id" uuid PRIMARY KEY NOT NULL,
	"auto_record" boolean DEFAULT true NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "comm_call_recordings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"call_id" uuid,
	"recorder_user_id" uuid,
	"session" uuid NOT NULL,
	"auto" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'recording' NOT NULL,
	"stop_reason" text,
	"stopped_by" uuid,
	"mime" text NOT NULL,
	"parts" integer DEFAULT 0 NOT NULL,
	"bytes" bigint DEFAULT 0 NOT NULL,
	"duration_ms" integer DEFAULT 0 NOT NULL,
	"participants" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"path" text,
	"transcript_status" text DEFAULT 'waiting' NOT NULL,
	"transcript_error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"claim" uuid,
	"claimed_at" timestamp with time zone,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_part_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comm_call_recordings_place_key" UNIQUE("id","sub_account_id","agency_id"),
	CONSTRAINT "comm_call_recordings_status_check" CHECK ("comm_call_recordings"."status" in ('recording', 'uploaded', 'ready')),
	CONSTRAINT "comm_call_recordings_stop_check" CHECK ("comm_call_recordings"."stop_reason" is null or "comm_call_recordings"."stop_reason" in ('ended', 'manual', 'lost')),
	CONSTRAINT "comm_call_recordings_mime_check" CHECK ("comm_call_recordings"."mime" in ('audio/webm', 'audio/mp4', 'audio/ogg')),
	CONSTRAINT "comm_call_recordings_transcript_check" CHECK ("comm_call_recordings"."transcript_status" in ('waiting', 'pending', 'processing', 'ready', 'failed')),
	CONSTRAINT "comm_call_recordings_size_check" CHECK ("comm_call_recordings"."parts" >= 0 and "comm_call_recordings"."bytes" >= 0 and "comm_call_recordings"."duration_ms" >= 0)
);
--> statement-breakpoint
CREATE TABLE "comm_call_transcripts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"recording_id" uuid NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"text" text NOT NULL,
	"segments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"language" text,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comm_call_transcripts_segments_check" CHECK (jsonb_typeof("comm_call_transcripts"."segments") = 'array')
);
--> statement-breakpoint
ALTER TABLE "comm_call_recording_settings" ADD CONSTRAINT "comm_call_recording_settings_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_call_recording_settings" ADD CONSTRAINT "comm_call_recording_settings_updated_by_profiles_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_call_recordings" ADD CONSTRAINT "comm_call_recordings_call_id_comm_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."comm_calls"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_call_recordings" ADD CONSTRAINT "comm_call_recordings_recorder_user_id_profiles_id_fk" FOREIGN KEY ("recorder_user_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_call_recordings" ADD CONSTRAINT "comm_call_recordings_stopped_by_profiles_id_fk" FOREIGN KEY ("stopped_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_call_recordings" ADD CONSTRAINT "comm_call_recordings_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_call_transcripts" ADD CONSTRAINT "comm_call_transcripts_recording_fk" FOREIGN KEY ("recording_id","sub_account_id","agency_id") REFERENCES "public"."comm_call_recordings"("id","sub_account_id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_call_transcripts" ADD CONSTRAINT "comm_call_transcripts_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "comm_call_recordings_live_key" ON "comm_call_recordings" USING btree ("call_id") WHERE status = 'recording' and stop_reason is null;--> statement-breakpoint
CREATE INDEX "comm_call_recordings_call_idx" ON "comm_call_recordings" USING btree ("call_id");--> statement-breakpoint
CREATE INDEX "comm_call_recordings_sub_account_idx" ON "comm_call_recordings" USING btree ("sub_account_id","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "comm_call_recordings_agency_idx" ON "comm_call_recordings" USING btree ("agency_id","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "comm_call_recordings_open_idx" ON "comm_call_recordings" USING btree ("last_part_at") WHERE status = 'recording';--> statement-breakpoint
CREATE INDEX "comm_call_recordings_due_idx" ON "comm_call_recordings" USING btree ("next_attempt_at") WHERE transcript_status in ('pending', 'processing');--> statement-breakpoint
CREATE UNIQUE INDEX "comm_call_transcripts_recording_key" ON "comm_call_transcripts" USING btree ("recording_id");
--> statement-breakpoint

-- ── Who sees what ──
-- Recordings and transcripts: the agency's team on that client (app.comm_team_on). Never a client's people, whatever
-- their role in the account.
ALTER TABLE public.comm_call_recording_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.comm_call_recordings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.comm_call_transcripts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY comm_call_recording_settings_select ON public.comm_call_recording_settings FOR SELECT TO authenticated USING (app.comm_hub_member(agency_id));
--> statement-breakpoint
CREATE POLICY comm_call_recordings_select ON public.comm_call_recordings FOR SELECT TO authenticated USING (app.comm_team_on(sub_account_id));
--> statement-breakpoint
CREATE POLICY comm_call_transcripts_select ON public.comm_call_transcripts FOR SELECT TO authenticated USING (app.comm_team_on(sub_account_id));
--> statement-breakpoint
REVOKE ALL ON public.comm_call_recording_settings, public.comm_call_recordings, public.comm_call_transcripts FROM anon, public;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.comm_call_recording_settings, public.comm_call_recordings, public.comm_call_transcripts FROM authenticated;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.comm_call_recording_settings FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.comm_call_recordings FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.comm_call_recording_settings FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
-- Not every part that arrives.
CREATE TRIGGER audit AFTER INSERT OR UPDATE OF status, stop_reason, transcript_status OR DELETE ON public.comm_call_recordings FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.comm_call_transcripts FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
-- ── Helpers ──
-- Which side of this client call the signed-in person is on right now: 'agency', 'client' or null (not on it).
CREATE FUNCTION app.comm_recording_side(p_call uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN x.side = 'agency' AND NOT app.comm_team_on(x.sub_account_id) THEN NULL ELSE x.side END
  FROM (
    SELECT c.sub_account_id, CASE WHEN (c.direction = 'to_client') = (c.caller_user_id = auth.uid()) THEN 'agency' ELSE 'client' END AS side
    FROM public.comm_calls c WHERE c.id = p_call AND c.status = 'accepted' AND auth.uid() IN (c.caller_user_id, c.callee_user_id)
    UNION ALL
    SELECT r.sub_account_id, m.side
    FROM public.comm_call_rooms r JOIN public.comm_call_room_members m ON m.room_id = r.id
    WHERE r.call_id = p_call AND r.kind = 'conference' AND r.ended_at IS NULL AND m.user_id = auth.uid() AND m.state = 'joined') x
  LIMIT 1;
$$;
--> statement-breakpoint
CREATE FUNCTION app.comm_recording_auto(p_agency uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((SELECT s.auto_record FROM public.comm_call_recording_settings s WHERE s.agency_id = p_agency), true);
$$;
--> statement-breakpoint
-- Everyone on the call reads it again (whether it's being recorded). Ids only.
CREATE FUNCTION app.comm_recording_ping(p_call uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_room uuid;
BEGIN
  PERFORM app.comm_call_ping(p_call);
  SELECT r.id INTO v_room FROM public.comm_call_rooms r WHERE r.call_id = p_call AND r.ended_at IS NULL;
  IF v_room IS NOT NULL THEN PERFORM app.comm_room_ping(v_room); END IF;
END; $$;
--> statement-breakpoint
-- Who was on the call while it was recorded: the call's two people, or everyone on its conference since `p_since`.
CREATE FUNCTION app.comm_recording_people(p_call uuid, p_since timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', x.user_id, 'name', app.comm_person_name(x.user_id), 'side', x.side) ORDER BY x.side, x.n), '[]'::jsonb)
  FROM (
    SELECT m.user_id, m.side, m.join_seq AS n FROM public.comm_call_rooms r JOIN public.comm_call_room_members m ON m.room_id = r.id
    WHERE r.call_id = p_call AND m.joined_at IS NOT NULL AND (m.state = 'joined' OR m.left_at >= p_since)
    UNION ALL
    SELECT v.u, v.side, v.n FROM public.comm_calls c
    CROSS JOIN LATERAL (VALUES (c.caller_user_id, CASE WHEN c.direction = 'to_client' THEN 'agency' ELSE 'client' END, 1),
      (c.callee_user_id, CASE WHEN c.direction = 'to_client' THEN 'client' ELSE 'agency' END, 2)) AS v(u, side, n)
    WHERE c.id = p_call AND NOT EXISTS (SELECT 1 FROM public.comm_call_rooms r WHERE r.call_id = p_call)) x;
$$;
--> statement-breakpoint
-- No more parts are coming: over to the transcriber. One that never got any sound is dropped.
CREATE FUNCTION app.comm_recording_close(p_id uuid, p_reason text, p_by uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r record;
  v_people jsonb;
BEGIN
  SELECT * INTO r FROM public.comm_call_recordings WHERE id = p_id AND status = 'recording' FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  IF r.parts = 0 THEN
    DELETE FROM public.comm_call_recordings WHERE id = p_id;
  ELSE
    v_people := app.comm_recording_people(r.call_id, r.started_at);
    UPDATE public.comm_call_recordings SET status = 'uploaded', stop_reason = coalesce(stop_reason, p_reason), stopped_by = coalesce(stopped_by, p_by),
      ended_at = r.started_at + make_interval(secs => r.duration_ms / 1000.0), participants = CASE WHEN v_people = '[]'::jsonb THEN participants ELSE v_people END,
      transcript_status = 'pending', next_attempt_at = now()
    WHERE id = p_id;
  END IF;
  IF r.call_id IS NOT NULL THEN PERFORM app.comm_recording_ping(r.call_id); END IF;
END; $$;
--> statement-breakpoint
-- ── On the call ──
-- Whether the call is being recorded, for the people on it. A client gets that and nothing more; the agency's side also
-- by whom, and whether this call should be recorded on its own: the agency's setting, unless someone pressed Stop on it.
-- A recording that has had no sound from its page for a minute no longer counts.
CREATE FUNCTION app.comm_recording_state(p_call uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_side text := app.comm_recording_side(p_call);
  v_stopped boolean;
  r record;
BEGIN
  IF v_side IS NULL THEN RETURN NULL; END IF;
  SELECT x.id, x.recorder_user_id INTO r FROM public.comm_call_recordings x
  WHERE x.call_id = p_call AND x.status = 'recording' AND x.stop_reason IS NULL AND x.last_part_at > now() - interval '60 seconds';
  IF v_side = 'client' THEN RETURN jsonb_build_object('on', r.id IS NOT NULL, 'can', false); END IF;
  v_stopped := (SELECT x.stop_reason FROM public.comm_call_recordings x WHERE x.call_id = p_call ORDER BY x.started_at DESC, x.created_at DESC LIMIT 1) IS NOT DISTINCT FROM 'manual';
  RETURN jsonb_build_object('on', r.id IS NOT NULL, 'can', true, 'id', r.id, 'by', CASE WHEN r.id IS NOT NULL THEN app.comm_person_name(r.recorder_user_id) END, 'stopped', v_stopped,
    'auto', NOT v_stopped AND app.comm_recording_auto((SELECT c.agency_id FROM public.comm_calls c WHERE c.id = p_call)));
END; $$;
--> statement-breakpoint
-- This page records the call (the agency's side only). Null when another page already does, or (`p_auto`) when it
-- shouldn't start on its own.
CREATE FUNCTION app.comm_recording_start(p_call uuid, p_session uuid, p_mime text, p_auto boolean) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c record;
  v_state jsonb;
  v_old uuid;
  v_id uuid;
BEGIN
  IF app.comm_recording_side(p_call) IS DISTINCT FROM 'agency' THEN RAISE EXCEPTION 'only the agency''s team can record a client call' USING ERRCODE = '42501'; END IF;
  IF p_session IS NULL OR p_mime IS NULL OR p_mime NOT IN ('audio/webm', 'audio/mp4', 'audio/ogg') THEN RAISE EXCEPTION 'this browser can''t record calls' USING ERRCODE = '22023'; END IF;
  SELECT * INTO c FROM public.comm_calls WHERE id = p_call FOR NO KEY UPDATE;
  v_state := app.comm_recording_state(p_call);
  IF (v_state ->> 'on')::boolean OR (coalesce(p_auto, false) AND NOT (v_state ->> 'auto')::boolean) THEN RETURN NULL; END IF;
  -- A page that went quiet: what it sent is kept.
  FOR v_old IN SELECT x.id FROM public.comm_call_recordings x WHERE x.call_id = p_call AND x.status = 'recording' AND x.stop_reason IS NULL LOOP
    PERFORM app.comm_recording_close(v_old, 'lost', NULL);
  END LOOP;
  INSERT INTO public.comm_call_recordings (agency_id, sub_account_id, call_id, recorder_user_id, session, auto, mime, participants)
  VALUES (c.agency_id, c.sub_account_id, p_call, auth.uid(), p_session, coalesce(p_auto, false), p_mime, app.comm_recording_people(p_call, now()))
  RETURNING id INTO v_id;
  PERFORM app.comm_recording_ping(p_call);
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- Where this page's next part goes: {sub, stop}, or null when the recording is over or isn't this page's.
CREATE FUNCTION app.comm_recording_open(p_id uuid, p_session uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('sub', r.sub_account_id, 'mime', r.mime, 'parts', r.parts, 'stop', r.stop_reason IS NOT NULL)
  FROM public.comm_call_recordings r
  WHERE r.id = p_id AND r.status = 'recording' AND r.session = p_session AND r.recorder_user_id = auth.uid() AND app.comm_team_on(r.sub_account_id);
$$;
--> statement-breakpoint
-- A part is stored. Parts come in order (a repeat changes nothing), so what's there can always be joined.
CREATE FUNCTION app.comm_recording_part(p_id uuid, p_session uuid, p_part int, p_bytes int, p_duration_ms int) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record;
BEGIN
  SELECT * INTO r FROM public.comm_call_recordings WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR r.session IS DISTINCT FROM p_session OR r.recorder_user_id IS DISTINCT FROM auth.uid() OR NOT app.comm_team_on(r.sub_account_id) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF r.status <> 'recording' THEN RETURN jsonb_build_object('on', false, 'stop', true); END IF;
  IF p_part IS NULL OR p_part < 0 OR p_part > r.parts OR p_part >= 5000 OR p_bytes IS NULL OR p_bytes NOT BETWEEN 1 AND 4000000 THEN
    RAISE EXCEPTION 'that part doesn''t belong here' USING ERRCODE = '22023';
  END IF;
  UPDATE public.comm_call_recordings SET last_part_at = now(), parts = greatest(parts, p_part + 1),
    bytes = bytes + CASE WHEN p_part = r.parts THEN p_bytes ELSE 0 END,
    duration_ms = greatest(duration_ms, least(greatest(coalesce(p_duration_ms, 0), 0), (extract(epoch FROM now() - started_at) * 1000)::int + 5000))
  WHERE id = p_id;
  RETURN jsonb_build_object('on', true, 'stop', r.stop_reason IS NOT NULL);
END; $$;
--> statement-breakpoint
-- This page is done (the call ended, the person left it, or pressed Stop: `p_manual`).
CREATE FUNCTION app.comm_recording_finish(p_id uuid, p_session uuid, p_manual boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.comm_call_recordings r WHERE r.id = p_id AND r.session = p_session AND r.recorder_user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  PERFORM app.comm_recording_close(p_id, CASE WHEN p_manual THEN 'manual' ELSE 'ended' END, CASE WHEN p_manual THEN auth.uid() END);
END; $$;
--> statement-breakpoint
-- Stop, pressed by anyone on the call's agency side: whichever page records stops (it's told at once), and it doesn't
-- start again on its own.
CREATE FUNCTION app.comm_recording_stop(p_call uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF app.comm_recording_side(p_call) IS DISTINCT FROM 'agency' THEN RAISE EXCEPTION 'only the agency''s team can stop the recording' USING ERRCODE = '42501'; END IF;
  UPDATE public.comm_call_recordings SET stop_reason = 'manual', stopped_by = auth.uid() WHERE call_id = p_call AND status = 'recording' AND stop_reason IS NULL;
  IF FOUND THEN PERFORM app.comm_recording_ping(p_call); END IF;
END; $$;
--> statement-breakpoint
-- ── The agency's setting, and trying again ──
CREATE FUNCTION app.comm_recording_can_set(p_agency uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT auth.uid() IS NOT NULL AND app.is_agency_member(p_agency) AND (app.is_agency_owner(p_agency) OR app.can_agency(p_agency, 'team.manage'));
$$;
--> statement-breakpoint
CREATE FUNCTION app.comm_recording_settings(p_agency uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN app.comm_hub_member(p_agency) THEN jsonb_build_object('auto', app.comm_recording_auto(p_agency), 'can_change', app.comm_recording_can_set(p_agency)) END;
$$;
--> statement-breakpoint
CREATE FUNCTION app.comm_recording_set_auto(p_agency uuid, p_on boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.comm_recording_can_set(p_agency) THEN RAISE EXCEPTION 'only the agency''s owner or team managers can change this' USING ERRCODE = '42501'; END IF;
  INSERT INTO public.comm_call_recording_settings (agency_id, auto_record, updated_by) VALUES (p_agency, coalesce(p_on, true), auth.uid())
  ON CONFLICT (agency_id) DO UPDATE SET auto_record = EXCLUDED.auto_record, updated_by = EXCLUDED.updated_by;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.comm_recording_retry(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_sub uuid;
BEGIN
  SELECT r.sub_account_id INTO v_sub FROM public.comm_call_recordings r WHERE r.id = p_id;
  IF v_sub IS NULL OR NOT app.comm_team_on(v_sub) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  UPDATE public.comm_call_recordings SET transcript_status = 'pending', transcript_error = NULL, attempts = 0, next_attempt_at = now(), claim = NULL
  WHERE id = p_id AND transcript_status = 'failed';
END; $$;
--> statement-breakpoint
-- ── The transcriber (app_service) ──
-- Closes recordings whose page went away: nothing for 3 minutes, or a minute after Stop. Returns how many wait for the
-- transcriber.
CREATE FUNCTION app.comm_recordings_settle() RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_id uuid;
BEGIN
  FOR v_id IN SELECT r.id FROM public.comm_call_recordings r WHERE r.status = 'recording'
    AND r.last_part_at < now() - CASE WHEN r.stop_reason IS NULL THEN interval '3 minutes' ELSE interval '1 minute' END
    ORDER BY r.last_part_at LIMIT 50 FOR UPDATE SKIP LOCKED
  LOOP
    PERFORM app.comm_recording_close(v_id, 'lost', NULL);
  END LOOP;
  RETURN (SELECT count(*)::int FROM public.comm_call_recordings x
    WHERE (x.transcript_status = 'pending' AND x.next_attempt_at <= now()) OR (x.transcript_status = 'processing' AND x.claimed_at < now() - interval '10 minutes'));
END; $$;
--> statement-breakpoint
-- The next recording to join and transcribe, with the agency's own AI keys (sealed). A run that died is taken over after
-- 10 minutes; after 5 tries it's failed until someone presses Retry.
CREATE FUNCTION app.comm_recording_claim(p_claim uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record;
BEGIN
  UPDATE public.comm_call_recordings SET transcript_status = 'failed', transcript_error = 'Transcribing kept stopping. Please try again.', claim = NULL
  WHERE transcript_status = 'processing' AND claimed_at < now() - interval '10 minutes' AND attempts >= 5;
  SELECT x.* INTO r FROM public.comm_call_recordings x
  WHERE (x.transcript_status = 'pending' AND x.next_attempt_at <= now()) OR (x.transcript_status = 'processing' AND x.claimed_at < now() - interval '10 minutes')
  ORDER BY x.next_attempt_at LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE public.comm_call_recordings SET transcript_status = 'processing', attempts = attempts + 1, claim = p_claim, claimed_at = now() WHERE id = r.id;
  RETURN jsonb_build_object('id', r.id, 'agency_id', r.agency_id, 'sub_account_id', r.sub_account_id, 'mime', r.mime, 'parts', r.parts, 'bytes', r.bytes, 'duration_ms', r.duration_ms,
    'path', r.path, 'attempt', r.attempts + 1,
    'keys', coalesce((SELECT jsonb_object_agg(k.provider, k.encrypted_key) FROM public.agency_ai_keys k WHERE k.agency_id = r.agency_id AND k.provider IN ('xai', 'openai')), '{}'::jsonb));
END; $$;
--> statement-breakpoint
-- Its parts are joined into one file.
CREATE FUNCTION app.comm_recording_stored(p_id uuid, p_claim uuid, p_path text, p_bytes bigint) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.comm_call_recordings SET status = 'ready', path = p_path, bytes = p_bytes
  WHERE id = p_id AND claim = p_claim AND status = 'uploaded' AND starts_with(p_path, sub_account_id::text || '/' || id::text || '/');
  RETURN FOUND;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.comm_recording_transcribed(p_id uuid, p_claim uuid, p_text text, p_segments jsonb, p_language text, p_provider text, p_model text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record;
BEGIN
  UPDATE public.comm_call_recordings SET transcript_status = 'ready', transcript_error = NULL, claim = NULL, next_attempt_at = NULL
  WHERE id = p_id AND claim = p_claim AND transcript_status = 'processing' RETURNING * INTO r;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.comm_call_transcripts (recording_id, agency_id, sub_account_id, text, segments, language, provider, model)
  VALUES (r.id, r.agency_id, r.sub_account_id, p_text, coalesce(p_segments, '[]'::jsonb), p_language, p_provider, p_model)
  ON CONFLICT (recording_id) DO UPDATE SET text = EXCLUDED.text, segments = EXCLUDED.segments, language = EXCLUDED.language, provider = EXCLUDED.provider, model = EXCLUDED.model;
  RETURN true;
END; $$;
--> statement-breakpoint
-- It didn't work: again in a while (`p_retry`, up to 5 tries), or failed with a reason people can read.
CREATE FUNCTION app.comm_recording_failed(p_id uuid, p_claim uuid, p_error text, p_retry boolean) RETURNS text
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.comm_call_recordings SET claim = NULL, transcript_error = left(p_error, 300),
    transcript_status = CASE WHEN p_retry AND attempts < 5 THEN 'pending' ELSE 'failed' END,
    next_attempt_at = CASE WHEN p_retry AND attempts < 5 THEN now() + make_interval(mins => attempts * attempts) ELSE next_attempt_at END
  WHERE id = p_id AND claim = p_claim AND transcript_status = 'processing' RETURNING transcript_status;
$$;
--> statement-breakpoint
-- ── Storage ──
-- "<sub_account_id>/<recording_id>/p00000": only the person whose page records, while it records.
CREATE FUNCTION app.comm_recording_can_upload(p_name text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p_name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/p[0-9]{5}$' AND EXISTS (
    SELECT 1 FROM public.comm_call_recordings r WHERE r.id::text = split_part(p_name, '/', 2) AND r.sub_account_id::text = split_part(p_name, '/', 1)
      AND r.status = 'recording' AND r.recorder_user_id = auth.uid() AND app.comm_team_on(r.sub_account_id));
$$;
--> statement-breakpoint
-- The agency's team on that client.
CREATE FUNCTION app.comm_recording_can_read(p_name text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.comm_call_recordings r WHERE r.id::text = split_part(p_name, '/', 2) AND r.sub_account_id::text = split_part(p_name, '/', 1)
    AND app.comm_team_on(r.sub_account_id));
$$;
--> statement-breakpoint
-- Private, 50 MB a file (a 4-hour call is about 43 MB), audio only. Parts are added and files read with the person's own
-- session; the server joins the parts and removes them. Nobody signed in can change or remove a file.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'storage' AND tablename = 'buckets') THEN
    RAISE NOTICE 'storage schema not present; skipping call-recordings bucket';
    RETURN;
  END IF;
  INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  VALUES ('call-recordings', 'call-recordings', false, 52428800, ARRAY['audio/webm', 'audio/mp4', 'audio/ogg'])
  ON CONFLICT (id) DO NOTHING;
  CREATE POLICY call_recordings_objects_select ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'call-recordings' AND app.comm_recording_can_read(name));
  CREATE POLICY call_recordings_objects_insert ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'call-recordings' AND app.comm_recording_can_upload(name));
END $$;
--> statement-breakpoint
-- The jobs tick's sweep (last 1448) also removes recordings of deleted accounts, and parts left after they were joined.
CREATE OR REPLACE FUNCTION app.orphan_storage_files(p_limit integer) RETURNS TABLE(bucket_id text, name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RETURN QUERY
  SELECT q.bucket_id, q.name FROM (
    (SELECT o.bucket_id::text AS bucket_id, o.name::text AS name, o.created_at
       FROM storage.objects o
      WHERE o.bucket_id IN ('media', 'library', 'attachments', 'docs', 'doc-images', 'branding', 'call-recordings')
        AND o.created_at < now() - interval '1 hour'
        AND split_part(o.name, '/', 1) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND NOT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = split_part(o.name, '/', 1)::uuid)
        AND NOT EXISTS (SELECT 1 FROM public.agencies a WHERE a.id = split_part(o.name, '/', 1)::uuid))
    UNION ALL
    (SELECT o.bucket_id::text, o.name::text, o.created_at
       FROM storage.objects o
      WHERE o.bucket_id = 'assignment-files'
        AND o.created_at < now() - interval '1 day'
        AND NOT EXISTS (SELECT 1 FROM public.assignment_submissions s WHERE s.files @> jsonb_build_array(jsonb_build_object('path', o.name::text))))
    UNION ALL
    (SELECT o.bucket_id::text, o.name::text, o.created_at
       FROM storage.objects o
      WHERE o.bucket_id = 'form-files'
        AND o.created_at < now() - interval '1 day'
        AND (split_part(o.name, '/', 2) !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          OR NOT EXISTS (SELECT 1 FROM public.form_submissions s
                          WHERE s.form_id = split_part(o.name, '/', 2)::uuid
                            AND (s.answers @> jsonb_build_array(jsonb_build_object('file', jsonb_build_object('path', o.name::text)))
                              OR s.answers @> jsonb_build_array(jsonb_build_object('files', jsonb_build_array(jsonb_build_object('path', o.name::text))))))))
    UNION ALL
    (SELECT o.bucket_id::text, o.name::text, o.created_at
       FROM storage.objects o
      WHERE o.bucket_id = 'contact-files'
        AND o.created_at < now() - interval '1 day'
        AND NOT EXISTS (SELECT 1 FROM public.contact_files f WHERE f.path = o.name::text))
    UNION ALL
    (SELECT o.bucket_id::text, o.name::text, o.created_at
       FROM storage.objects o
      WHERE o.bucket_id = 'member-messages'
        AND o.created_at < now() - interval '1 day'
        AND NOT EXISTS (SELECT 1 FROM public.member_message_attachments a WHERE a.storage_key = o.name::text)
        AND NOT EXISTS (SELECT 1 FROM public.member_threads t WHERE t.photo_key = o.name::text))
    UNION ALL
    (SELECT o.bucket_id::text, o.name::text, o.created_at
       FROM storage.objects o
      WHERE o.bucket_id = 'call-recordings'
        AND o.created_at < now() - interval '1 day'
        AND NOT EXISTS (SELECT 1 FROM public.comm_call_recordings r
                         WHERE r.id::text = split_part(o.name, '/', 2) AND (r.path = o.name::text OR r.path IS NULL)))
  ) q
  ORDER BY q.created_at
  LIMIT least(greatest(coalesce(p_limit, 100), 1), 1000);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.comm_recording_side(uuid),
  app.comm_recording_auto(uuid),
  app.comm_recording_ping(uuid),
  app.comm_recording_people(uuid, timestamptz),
  app.comm_recording_close(uuid, text, uuid),
  app.comm_recording_can_set(uuid),
  app.comm_recording_state(uuid),
  app.comm_recording_start(uuid, uuid, text, boolean),
  app.comm_recording_open(uuid, uuid),
  app.comm_recording_part(uuid, uuid, int, int, int),
  app.comm_recording_finish(uuid, uuid, boolean),
  app.comm_recording_stop(uuid),
  app.comm_recording_settings(uuid),
  app.comm_recording_set_auto(uuid, boolean),
  app.comm_recording_retry(uuid),
  app.comm_recording_can_upload(text),
  app.comm_recording_can_read(text),
  app.comm_recordings_settle(),
  app.comm_recording_claim(uuid),
  app.comm_recording_stored(uuid, uuid, text, bigint),
  app.comm_recording_transcribed(uuid, uuid, text, jsonb, text, text, text),
  app.comm_recording_failed(uuid, uuid, text, boolean) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.comm_recording_state(uuid),
  app.comm_recording_start(uuid, uuid, text, boolean),
  app.comm_recording_open(uuid, uuid),
  app.comm_recording_part(uuid, uuid, int, int, int),
  app.comm_recording_finish(uuid, uuid, boolean),
  app.comm_recording_stop(uuid),
  app.comm_recording_settings(uuid),
  app.comm_recording_set_auto(uuid, boolean),
  app.comm_recording_retry(uuid),
  app.comm_recording_can_upload(text),
  app.comm_recording_can_read(text) TO authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.comm_recordings_settle(),
  app.comm_recording_claim(uuid),
  app.comm_recording_stored(uuid, uuid, text, bigint),
  app.comm_recording_transcribed(uuid, uuid, text, jsonb, text, text, text),
  app.comm_recording_failed(uuid, uuid, text, boolean) TO app_service;
