CREATE TABLE "voice_call_schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"user_id" uuid,
	"purpose" text NOT NULL,
	"days" text[] DEFAULT '{}'::text[] NOT NULL,
	"at_time" text,
	"timezone" text DEFAULT 'Asia/Kolkata' NOT NULL,
	"minutes_before" integer,
	"enabled" boolean DEFAULT true NOT NULL,
	"next_run_at" timestamp with time zone,
	"last_run_at" timestamp with time zone,
	"last_error" text DEFAULT '' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "voice_call_schedules_kind_check" CHECK (case "voice_call_schedules"."kind" when 'weekly' then cardinality("voice_call_schedules"."days") > 0 and "voice_call_schedules"."days" <@ '{mon,tue,wed,thu,fri,sat,sun}'::text[] and "voice_call_schedules"."at_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' when 'before_meeting' then "voice_call_schedules"."minutes_before" between 5 and 2880 when 'once' then true else false end),
	CONSTRAINT "voice_call_schedules_lengths_check" CHECK (char_length("voice_call_schedules"."purpose") between 1 and 1000 and char_length("voice_call_schedules"."last_error") <= 300)
);
--> statement-breakpoint
CREATE TABLE "voice_meeting_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"name" text NOT NULL,
	"when_to_use" text DEFAULT '' NOT NULL,
	"minutes" integer DEFAULT 30 NOT NULL,
	"member_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"days" text[] DEFAULT '{mon,tue,wed,thu,fri}'::text[] NOT NULL,
	"from_time" text DEFAULT '10:00' NOT NULL,
	"to_time" text DEFAULT '18:00' NOT NULL,
	"timezone" text DEFAULT 'Asia/Kolkata' NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "voice_meeting_types_lengths_check" CHECK (char_length("voice_meeting_types"."name") between 1 and 80 and char_length("voice_meeting_types"."when_to_use") <= 500 and "voice_meeting_types"."minutes" between 10 and 240 and cardinality("voice_meeting_types"."member_ids") <= 30),
	CONSTRAINT "voice_meeting_types_hours_check" CHECK ("voice_meeting_types"."days" <@ '{mon,tue,wed,thu,fri,sat,sun}'::text[] and cardinality("voice_meeting_types"."days") > 0 and "voice_meeting_types"."from_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and "voice_meeting_types"."to_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and "voice_meeting_types"."from_time" < "voice_meeting_types"."to_time")
);
--> statement-breakpoint
ALTER TABLE "team_notifications" DROP CONSTRAINT "team_notifications_kind_check";--> statement-breakpoint
ALTER TABLE "voice_agent_calls" ADD COLUMN "notes" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "voice_agent_calls" ADD COLUMN "schedule_id" uuid;--> statement-breakpoint
ALTER TABLE "voice_agent_calls" ADD COLUMN "meeting_id" uuid;--> statement-breakpoint
ALTER TABLE "voice_call_schedules" ADD CONSTRAINT "voice_call_schedules_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_call_schedules" ADD CONSTRAINT "voice_call_schedules_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_call_schedules" ADD CONSTRAINT "voice_call_schedules_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_meeting_types" ADD CONSTRAINT "voice_meeting_types_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_meeting_types" ADD CONSTRAINT "voice_meeting_types_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "voice_call_schedules_sub_account_idx" ON "voice_call_schedules" USING btree ("sub_account_id");--> statement-breakpoint
CREATE INDEX "voice_call_schedules_due_idx" ON "voice_call_schedules" USING btree ("next_run_at") WHERE enabled and next_run_at is not null;--> statement-breakpoint
CREATE INDEX "voice_meeting_types_agency_idx" ON "voice_meeting_types" USING btree ("agency_id","position");--> statement-breakpoint
ALTER TABLE "voice_agent_calls" ADD CONSTRAINT "voice_agent_calls_schedule_id_voice_call_schedules_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."voice_call_schedules"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_agent_calls" ADD CONSTRAINT "voice_agent_calls_meeting_id_comm_meetings_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."comm_meetings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "voice_agent_calls_meeting_key" ON "voice_agent_calls" USING btree ("schedule_id","meeting_id") WHERE meeting_id is not null;--> statement-breakpoint
CREATE INDEX "voice_agent_calls_meeting_idx" ON "voice_agent_calls" USING btree ("meeting_id");--> statement-breakpoint
ALTER TABLE "team_notifications" ADD CONSTRAINT "team_notifications_kind_check" CHECK ("team_notifications"."kind" in ('whatsapp_qr_unlinked', 'social_post_failed', 'social_approval_requested', 'social_approval_decided', 'note_mention', 'doc_mention', 'doc_comment', 'assignment_submitted', 'onboarding_complete', 'intake_submitted', 'community_reward', 'conversation_message', 'voice_agent'));--> statement-breakpoint
-- What the Account Manager does on a call, and the calls it makes (docs/VOICE-AGENT.md "Actions", "Outgoing calls").
GRANT SELECT (notes, schedule_id, meeting_id) ON public.voice_agent_calls TO authenticated;
--> statement-breakpoint
ALTER TABLE public.voice_meeting_types ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.voice_call_schedules ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.voice_meeting_types, public.voice_call_schedules FROM anon, public;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.voice_meeting_types, public.voice_call_schedules TO authenticated;
--> statement-breakpoint
CREATE POLICY voice_meeting_types_select ON public.voice_meeting_types FOR SELECT TO authenticated USING (app.is_agency_member(agency_id) OR app.ai_agent_can_set(agency_id));
--> statement-breakpoint
CREATE POLICY voice_meeting_types_insert ON public.voice_meeting_types FOR INSERT TO authenticated WITH CHECK (app.ai_agent_can_set(agency_id));
--> statement-breakpoint
CREATE POLICY voice_meeting_types_update ON public.voice_meeting_types FOR UPDATE TO authenticated USING (app.ai_agent_can_set(agency_id)) WITH CHECK (app.ai_agent_can_set(agency_id));
--> statement-breakpoint
CREATE POLICY voice_meeting_types_delete ON public.voice_meeting_types FOR DELETE TO authenticated USING (app.ai_agent_can_set(agency_id));
--> statement-breakpoint
-- The agency's team on that client; the client's own people never see them.
CREATE POLICY voice_call_schedules_select ON public.voice_call_schedules FOR SELECT TO authenticated USING (app.comm_team_on(sub_account_id));
--> statement-breakpoint
CREATE POLICY voice_call_schedules_insert ON public.voice_call_schedules FOR INSERT TO authenticated WITH CHECK (app.comm_team_on(sub_account_id) AND app.ai_agent_on(sub_account_id, 'voice'));
--> statement-breakpoint
CREATE POLICY voice_call_schedules_update ON public.voice_call_schedules FOR UPDATE TO authenticated USING (app.comm_team_on(sub_account_id)) WITH CHECK (app.comm_team_on(sub_account_id));
--> statement-breakpoint
CREATE POLICY voice_call_schedules_delete ON public.voice_call_schedules FOR DELETE TO authenticated USING (app.comm_team_on(sub_account_id));
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.voice_meeting_types FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.voice_call_schedules FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.voice_meeting_types FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OF kind, user_id, purpose, days, at_time, timezone, minutes_before, enabled OR DELETE ON public.voice_call_schedules FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
-- The next time a weekly schedule rings, after p_after.
CREATE FUNCTION app.voice_schedule_next(p_days text[], p_at text, p_zone text, p_after timestamptz) RETURNS timestamptz
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  v_day date := (p_after AT TIME ZONE p_zone)::date;
  v_at timestamptz;
BEGIN
  FOR i IN 0..7 LOOP
    v_at := ((v_day + i)::text || ' ' || p_at)::timestamp AT TIME ZONE p_zone;
    IF v_at > p_after AND (ARRAY['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'])[extract(dow FROM v_day + i)::int + 1] = ANY (p_days) THEN RETURN v_at; END IF;
  END LOOP;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.voice_schedule_prepare() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names z WHERE z.name = NEW.timezone) THEN RAISE EXCEPTION 'unknown time zone' USING ERRCODE = '22023'; END IF;
  IF NEW.user_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.user_id IS DISTINCT FROM OLD.user_id) AND NOT app.voice_client_person(NEW.sub_account_id, NEW.user_id) THEN
    RAISE EXCEPTION 'pick one of the client''s own people' USING ERRCODE = '22023';
  END IF;
  IF NEW.kind = 'weekly' THEN
    IF TG_OP = 'INSERT' OR NEW.next_run_at IS NULL OR (NEW.enabled AND NOT OLD.enabled) OR (NEW.days, NEW.at_time, NEW.timezone) IS DISTINCT FROM (OLD.days, OLD.at_time, OLD.timezone) THEN
      NEW.next_run_at := app.voice_schedule_next(NEW.days, NEW.at_time, NEW.timezone, now());
    END IF;
  ELSIF NEW.kind = 'before_meeting' THEN NEW.next_run_at := NULL;
  ELSIF TG_OP = 'INSERT' AND (NEW.next_run_at IS NULL OR NEW.next_run_at < now() - interval '2 minutes') THEN
    RAISE EXCEPTION 'pick a time that hasn''t passed' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
-- One of the client's own people, who can be rung.
CREATE FUNCTION app.voice_client_person(p_sub uuid, p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p_user IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.sub_accounts s JOIN public.memberships m ON m.sub_account_id = s.id AND m.user_id = p_user AND m.status = 'active' JOIN public.roles r ON r.id = m.role_id
    WHERE s.id = p_sub AND s.kind = 'client' AND s.status = 'active' AND s.deleted_at IS NULL AND r.level <> 'agency')
    AND NOT app.comm_team_member_on(p_sub, p_user);
$$;
--> statement-breakpoint
CREATE TRIGGER prepare BEFORE INSERT OR UPDATE ON public.voice_call_schedules FOR EACH ROW EXECUTE FUNCTION app.voice_schedule_prepare();
--> statement-breakpoint
-- Whether the Account Manager can be on a call with this client at all: on, a key, minutes left.
CREATE FUNCTION app.voice_agent_ready(p_sub uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.sub_accounts s LEFT JOIN public.ai_brains b ON b.agency_id = s.agency_id AND b.sub_account_id IS NULL
    WHERE s.id = p_sub AND s.status = 'active' AND s.deleted_at IS NULL AND NOT app.comm_workspace(p_sub) AND NOT app.comm_agency_chat_off(p_sub) AND app.ai_agent_on(p_sub, 'voice')
      AND EXISTS (SELECT 1 FROM public.ai_voice_keys k WHERE k.agency_id = s.agency_id AND k.in_use AND (k.sub_account_id IS NULL OR k.sub_account_id = p_sub))
      AND (b.monthly_minutes IS NULL OR app.voice_month_seconds(p_sub) < b.monthly_minutes * 60));
$$;
--> statement-breakpoint
CREATE FUNCTION app.voice_agent_name(p_agency uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((SELECT nullif(b.display_name, '') FROM public.ai_brains b WHERE b.agency_id = p_agency AND b.sub_account_id IS NULL), 'Account Manager');
$$;
--> statement-breakpoint
-- The client's people for "Have the Account Manager call": who talks to the agency most first, and whether their phone or computer can ring.
CREATE FUNCTION app.voice_client_people(p_sub uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN app.comm_team_on(p_sub) THEN (
    SELECT coalesce(jsonb_agg(jsonb_build_object('id', x.user_id, 'name', app.comm_person_name(x.user_id), 'rings', app.has_push_target(x.user_id)) ORDER BY x.n DESC, x.since), '[]'::jsonb)
    FROM (SELECT m.user_id, min(m.created_at) AS since, (SELECT count(*) FROM public.comm_messages cm WHERE cm.sub_account_id = p_sub AND cm.author_user_id = m.user_id AND cm.created_at > now() - interval '90 days') AS n
      FROM public.memberships m WHERE m.sub_account_id = p_sub AND app.voice_client_person(p_sub, m.user_id) GROUP BY m.user_id) x) END;
$$;
--> statement-breakpoint
-- Rings one of the client's people. Everything that says no does so before the call exists.
CREATE FUNCTION app.voice_ring(p_sub uuid, p_user uuid, p_purpose text, p_by uuid, p_schedule uuid, p_meeting uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_agency uuid;
  v_user uuid := p_user;
  v_max integer;
  v_id uuid;
BEGIN
  SELECT s.agency_id INTO v_agency FROM public.sub_accounts s WHERE s.id = p_sub;
  IF v_agency IS NULL OR NOT app.voice_agent_ready(p_sub) THEN RAISE EXCEPTION 'the Account Manager can''t call this client right now. Check that it''s on for them, its voice provider and its minutes' USING ERRCODE = '22023'; END IF;
  IF v_user IS NULL THEN
    SELECT m.user_id INTO v_user FROM public.memberships m WHERE m.sub_account_id = p_sub AND app.voice_client_person(p_sub, m.user_id)
    ORDER BY (SELECT count(*) FROM public.comm_messages cm WHERE cm.sub_account_id = p_sub AND cm.author_user_id = m.user_id AND cm.created_at > now() - interval '90 days') DESC, m.created_at LIMIT 1;
  END IF;
  IF v_user IS NULL OR NOT app.voice_client_person(p_sub, v_user) THEN RAISE EXCEPTION 'nobody from this client can be called in the app yet' USING ERRCODE = '22023'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('voice_call:' || v_user::text, 0));
  IF app.comm_person_on_call(v_user) THEN RAISE EXCEPTION 'they''re on another call right now' USING ERRCODE = '22023'; END IF;
  SELECT least(b.max_call_minutes * 60, CASE WHEN b.monthly_minutes IS NULL THEN 3600 ELSE greatest(60, b.monthly_minutes * 60 - app.voice_month_seconds(p_sub)) END)
  INTO v_max FROM public.ai_brains b WHERE b.agency_id = v_agency AND b.sub_account_id IS NULL;
  INSERT INTO public.voice_agent_calls (agency_id, sub_account_id, user_id, direction, status, purpose, requested_by, schedule_id, meeting_id, max_seconds)
  VALUES (v_agency, p_sub, v_user, 'outbound', 'ringing', left(btrim(coalesce(p_purpose, '')), 2000), p_by, p_schedule, p_meeting, coalesce(v_max, 1200)) RETURNING id INTO v_id;
  IF to_regprocedure('realtime.send(jsonb, text, text, boolean)') IS NOT NULL THEN
    BEGIN
      EXECUTE 'SELECT realtime.send($1, $2, $3, false)' USING jsonb_build_object('call_id', v_id, 'at', now()), 'call', 'comm-call-' || v_user::text;
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END IF;
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- "Have the Account Manager call": the agency's team on that client.
CREATE FUNCTION app.voice_call_client(p_sub uuid, p_user uuid, p_purpose text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT coalesce(app.comm_team_on(p_sub), false) OR app.impersonator_id() IS NOT NULL THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF btrim(coalesce(p_purpose, '')) = '' THEN RAISE EXCEPTION 'say what the call is about' USING ERRCODE = '22023'; END IF;
  RETURN app.voice_ring(p_sub, p_user, p_purpose, auth.uid(), NULL, NULL);
END; $$;
--> statement-breakpoint
-- A call from the Account Manager ringing for the signed-in person.
CREATE FUNCTION app.voice_incoming() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', c.id, 'sub_account_id', c.sub_account_id, 'name', app.voice_agent_name(c.agency_id), 'avatar', coalesce(b.avatar_url, ''), 'notice', coalesce(b.call_notice, ''), 'created_at', c.created_at)
  FROM public.voice_agent_calls c LEFT JOIN public.ai_brains b ON b.agency_id = c.agency_id AND b.sub_account_id IS NULL
  WHERE c.user_id = auth.uid() AND app.impersonator_id() IS NULL AND c.status = 'ringing' AND c.created_at > now() - interval '60 seconds'
  ORDER BY c.created_at DESC LIMIT 1;
$$;
--> statement-breakpoint
-- They picked up: this page takes the call, and it stops ringing everywhere else.
CREATE FUNCTION app.voice_call_accept(p_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF app.impersonator_id() IS NOT NULL THEN RETURN false; END IF;
  UPDATE public.voice_agent_calls SET status = 'starting' WHERE id = p_id AND user_id = auth.uid() AND status = 'ringing' AND created_at > now() - interval '65 seconds';
  RETURN FOUND;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.voice_call_start(p_agency uuid, p_sub uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_agency uuid := p_agency;
  v_max integer;
  v_old uuid;
  v_id uuid;
BEGIN
  IF v_uid IS NULL OR app.impersonator_id() IS NOT NULL THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p_sub IS NULL THEN
    IF NOT coalesce(app.ai_agent_can_set(p_agency), false) OR NOT app.ai_agent_agency_on(p_agency, 'voice') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  ELSE
    IF app.voice_agent_card(p_sub) IS NULL THEN RAISE EXCEPTION 'your Account Manager isn''t available right now' USING ERRCODE = 'P0001', HINT = 'unavailable'; END IF;
    SELECT s.agency_id INTO v_agency FROM public.sub_accounts s WHERE s.id = p_sub;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('voice_call:' || v_uid::text, 0));
  IF EXISTS (SELECT 1 FROM public.voice_agent_calls c WHERE c.user_id = v_uid AND c.direction <> 'outbound' AND c.created_at > now() - interval '3 seconds') THEN
    RAISE EXCEPTION 'one moment, a call is already starting' USING ERRCODE = '22023';
  END IF;
  -- One at a time: starting another ends the one on another page.
  FOR v_old IN SELECT c.id FROM public.voice_agent_calls c WHERE c.user_id = v_uid AND c.status IN ('starting', 'active') LOOP
    PERFORM app.voice_call_close(v_old, 'ended', 'replaced', now());
  END LOOP;
  -- It's ringing them about this very account: calling it picks that up.
  UPDATE public.voice_agent_calls SET status = 'starting' WHERE id = (SELECT c.id FROM public.voice_agent_calls c WHERE c.user_id = v_uid AND c.sub_account_id = p_sub AND c.status = 'ringing' AND c.created_at > now() - interval '60 seconds' ORDER BY c.created_at DESC LIMIT 1)
  RETURNING id INTO v_id;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  SELECT least(b.max_call_minutes * 60, CASE WHEN p_sub IS NULL OR b.monthly_minutes IS NULL THEN 3600 ELSE greatest(60, b.monthly_minutes * 60 - app.voice_month_seconds(p_sub)) END)
  INTO v_max FROM public.ai_brains b WHERE b.agency_id = v_agency AND b.sub_account_id IS NULL;
  INSERT INTO public.voice_agent_calls (agency_id, sub_account_id, user_id, direction, status, max_seconds)
  VALUES (v_agency, p_sub, v_uid, CASE WHEN p_sub IS NULL THEN 'test' ELSE 'inbound' END, 'starting', coalesce(v_max, 1200)) RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_person_on_call(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
      SELECT 1 FROM public.comm_calls c WHERE (c.callee_user_id = p_user OR c.caller_user_id = p_user)
        AND ((c.status = 'accepted' AND c.answered_at > now() - interval '4 hours') OR (c.status = 'ringing' AND c.created_at > now() - interval '60 seconds')))
    OR EXISTS (
      SELECT 1 FROM public.comm_call_room_members m JOIN public.comm_call_rooms r ON r.id = m.room_id AND r.ended_at IS NULL
      WHERE m.user_id = p_user AND ((m.state = 'joined' AND coalesce(m.last_seen_at, m.joined_at) > now() - interval '90 seconds')
        OR (m.state = 'ringing' AND m.invited_at > now() - interval '60 seconds')))
    -- On a call with the voice Account Manager (docs/VOICE-AGENT.md).
    OR EXISTS (
      SELECT 1 FROM public.voice_agent_calls v WHERE v.user_id = p_user
        AND ((v.status = 'active' AND v.last_beat_at > now() - interval '60 seconds') OR (v.status IN ('ringing', 'starting') AND v.created_at > now() - interval '60 seconds')));
$$;
--> statement-breakpoint
-- The schedules due now ring (app_service, every minute). Returns the calls to push.
CREATE FUNCTION app.voice_schedules_run() RETURNS uuid[]
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  s record;
  v_ids uuid[] := '{}';
  v_error text;
BEGIN
  FOR s IN SELECT x.* FROM public.voice_call_schedules x WHERE x.enabled AND x.next_run_at <= now() ORDER BY x.next_run_at LIMIT 50 FOR UPDATE SKIP LOCKED LOOP
    v_error := '';
    BEGIN
      -- Hours late (the jobs stopped): a check-in at a random time helps nobody.
      IF s.next_run_at < now() - interval '1 hour' THEN RAISE EXCEPTION 'It was too late to call.' USING ERRCODE = '22023'; END IF;
      v_ids := v_ids || app.voice_ring(s.sub_account_id, s.user_id, s.purpose, s.created_by, s.id, NULL);
    EXCEPTION WHEN OTHERS THEN
      v_error := left(SQLERRM, 300);
    END;
    UPDATE public.voice_call_schedules SET last_run_at = now(), last_error = v_error,
      next_run_at = CASE WHEN s.kind = 'weekly' THEN app.voice_schedule_next(s.days, s.at_time, s.timezone, now()) END, enabled = (s.kind = 'weekly')
    WHERE id = s.id;
  END LOOP;
  -- Before meetings: the first of its client guests (or the schedule's own person), once per meeting. One booked later than that gets no call.
  FOR s IN
    SELECT x.id, x.sub_account_id, x.purpose, x.created_by, m.id AS meeting, m.title, m.starts_at, m.time_zone, coalesce(x.user_id, m.client_guest_ids[1]) AS person
    FROM public.voice_call_schedules x JOIN public.comm_meetings m ON m.sub_account_id = x.sub_account_id
    WHERE x.enabled AND x.kind = 'before_meeting' AND cardinality(m.client_guest_ids) > 0
      AND m.starts_at > now() AND m.starts_at - make_interval(mins => x.minutes_before) BETWEEN now() - interval '10 minutes' AND now()
      AND m.created_at < m.starts_at - make_interval(mins => x.minutes_before)
      AND NOT EXISTS (SELECT 1 FROM public.voice_agent_calls c WHERE c.schedule_id = x.id AND c.meeting_id = m.id)
    ORDER BY m.starts_at LIMIT 50 FOR UPDATE OF x SKIP LOCKED
  LOOP
    v_error := '';
    BEGIN
      v_ids := v_ids || app.voice_ring(s.sub_account_id, s.person, s.purpose || E'\nThe meeting: ' || s.title || ', ' || to_char(s.starts_at AT TIME ZONE s.time_zone, 'FMDay DD Mon, FMHH12:MI AM') || ' (' || s.time_zone || ').', s.created_by, s.id, s.meeting);
    EXCEPTION WHEN OTHERS THEN
      v_error := left(SQLERRM, 300);
    END;
    UPDATE public.voice_call_schedules SET last_run_at = now(), last_error = v_error WHERE id = s.id;
  END LOOP;
  RETURN v_ids;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.voice_calls_settle() RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.id, c.status, c.last_beat_at, c.answered_at, c.max_seconds FROM public.voice_agent_calls c
    WHERE (c.status = 'active' AND c.last_beat_at < now() - interval '75 seconds') OR (c.status = 'starting' AND c.updated_at < now() - interval '2 minutes')
      OR (c.status = 'ringing' AND c.created_at < now() - interval '60 seconds') LIMIT 100 FOR UPDATE SKIP LOCKED
  LOOP
    PERFORM app.voice_call_close(r.id, CASE r.status WHEN 'active' THEN 'ended' WHEN 'ringing' THEN 'missed' ELSE 'failed' END,
      CASE r.status WHEN 'active' THEN 'lost' WHEN 'ringing' THEN 'no_answer' ELSE 'no_start' END, coalesce(r.last_beat_at, now()));
  END LOOP;
  RETURN (SELECT count(*)::int FROM public.voice_agent_calls c WHERE (c.summary_status = 'pending' AND c.next_run_at <= now()) OR (c.summary_status = 'processing' AND c.claimed_at < now() - interval '10 minutes'))
    + (SELECT count(*)::int FROM public.voice_call_schedules x WHERE x.enabled AND (x.next_run_at <= now() OR (x.kind = 'before_meeting' AND EXISTS (
      SELECT 1 FROM public.comm_meetings m WHERE m.sub_account_id = x.sub_account_id AND m.starts_at > now() AND m.starts_at - make_interval(mins => x.minutes_before) BETWEEN now() - interval '10 minutes' AND now()
        AND NOT EXISTS (SELECT 1 FROM public.voice_agent_calls c WHERE c.schedule_id = x.id AND c.meeting_id = m.id)))));
END; $$;
--> statement-breakpoint
-- ── What it does during a call (app_service; the call must be that person's own, on now, with a client) ──
CREATE FUNCTION app.voice_call_live(p_call uuid, p_user uuid) RETURNS public.voice_agent_calls
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c public.voice_agent_calls;
BEGIN
  SELECT * INTO c FROM public.voice_agent_calls v WHERE v.id = p_call AND v.user_id = p_user AND v.status = 'active' AND v.sub_account_id IS NOT NULL AND v.answered_at > now() - make_interval(secs => v.max_seconds + 60);
  IF c.id IS NULL OR NOT app.ai_agent_on(c.sub_account_id, 'voice') THEN RAISE EXCEPTION 'the call is over' USING ERRCODE = '22023'; END IF;
  RETURN c;
END; $$;
--> statement-breakpoint
-- Who the agency's tasks for this client go to: their Account Manager, else the agency's owner.
CREATE FUNCTION app.voice_team_lead(p_agency uuid, p_sub uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(app.comm_account_manager(p_sub), (SELECT m.user_id FROM public.memberships m JOIN public.roles r ON r.id = m.role_id
    WHERE m.agency_id = p_agency AND m.sub_account_id IS NULL AND m.status = 'active' ORDER BY (r.key = 'agency_owner') DESC, m.created_at LIMIT 1));
$$;
--> statement-breakpoint
-- The meetings it can book, with whom. None set up: a call with the Account Manager.
CREATE FUNCTION app.voice_meeting_options(p_call uuid, p_user uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c public.voice_agent_calls := app.voice_call_live(p_call, p_user);
  v jsonb;
  v_lead uuid := app.voice_team_lead(c.agency_id, c.sub_account_id);
BEGIN
  SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'when', t.when_to_use, 'minutes', t.minutes, 'days', to_jsonb(t.days), 'from', t.from_time, 'to', t.to_time, 'timezone', t.timezone,
    'hosts', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', h.h, 'name', app.comm_person_name(h.h))), '[]'::jsonb)
      FROM unnest(CASE WHEN cardinality(t.member_ids) = 0 THEN ARRAY[v_lead] ELSE t.member_ids END) h(h) WHERE app.comm_team_member_on(c.sub_account_id, h.h))) ORDER BY t.position, t.created_at)
  INTO v FROM public.voice_meeting_types t WHERE t.agency_id = c.agency_id;
  RETURN coalesce(v, jsonb_build_array(jsonb_build_object('id', NULL, 'name', 'Call with the Account Manager', 'when', '', 'minutes', 30, 'days', '["mon","tue","wed","thu","fri"]'::jsonb, 'from', '10:00', 'to', '18:00', 'timezone', 'Asia/Kolkata',
    'hosts', CASE WHEN v_lead IS NULL OR NOT app.comm_team_member_on(c.sub_account_id, v_lead) THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object('id', v_lead, 'name', app.comm_person_name(v_lead))) END)));
END; $$;
--> statement-breakpoint
-- When those hosts are taken by what the app knows: their meetings in chats, bookings and blocked time. Times only.
CREATE FUNCTION app.voice_hosts_busy(p_call uuid, p_user uuid, p_hosts uuid[], p_from timestamptz, p_to timestamptz) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c public.voice_agent_calls := app.voice_call_live(p_call, p_user);
BEGIN
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('host', x.h, 'start', x.s, 'end', x.e)), '[]'::jsonb) FROM (
    SELECT h.h, m.starts_at AS s, m.ends_at AS e FROM unnest(p_hosts) h(h) JOIN public.comm_meetings m ON (m.created_by = h.h OR h.h = ANY (m.agency_guest_ids)) AND m.starts_at < p_to AND m.ends_at > p_from
    UNION ALL SELECT h.h, a.starts_at, a.ends_at FROM unnest(p_hosts) h(h) JOIN public.appointments a ON a.assigned_user_id = h.h AND a.status NOT IN ('cancelled') AND a.starts_at < p_to AND a.ends_at > p_from
    UNION ALL SELECT h.h, b.starts_at, b.ends_at FROM unnest(p_hosts) h(h) JOIN public.calendar_blocks b ON b.user_id = h.h AND b.starts_at < p_to AND b.ends_at > p_from) x
    WHERE app.comm_team_member_on(c.sub_account_id, x.h));
END; $$;
--> statement-breakpoint
-- Books it: a meeting card in the client's chat, organised by the host, whose own calendar then sends the invites (sendCommMeetingInvite).
CREATE FUNCTION app.voice_book_meeting(p_call uuid, p_user uuid, p_type uuid, p_host uuid, p_starts timestamptz, p_notes text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c public.voice_agent_calls := app.voice_call_live(p_call, p_user);
  o jsonb;
  v_conv uuid;
  v_topic uuid;
  v_zone text;
  v_end timestamptz;
  v_title text;
  v_message uuid;
  v_id uuid;
BEGIN
  SELECT x INTO o FROM jsonb_array_elements(app.voice_meeting_options(p_call, p_user)) x WHERE (x ->> 'id')::uuid IS NOT DISTINCT FROM p_type AND x -> 'hosts' @> jsonb_build_array(jsonb_build_object('id', p_host));
  IF o IS NULL THEN RAISE EXCEPTION 'that meeting can''t be booked' USING ERRCODE = '22023'; END IF;
  IF p_starts < now() OR p_starts > now() + interval '60 days' THEN RAISE EXCEPTION 'pick a time in the next 60 days' USING ERRCODE = '22023'; END IF;
  IF (SELECT count(*) FROM public.ai_agent_actions a WHERE a.source_id = p_call AND a.tool = 'book_meeting' AND a.ok) >= 3 THEN RAISE EXCEPTION 'three meetings on one call is the most' USING ERRCODE = '22023'; END IF;
  v_end := p_starts + make_interval(mins => (o ->> 'minutes')::int);
  PERFORM pg_advisory_xact_lock(hashtextextended('voice_host:' || p_host::text, 0));
  IF jsonb_array_length(app.voice_hosts_busy(p_call, p_user, ARRAY[p_host], p_starts, v_end)) > 0 THEN RAISE EXCEPTION 'that time was just taken' USING ERRCODE = '22023'; END IF;
  v_conv := app.comm_client_conversation(c.sub_account_id);
  SELECT t.id INTO v_topic FROM public.comm_topics t WHERE t.conversation_id = v_conv AND t.is_default;
  SELECT coalesce(nullif(s.timezone, ''), 'Asia/Kolkata') INTO v_zone FROM public.sub_accounts s WHERE s.id = c.sub_account_id;
  v_title := left((o ->> 'name') || ' with ' || (SELECT s.name FROM public.sub_accounts s WHERE s.id = c.sub_account_id), 200);
  INSERT INTO public.comm_messages (conversation_id, topic_id, agency_id, sub_account_id, author_user_id, kind, body, mentions)
  VALUES (v_conv, v_topic, c.agency_id, c.sub_account_id, p_host, 'user', '📅 ' || v_title || ' · ' || to_char(p_starts AT TIME ZONE v_zone, 'Dy DD Mon YYYY, FMHH12:MI AM') || ' (' || v_zone || ')', ARRAY[p_user]) RETURNING id INTO v_message;
  INSERT INTO public.comm_meetings (conversation_id, topic_id, agency_id, sub_account_id, message_id, title, notes, starts_at, ends_at, time_zone, agency_guest_ids, client_guest_ids, want_meet, notetaker, created_by)
  VALUES (v_conv, v_topic, c.agency_id, c.sub_account_id, v_message, v_title, left(btrim(coalesce(p_notes, '')), 2000), p_starts, v_end, v_zone, ARRAY[p_host], ARRAY[p_user], true, app.meeting_agency_enabled(c.agency_id), p_host) RETURNING id INTO v_id;
  INSERT INTO public.team_notifications (agency_id, sub_account_id, user_id, kind, title, body, link)
  VALUES (c.agency_id, c.sub_account_id, p_host, 'voice_agent', left('Meeting booked: ' || v_title, 200),
    left(app.voice_agent_name(c.agency_id) || ' booked this for you on a call with ' || app.comm_person_name(p_user) || ': ' || to_char(p_starts AT TIME ZONE v_zone, 'Dy DD Mon, FMHH12:MI AM') || ' (' || v_zone || ').' || coalesce(E'\n' || nullif(btrim(p_notes), ''), ''), 2000),
    '/agency/' || c.agency_id || '/chat?c=' || c.sub_account_id);
  PERFORM app.comm_ping(v_conv, v_topic);
  RETURN jsonb_build_object('id', v_id, 'message', v_message, 'title', v_title, 'host', app.comm_person_name(p_host));
END; $$;
--> statement-breakpoint
-- A task on the client's Account Manager's board. Returns whose.
CREATE FUNCTION app.voice_add_task(p_call uuid, p_user uuid, p_title text, p_notes text, p_due date) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c public.voice_agent_calls := app.voice_call_live(p_call, p_user);
  v_lead uuid := app.voice_team_lead(c.agency_id, c.sub_account_id);
  v_title text := app.comm_clean_name(p_title, 300);
BEGIN
  IF v_lead IS NULL THEN RAISE EXCEPTION 'nobody on the team can take tasks yet' USING ERRCODE = '22023'; END IF;
  IF coalesce(v_title, '') = '' THEN RAISE EXCEPTION 'give the task a name' USING ERRCODE = '22023'; END IF;
  IF (SELECT count(*) FROM public.ai_agent_actions a WHERE a.source_id = p_call AND a.tool = 'create_task' AND a.ok) >= 10 THEN RAISE EXCEPTION 'ten tasks on one call is the most' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.team_tasks (agency_id, sub_account_id, board_user_id, title, notes, due_on, created_by, position)
  VALUES (c.agency_id, c.sub_account_id, v_lead, v_title, left('From a call with ' || app.comm_person_name(p_user) || '.' || coalesce(E'\n' || nullif(btrim(p_notes), ''), ''), 5000), p_due, NULL, -extract(epoch FROM now())::int);
  INSERT INTO public.team_notifications (agency_id, sub_account_id, user_id, kind, title, body, link)
  VALUES (c.agency_id, c.sub_account_id, v_lead, 'voice_agent', left('New task: ' || v_title, 200), left(app.voice_agent_name(c.agency_id) || ' added it on a call with ' || app.comm_person_name(p_user) || ', ' || (SELECT s.name FROM public.sub_accounts s WHERE s.id = c.sub_account_id) || '.', 2000),
    '/agency/' || c.agency_id || '/team');
  RETURN app.comm_person_name(v_lead);
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.voice_add_note(p_call uuid, p_user uuid, p_text text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c public.voice_agent_calls := app.voice_call_live(p_call, p_user);
BEGIN
  IF btrim(coalesce(p_text, '')) = '' THEN RAISE EXCEPTION 'the note is empty' USING ERRCODE = '22023'; END IF;
  UPDATE public.voice_agent_calls SET notes = notes || to_jsonb(left(btrim(p_text), 1000)) WHERE id = c.id AND jsonb_array_length(notes) < 20;
  RETURN FOUND;
END; $$;
--> statement-breakpoint
-- What it did on this call so far (mixed mode: each answer is a new request, and its own tool results aren't in it).
CREATE FUNCTION app.voice_call_done(p_call uuid, p_user uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(x.summary ORDER BY x.created_at), '[]'::jsonb) FROM (SELECT a.summary, a.created_at FROM public.ai_agent_actions a JOIN public.voice_agent_calls c ON c.id = a.source_id AND c.user_id = p_user
    WHERE a.source_id = p_call AND a.ok ORDER BY a.created_at DESC LIMIT 20) x;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_call_alert_claim(p_kind text, p_id uuid) RETURNS TABLE (user_id uuid, title text, body text, link text, tag text, subs jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  r record;
  v_dur text;
BEGIN
  IF p_kind = 'call' THEN
    UPDATE public.comm_calls c SET alerted_at = now()
    WHERE c.id = p_id AND c.alerted_at IS NULL AND c.status = 'ringing' AND c.created_at > now() - interval '60 seconds'
    RETURNING c.* INTO r;
    IF r.id IS NULL THEN RETURN; END IF;
    RETURN QUERY SELECT r.callee_user_id,
      left(CASE WHEN r.direction = 'to_agency' THEN coalesce((SELECT s.name FROM public.sub_accounts s WHERE s.id = r.sub_account_id), 'A client') || ' is calling'
        ELSE app.comm_person_name(r.caller_user_id) || CASE WHEN r.callback_id IS NULL THEN ' is calling' ELSE ' is calling you back' END END, 200),
      left(CASE WHEN r.direction = 'to_agency' THEN app.comm_person_name(r.caller_user_id) || ' · Tap to answer' ELSE 'Tap to answer' END, 300),
      CASE WHEN r.direction = 'to_agency' THEN '/agency/' || r.agency_id || '/chat?c=' || r.sub_account_id || '&call=' || r.id
        ELSE '/s/' || r.sub_account_id || '/team-chat?call=' || r.id END,
      'call-' || r.id,
      app.push_targets(r.callee_user_id)
    WHERE app.has_push_target(r.callee_user_id);
  ELSIF p_kind = 'room' THEN
    UPDATE public.comm_call_room_members m SET alerted_at = now()
    WHERE m.id = p_id AND m.alerted_at IS NULL AND m.state = 'ringing' AND m.invited_at > now() - interval '60 seconds'
    RETURNING m.* INTO r;
    IF r.id IS NULL THEN RETURN; END IF;
    RETURN QUERY SELECT r.user_id, x.title, x.body, x.link, x.tag, app.push_targets(r.user_id)
    FROM app.comm_room_ring_text(p_id) x WHERE app.has_push_target(r.user_id);
  ELSIF p_kind = 'voice' THEN
    -- The voice Account Manager calling a client's person (docs/VOICE-AGENT.md "Outgoing calls").
    UPDATE public.voice_agent_calls v SET alerted_at = now()
    WHERE v.id = p_id AND v.alerted_at IS NULL AND v.status = 'ringing' AND v.created_at > now() - interval '60 seconds'
    RETURNING v.* INTO r;
    IF r.id IS NULL THEN RETURN; END IF;
    RETURN QUERY SELECT r.user_id, left(app.voice_agent_name(r.agency_id) || ' is calling', 200), 'Tap to answer'::text, '/s/' || r.sub_account_id || '/team-chat?call=' || r.id, 'call-' || r.id, app.push_targets(r.user_id)
    WHERE app.has_push_target(r.user_id);
  ELSIF p_kind = 'callback' THEN
    UPDATE public.comm_callbacks cb SET alerted_at = now()
    WHERE cb.id = p_id AND cb.alerted_at IS NULL AND cb.assignee_user_id IS NOT NULL AND cb.created_at > now() - interval '10 minutes'
    RETURNING cb.* INTO r;
    IF r.id IS NULL THEN RETURN; END IF;
    RETURN QUERY SELECT r.assignee_user_id,
      left(coalesce((SELECT s.name FROM public.sub_accounts s WHERE s.id = r.sub_account_id), 'A client') || ' asked for a callback', 200),
      left(app.comm_person_name(r.requested_by) || ': ' || (SELECT m.body FROM public.comm_messages m WHERE m.id = r.message_id), 300),
      '/agency/' || r.agency_id || '/chat?c=' || r.sub_account_id || '&topic=' || (SELECT m.topic_id FROM public.comm_messages m WHERE m.id = r.message_id),
      'comm-' || r.conversation_id,
      app.push_targets(r.assignee_user_id)
    WHERE app.has_push_target(r.assignee_user_id);
  ELSIF p_kind = 'voice_note' THEN
    UPDATE public.comm_voice_notes v SET alerted_at = now()
    WHERE v.id = p_id AND v.alerted_at IS NULL AND v.for_user_id IS NOT NULL AND v.created_at > now() - interval '10 minutes'
    RETURNING v.* INTO r;
    IF r.id IS NULL THEN RETURN; END IF;
    v_dur := (r.duration_ms / 60000)::text || ':' || lpad(((r.duration_ms / 1000) % 60)::text, 2, '0');
    RETURN QUERY SELECT r.for_user_id,
      left(coalesce((SELECT s.name FROM public.sub_accounts s WHERE s.id = r.sub_account_id), 'A client') || ' sent a voice note', 200),
      left(app.comm_person_name(r.created_by) || ' · ' || v_dur, 300),
      '/agency/' || r.agency_id || '/chat?c=' || r.sub_account_id || '&topic=' || (SELECT m.topic_id FROM public.comm_messages m WHERE m.id = r.message_id),
      'comm-' || r.conversation_id,
      app.push_targets(r.for_user_id)
    WHERE app.has_push_target(r.for_user_id);
  END IF;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_call_ring_state(p_id uuid)
RETURNS TABLE (status text, end_reason text, age_ms int, user_id uuid, title text, body text, link text, tag text,
  missed_title text, missed_body text, missed_link text, subs jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  r record;
  v_client text;
  v_caller text;
BEGIN
  -- Only calls whose push went out (app.comm_call_alert_claim), and only for 2 minutes.
  SELECT c.* INTO r FROM public.comm_calls c WHERE c.id = p_id AND c.alerted_at IS NOT NULL AND c.created_at > now() - interval '2 minutes';
  IF r.id IS NULL THEN
    -- A ring into a room.
    SELECT m.* INTO r FROM public.comm_call_room_members m WHERE m.id = p_id AND m.alerted_at IS NOT NULL AND m.invited_at > now() - interval '2 minutes';
    IF r.id IS NULL THEN
      -- The voice Account Manager's own ring.
      SELECT v.* INTO r FROM public.voice_agent_calls v WHERE v.id = p_id AND v.alerted_at IS NOT NULL AND v.created_at > now() - interval '2 minutes';
      IF r.id IS NULL THEN RETURN; END IF;
      IF r.status = 'ringing' AND r.created_at < now() - interval '60 seconds' THEN PERFORM app.voice_call_close(r.id, 'missed', 'no_answer', now()); END IF;
      RETURN QUERY SELECT CASE v.status WHEN 'starting' THEN 'accepted' WHEN 'active' THEN 'accepted' ELSE v.status END, v.end_reason, (extract(epoch FROM now() - v.created_at) * 1000)::int, v.user_id,
        left(app.voice_agent_name(v.agency_id) || ' is calling', 200), 'Tap to answer'::text, '/s/' || v.sub_account_id || '/team-chat?call=' || v.id, 'call-' || v.id,
        left('Missed call from ' || app.voice_agent_name(v.agency_id), 200), 'Tap to open the chat'::text, '/s/' || v.sub_account_id || '/team-chat', app.push_targets(v.user_id)
      FROM public.voice_agent_calls v WHERE v.id = p_id AND app.has_push_target(v.user_id);
      RETURN;
    END IF;
    PERFORM app.comm_room_expire(r.room_id);
    RETURN QUERY SELECT CASE m.state WHEN 'joined' THEN 'accepted' WHEN 'left' THEN 'ended' ELSE m.state END, NULL::text,
      (extract(epoch FROM now() - m.invited_at) * 1000)::int, m.user_id, x.title, x.body, x.link, x.tag, x.missed_title, x.missed_body, x.missed_link, app.push_targets(m.user_id)
    FROM public.comm_call_room_members m, app.comm_room_ring_text(p_id) x WHERE m.id = p_id AND app.has_push_target(m.user_id);
    RETURN;
  END IF;
  PERFORM app.comm_call_expire(r.callee_user_id);
  SELECT c.status, c.end_reason INTO r.status, r.end_reason FROM public.comm_calls c WHERE c.id = p_id;
  v_client := coalesce((SELECT s.name FROM public.sub_accounts s WHERE s.id = r.sub_account_id), 'A client');
  v_caller := app.comm_person_name(r.caller_user_id);
  RETURN QUERY SELECT r.status, r.end_reason, (extract(epoch FROM now() - r.created_at) * 1000)::int, r.callee_user_id,
    left(CASE WHEN r.direction = 'to_agency' THEN v_client || ' is calling' ELSE v_caller || CASE WHEN r.callback_id IS NULL THEN ' is calling' ELSE ' is calling you back' END END, 200),
    left(CASE WHEN r.direction = 'to_agency' THEN v_caller || ' · Tap to answer' ELSE 'Tap to answer' END, 300),
    CASE WHEN r.direction = 'to_agency' THEN '/agency/' || r.agency_id || '/chat?c=' || r.sub_account_id || '&call=' || r.id
      ELSE '/s/' || r.sub_account_id || '/team-chat?call=' || r.id END,
    'call-' || r.id,
    left('Missed call from ' || CASE WHEN r.direction = 'to_agency' THEN v_client ELSE v_caller END, 200),
    left(CASE WHEN r.direction = 'to_agency' THEN v_caller || ' called · Tap to open the chat' ELSE 'Tap to open the chat' END, 300),
    CASE WHEN r.direction = 'to_agency' THEN '/agency/' || r.agency_id || '/chat?c=' || r.sub_account_id
      ELSE '/s/' || r.sub_account_id || '/team-chat' END,
    app.push_targets(r.callee_user_id)
  WHERE app.has_push_target(r.callee_user_id);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.voice_client_people(uuid), app.voice_call_client(uuid, uuid, text), app.voice_incoming(), app.voice_call_accept(uuid), app.voice_schedules_run(), app.voice_meeting_options(uuid, uuid), app.voice_hosts_busy(uuid, uuid, uuid[], timestamptz, timestamptz), app.voice_book_meeting(uuid, uuid, uuid, uuid, timestamptz, text), app.voice_add_task(uuid, uuid, text, text, date), app.voice_add_note(uuid, uuid, text), app.voice_call_done(uuid, uuid), app.voice_schedule_next(text[], text, text, timestamptz), app.voice_schedule_prepare(), app.voice_client_person(uuid, uuid), app.voice_agent_ready(uuid), app.voice_agent_name(uuid), app.voice_ring(uuid, uuid, text, uuid, uuid, uuid), app.voice_call_live(uuid, uuid), app.voice_team_lead(uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.voice_client_people(uuid), app.voice_call_client(uuid, uuid, text), app.voice_incoming(), app.voice_call_accept(uuid) TO authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.voice_schedules_run(), app.voice_meeting_options(uuid, uuid), app.voice_hosts_busy(uuid, uuid, uuid[], timestamptz, timestamptz), app.voice_book_meeting(uuid, uuid, uuid, uuid, timestamptz, text), app.voice_add_task(uuid, uuid, text, text, date), app.voice_add_note(uuid, uuid, text), app.voice_call_done(uuid, uuid) TO app_service;
