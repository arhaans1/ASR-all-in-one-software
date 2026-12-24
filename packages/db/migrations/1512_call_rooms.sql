-- Calls with more people (docs/COMM-HUB.md "Group calls, huddles and team calls"): 1:1 calls between teammates, huddles
-- in the team's own chats, and adding people to a live client call; and clients choosing whom to call. Only adds: the
-- deploy before it keeps working.
CREATE TABLE "comm_call_room_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid,
	"user_id" uuid NOT NULL,
	"side" text NOT NULL,
	"state" text NOT NULL,
	"invited_by" uuid,
	"invited_at" timestamp with time zone,
	"alerted_at" timestamp with time zone,
	"joined_at" timestamp with time zone,
	"left_at" timestamp with time zone,
	"session" uuid,
	"join_seq" integer DEFAULT 0 NOT NULL,
	"muted" boolean DEFAULT false NOT NULL,
	"last_seen_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comm_call_room_members_side_check" CHECK ("comm_call_room_members"."side" in ('agency', 'client')),
	CONSTRAINT "comm_call_room_members_state_check" CHECK ("comm_call_room_members"."state" in ('ringing', 'joined', 'declined', 'missed', 'cancelled', 'left'))
);
--> statement-breakpoint
CREATE TABLE "comm_call_room_signals" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "comm_call_room_signals_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"room_id" uuid NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid,
	"from_user" uuid NOT NULL,
	"to_user" uuid NOT NULL,
	"from_session" uuid NOT NULL,
	"to_session" uuid NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comm_call_room_signals_size_check" CHECK (length("comm_call_room_signals"."payload"::text) <= 60000)
);
--> statement-breakpoint
CREATE TABLE "comm_call_rooms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid,
	"conversation_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"call_id" uuid,
	"started_by" uuid,
	"joins" integer DEFAULT 0 NOT NULL,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comm_call_rooms_kind_check" CHECK ("comm_call_rooms"."kind" in ('direct', 'huddle', 'conference')),
	CONSTRAINT "comm_call_rooms_client_check" CHECK (("comm_call_rooms"."kind" = 'conference') = ("comm_call_rooms"."sub_account_id" is not null) and ("comm_call_rooms"."kind" = 'conference') = ("comm_call_rooms"."call_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "comm_call_room_members" ADD CONSTRAINT "comm_call_room_members_room_id_comm_call_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."comm_call_rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_call_room_members" ADD CONSTRAINT "comm_call_room_members_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_call_room_members" ADD CONSTRAINT "comm_call_room_members_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_call_room_members" ADD CONSTRAINT "comm_call_room_members_invited_by_profiles_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_call_room_members" ADD CONSTRAINT "comm_call_room_members_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_call_room_signals" ADD CONSTRAINT "comm_call_room_signals_room_id_comm_call_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."comm_call_rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_call_room_signals" ADD CONSTRAINT "comm_call_room_signals_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_call_room_signals" ADD CONSTRAINT "comm_call_room_signals_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_call_rooms" ADD CONSTRAINT "comm_call_rooms_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_call_rooms" ADD CONSTRAINT "comm_call_rooms_conversation_id_comm_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."comm_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_call_rooms" ADD CONSTRAINT "comm_call_rooms_call_id_comm_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."comm_calls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_call_rooms" ADD CONSTRAINT "comm_call_rooms_started_by_profiles_id_fk" FOREIGN KEY ("started_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_call_rooms" ADD CONSTRAINT "comm_call_rooms_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "comm_call_room_members_key" ON "comm_call_room_members" USING btree ("room_id","user_id");--> statement-breakpoint
CREATE INDEX "comm_call_room_members_user_idx" ON "comm_call_room_members" USING btree ("user_id","state");--> statement-breakpoint
CREATE INDEX "comm_call_room_signals_to_idx" ON "comm_call_room_signals" USING btree ("room_id","to_user","id");--> statement-breakpoint
CREATE UNIQUE INDEX "comm_call_rooms_call_key" ON "comm_call_rooms" USING btree ("call_id");--> statement-breakpoint
CREATE UNIQUE INDEX "comm_call_rooms_huddle_key" ON "comm_call_rooms" USING btree ("conversation_id") WHERE kind = 'huddle' and ended_at is null;--> statement-breakpoint
CREATE INDEX "comm_call_rooms_conversation_idx" ON "comm_call_rooms" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "comm_call_rooms_sub_account_idx" ON "comm_call_rooms" USING btree ("sub_account_id","created_at");--> statement-breakpoint
-- ── Who sees what ──
-- A conference: the people rung for it or on it, while they still belong to the client account. A team call or huddle:
-- the agency's own team, in a chat they can read. Clients never match the second branch.
CREATE FUNCTION app.comm_room_can_read(p_room uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.comm_call_rooms r WHERE r.id = p_room AND CASE
      WHEN r.kind = 'conference' THEN app.can_access_sub_account(r.sub_account_id) AND EXISTS (
        SELECT 1 FROM public.comm_call_room_members m WHERE m.room_id = r.id AND m.user_id = auth.uid() AND m.state IN ('ringing', 'joined'))
      ELSE app.is_agency_member(r.agency_id) AND app.comm_can_read_conversation(r.conversation_id) END);
$$;
--> statement-breakpoint
-- People's rows: your own; for the agency's side all of them; a client only who is on the call (never who was rung).
CREATE FUNCTION app.comm_room_member_visible(p_room uuid, p_user uuid, p_state text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.comm_room_can_read(p_room) AND (p_user = auth.uid() OR p_state = 'joined'
    OR NOT EXISTS (SELECT 1 FROM public.comm_call_room_members m WHERE m.room_id = p_room AND m.user_id = auth.uid() AND m.side = 'client'));
$$;
--> statement-breakpoint
ALTER TABLE public.comm_call_rooms ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.comm_call_room_members ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.comm_call_room_signals ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY comm_call_rooms_select ON public.comm_call_rooms FOR SELECT TO authenticated USING (app.comm_room_can_read(id));
--> statement-breakpoint
CREATE POLICY comm_call_room_members_select ON public.comm_call_room_members FOR SELECT TO authenticated USING (app.comm_room_member_visible(room_id, user_id, state));
--> statement-breakpoint
-- Signals hold network addresses: read only through app.comm_room_sync, by the page they're for.
CREATE POLICY comm_call_room_signals_none ON public.comm_call_room_signals FOR SELECT TO authenticated USING (false);
--> statement-breakpoint
REVOKE ALL ON public.comm_call_rooms, public.comm_call_room_members, public.comm_call_room_signals FROM anon, public;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.comm_call_rooms, public.comm_call_room_members, public.comm_call_room_signals FROM authenticated;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.comm_call_rooms FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.comm_call_room_members FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
-- Not the joins counter or the pages' signs of life.
CREATE TRIGGER audit AFTER INSERT OR UPDATE OF ended_at OR DELETE ON public.comm_call_rooms FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OF state OR DELETE ON public.comm_call_room_members FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
-- ── Helpers ──
-- On a call (or being rung) right now: a 1:1 call, or a room whose page gave a sign of life in the last 90 seconds.
CREATE FUNCTION app.comm_person_on_call(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
      SELECT 1 FROM public.comm_calls c WHERE (c.callee_user_id = p_user OR c.caller_user_id = p_user)
        AND ((c.status = 'accepted' AND c.answered_at > now() - interval '4 hours') OR (c.status = 'ringing' AND c.created_at > now() - interval '60 seconds')))
    OR EXISTS (
      SELECT 1 FROM public.comm_call_room_members m JOIN public.comm_call_rooms r ON r.id = m.room_id AND r.ended_at IS NULL
      WHERE m.user_id = p_user AND ((m.state = 'joined' AND coalesce(m.last_seen_at, m.joined_at) > now() - interval '90 seconds')
        OR (m.state = 'ringing' AND m.invited_at > now() - interval '60 seconds')));
$$;
--> statement-breakpoint
-- Tells the pages of everyone rung for or on the room (and of anyone who just left it) to read it again. Ids only.
CREATE FUNCTION app.comm_room_ping(p_room uuid, p_users uuid[] DEFAULT NULL) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_user uuid;
BEGIN
  IF to_regprocedure('realtime.send(jsonb, text, text, boolean)') IS NULL THEN RETURN; END IF;
  FOR v_user IN SELECT m.user_id FROM public.comm_call_room_members m
    WHERE m.room_id = p_room AND (CASE WHEN p_users IS NULL THEN m.state IN ('ringing', 'joined') OR m.updated_at >= now() - interval '1 second' ELSE m.user_id = ANY (p_users) END)
  LOOP
    BEGIN
      EXECUTE 'SELECT realtime.send($1, $2, $3, false)'
        USING jsonb_build_object('call_id', p_room, 'at', now()), 'call', 'comm-call-' || v_user::text;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END LOOP;
END; $$;
--> statement-breakpoint
-- Whether a conference's own 1:1 call is still on (its two people then keep their first connection).
CREATE FUNCTION app.comm_room_call_live(p_call uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.comm_calls c WHERE c.id = p_call AND c.status = 'accepted');
$$;
--> statement-breakpoint
-- Ends a room nobody needs any more: a huddle when it's empty, a team call when one person is left with nobody still
-- being rung, a conference once its 1:1 call is over and fewer than two people, or nobody from the agency, are left
-- (clients never stay on by themselves). Then tells everyone. A finished team call leaves a line in the two's chat.
CREATE FUNCTION app.comm_room_settle(p_room uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r record;
  v_joined int;
  v_agency int;
  v_ringing int;
  o record;
  v_topic uuid;
  v_status text;
BEGIN
  SELECT * INTO r FROM public.comm_call_rooms WHERE id = p_room FOR NO KEY UPDATE;
  IF NOT FOUND OR r.ended_at IS NOT NULL THEN RETURN; END IF;
  SELECT count(*) FILTER (WHERE m.state = 'joined'), count(*) FILTER (WHERE m.state = 'joined' AND m.side = 'agency'), count(*) FILTER (WHERE m.state = 'ringing')
  INTO v_joined, v_agency, v_ringing FROM public.comm_call_room_members m WHERE m.room_id = p_room;
  IF (CASE r.kind
      WHEN 'huddle' THEN v_joined = 0
      WHEN 'direct' THEN v_joined = 0 OR (v_joined < 2 AND v_ringing = 0)
      ELSE NOT app.comm_room_call_live(r.call_id) AND (v_joined < 2 OR v_agency = 0) END) THEN
    -- Someone still being rung: nobody answered if it rang its time, otherwise the caller gave up.
    UPDATE public.comm_call_room_members m SET state = CASE WHEN m.state = 'joined' THEN 'left' WHEN m.invited_at < now() - interval '40 seconds' THEN 'missed' ELSE 'cancelled' END, left_at = now()
    WHERE m.room_id = p_room AND m.state IN ('ringing', 'joined');
    DELETE FROM public.comm_call_room_signals s WHERE s.room_id = p_room;
    UPDATE public.comm_call_rooms SET ended_at = now() WHERE id = p_room;
    IF r.kind = 'direct' THEN
      SELECT m.* INTO o FROM public.comm_call_room_members m WHERE m.room_id = p_room AND m.user_id IS DISTINCT FROM r.started_by LIMIT 1;
      SELECT t.id INTO v_topic FROM public.comm_topics t WHERE t.conversation_id = r.conversation_id AND t.is_default;
      IF o.id IS NOT NULL AND v_topic IS NOT NULL THEN
        v_status := CASE WHEN o.state = 'left' THEN 'ended' ELSE o.state END;
        INSERT INTO public.comm_messages (conversation_id, topic_id, agency_id, sub_account_id, author_user_id, kind, body, system_event)
        VALUES (r.conversation_id, v_topic, r.agency_id, NULL, NULL, 'system', '',
          jsonb_build_object('type', 'call', 'call_id', r.id, 'status', v_status, 'end_reason', NULL, 'direction', 'internal',
            'caller', r.started_by, 'caller_name', app.comm_person_name(r.started_by), 'callee', o.user_id, 'callee_name', app.comm_person_name(o.user_id),
            'duration_s', CASE WHEN v_status = 'ended' THEN greatest(0, floor(extract(epoch FROM now() - o.joined_at)))::int END));
        PERFORM app.comm_ping(r.conversation_id, v_topic);
      END IF;
    END IF;
  END IF;
  PERFORM app.comm_room_ping(p_room);
  IF r.kind = 'huddle' THEN PERFORM app.comm_ping(r.conversation_id, NULL); END IF;
END; $$;
--> statement-breakpoint
-- Rings over 60 seconds are missed, and people whose page went quiet for 90 seconds are off the call (except a
-- conference's first two while their own 1:1 call is on: that has its own rules).
CREATE FUNCTION app.comm_room_expire(p_room uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r record;
  v_n int;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.comm_call_room_members m WHERE m.room_id = p_room AND (
      (m.state = 'ringing' AND m.invited_at < now() - interval '60 seconds')
      OR (m.state = 'joined' AND coalesce(m.last_seen_at, m.joined_at) < now() - interval '90 seconds'))) THEN RETURN; END IF;
  SELECT x.*, c.caller_user_id AS a, c.callee_user_id AS b INTO r FROM public.comm_call_rooms x
    LEFT JOIN public.comm_calls c ON c.id = x.call_id AND c.status = 'accepted' WHERE x.id = p_room AND x.ended_at IS NULL FOR NO KEY UPDATE OF x;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE public.comm_call_room_members m SET state = CASE WHEN m.state = 'ringing' THEN 'missed' ELSE 'left' END, left_at = now()
  WHERE m.room_id = p_room AND ((m.state = 'ringing' AND m.invited_at < now() - interval '60 seconds')
    OR (m.state = 'joined' AND coalesce(m.last_seen_at, m.joined_at) < now() - interval '90 seconds' AND m.user_id IS DISTINCT FROM r.a AND m.user_id IS DISTINCT FROM r.b));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n > 0 THEN PERFORM app.comm_room_settle(p_room); END IF;
END; $$;
--> statement-breakpoint
-- Puts a person on a room from one page (their session). At most 6 people. Someone on another room leaves that one;
-- someone on a client call has to hang up first (unless it's this conference's own).
CREATE FUNCTION app.comm_room_enter(p_room uuid, p_user uuid, p_side text, p_session uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r record;
  v_other uuid;
BEGIN
  IF p_session IS NULL THEN RAISE EXCEPTION 'the call couldn''t connect' USING ERRCODE = '22023'; END IF;
  FOR v_other IN SELECT m.room_id FROM public.comm_call_room_members m JOIN public.comm_call_rooms x ON x.id = m.room_id AND x.ended_at IS NULL
    WHERE m.user_id = p_user AND m.state = 'joined' AND m.room_id <> p_room ORDER BY m.room_id
  LOOP
    UPDATE public.comm_call_room_members SET state = 'left', left_at = now() WHERE room_id = v_other AND user_id = p_user AND state = 'joined';
    PERFORM app.comm_room_settle(v_other);
  END LOOP;
  SELECT * INTO r FROM public.comm_call_rooms WHERE id = p_room FOR NO KEY UPDATE;
  IF NOT FOUND OR r.ended_at IS NOT NULL THEN RAISE EXCEPTION 'this call has ended' USING ERRCODE = '22023'; END IF;
  PERFORM app.comm_call_expire(p_user);
  IF EXISTS (SELECT 1 FROM public.comm_calls c WHERE (c.caller_user_id = p_user OR c.callee_user_id = p_user) AND c.status = 'accepted' AND c.id IS DISTINCT FROM r.call_id) THEN
    RAISE EXCEPTION 'you''re already on a call' USING ERRCODE = '22023';
  END IF;
  IF (SELECT count(*) FROM public.comm_call_room_members m WHERE m.room_id = p_room AND m.state = 'joined' AND m.user_id <> p_user) >= 6 THEN
    RAISE EXCEPTION 'this call is full (up to 6 people)' USING ERRCODE = '22023';
  END IF;
  UPDATE public.comm_call_rooms SET joins = joins + 1 WHERE id = p_room;
  INSERT INTO public.comm_call_room_members AS m (room_id, agency_id, sub_account_id, user_id, side, state, joined_at, session, join_seq, last_seen_at)
  VALUES (p_room, r.agency_id, r.sub_account_id, p_user, p_side, 'joined', now(), p_session, r.joins + 1, now())
  ON CONFLICT (room_id, user_id) DO UPDATE SET state = 'joined', joined_at = CASE WHEN m.state = 'joined' THEN m.joined_at ELSE now() END,
    left_at = NULL, session = EXCLUDED.session, join_seq = EXCLUDED.join_seq, last_seen_at = now(), muted = false;
  DELETE FROM public.comm_call_room_signals s WHERE s.room_id = p_room AND (s.to_user = p_user OR s.from_user = p_user);
  PERFORM app.comm_room_ping(p_room);
  IF r.kind = 'huddle' THEN PERFORM app.comm_ping(r.conversation_id, NULL); END IF;
END; $$;
--> statement-breakpoint
-- The conference's 1:1 call ended: whoever hung up is off the conference too; a dropped connection takes nobody off (the
-- two then connect again through the conference), and 4 hours is the end for everyone.
CREATE FUNCTION app.comm_call_room_follow() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_room uuid;
BEGIN
  IF OLD.status NOT IN ('ringing', 'accepted') OR NEW.status IN ('ringing', 'accepted') THEN RETURN NEW; END IF;
  SELECT r.id INTO v_room FROM public.comm_call_rooms r WHERE r.call_id = NEW.id AND r.ended_at IS NULL FOR NO KEY UPDATE;
  IF v_room IS NULL THEN RETURN NEW; END IF;
  UPDATE public.comm_call_room_members m SET state = 'left', left_at = now()
  WHERE m.room_id = v_room AND m.state = 'joined' AND (NEW.end_reason = 'timed_out' OR (NEW.end_reason IN ('hung_up', 'page_closed') AND m.user_id = NEW.ended_by));
  PERFORM app.comm_room_settle(v_room);
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER comm_calls_room AFTER UPDATE OF status ON public.comm_calls FOR EACH ROW EXECUTE FUNCTION app.comm_call_room_follow();
--> statement-breakpoint
-- ── Team calls and huddles ──
-- A 1:1 call to a teammate, from their direct message: rings them. Returns the room and the ring's id (its push).
CREATE FUNCTION app.comm_room_start_direct(p_agency uuid, p_user uuid, p_session uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_conv uuid;
  v_room uuid;
  v_invite uuid;
BEGIN
  -- Both must be on the agency's own team (42501 otherwise): never a client, never someone from another agency.
  v_conv := app.comm_open_dm(p_agency, p_user);
  IF EXISTS (SELECT 1 FROM public.comm_call_rooms r WHERE r.started_by = v_uid AND r.kind = 'direct' AND r.created_at > now() - interval '3 seconds') THEN
    RAISE EXCEPTION 'one moment, a call is already starting' USING ERRCODE = '22023';
  END IF;
  PERFORM app.comm_call_expire(p_user);
  IF app.comm_person_on_call(p_user) THEN RAISE EXCEPTION 'they''re on another call right now' USING ERRCODE = 'P0001', HINT = 'unavailable'; END IF;
  INSERT INTO public.comm_call_rooms (agency_id, conversation_id, kind, started_by) VALUES (p_agency, v_conv, 'direct', v_uid) RETURNING id INTO v_room;
  INSERT INTO public.comm_call_room_members (room_id, agency_id, user_id, side, state, invited_by, invited_at)
  VALUES (v_room, p_agency, p_user, 'agency', 'ringing', v_uid, now()) RETURNING id INTO v_invite;
  PERFORM app.comm_room_enter(v_room, v_uid, 'agency', p_session);
  RETURN jsonb_build_object('room', v_room, 'invite', v_invite);
END; $$;
--> statement-breakpoint
-- Starts the chat's huddle, or joins the one that's on. Internal Team and groups only; rings nobody.
CREATE FUNCTION app.comm_room_huddle_join(p_conversation uuid, p_session uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  c record;
  v_room uuid;
BEGIN
  SELECT * INTO c FROM public.comm_conversations WHERE id = p_conversation;
  IF NOT FOUND OR v_uid IS NULL OR c.kind NOT IN ('internal_team', 'internal_group') OR NOT app.is_agency_member(c.agency_id)
    OR NOT app.comm_can_read_conversation(p_conversation) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF c.archived_at IS NOT NULL THEN RAISE EXCEPTION 'this group is archived' USING ERRCODE = '22023'; END IF;
  SELECT r.id INTO v_room FROM public.comm_call_rooms r WHERE r.conversation_id = p_conversation AND r.kind = 'huddle' AND r.ended_at IS NULL;
  IF v_room IS NOT NULL THEN
    PERFORM app.comm_room_expire(v_room);
    SELECT r.id INTO v_room FROM public.comm_call_rooms r WHERE r.id = v_room AND r.ended_at IS NULL;
  END IF;
  IF v_room IS NULL THEN
    INSERT INTO public.comm_call_rooms (agency_id, conversation_id, kind, started_by) VALUES (c.agency_id, p_conversation, 'huddle', v_uid)
    ON CONFLICT DO NOTHING RETURNING id INTO v_room;
    -- Two people started it at once: one huddle.
    IF v_room IS NULL THEN SELECT r.id INTO v_room FROM public.comm_call_rooms r WHERE r.conversation_id = p_conversation AND r.kind = 'huddle' AND r.ended_at IS NULL; END IF;
  END IF;
  PERFORM app.comm_room_enter(v_room, v_uid, 'agency', p_session);
  RETURN v_room;
END; $$;
--> statement-breakpoint
-- The chat's live huddle (who's in, since when), or null; null too for anyone who can't read an internal chat.
CREATE FUNCTION app.comm_room_huddle(p_conversation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_room uuid;
BEGIN
  SELECT r.id INTO v_room FROM public.comm_call_rooms r WHERE r.conversation_id = p_conversation AND r.kind = 'huddle' AND r.ended_at IS NULL;
  IF v_room IS NULL OR NOT app.comm_room_can_read(v_room) THEN RETURN NULL; END IF;
  PERFORM app.comm_room_expire(v_room);
  RETURN (SELECT jsonb_build_object('id', r.id, 'started_at', r.created_at,
      'people', coalesce((SELECT jsonb_agg(jsonb_build_object('id', m.user_id, 'name', app.comm_person_name(m.user_id)) ORDER BY m.joined_at, m.join_seq)
        FROM public.comm_call_room_members m WHERE m.room_id = r.id AND m.state = 'joined'), '[]'::jsonb),
      'mine', EXISTS (SELECT 1 FROM public.comm_call_room_members m WHERE m.room_id = r.id AND m.state = 'joined' AND m.user_id = v_uid))
    FROM public.comm_call_rooms r WHERE r.id = v_room AND r.ended_at IS NULL);
END; $$;
--> statement-breakpoint
-- ── Adding people to a live client call ──
-- Which conference the caller may add people to: their own live client call (as the agency's side of it), or one they're
-- on from the agency's side. Never the client's side (42501).
CREATE FUNCTION app.comm_room_host(p_call uuid, p_room uuid, OUT call_id uuid, OUT room_id uuid, OUT agency_id uuid, OUT sub_account_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_uid uuid := auth.uid();
  c record;
  r record;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p_call IS NOT NULL THEN
    SELECT x.* INTO c FROM public.comm_calls x WHERE x.id = p_call
      AND ((x.direction = 'to_agency' AND x.callee_user_id = v_uid) OR (x.direction = 'to_client' AND x.caller_user_id = v_uid)) FOR NO KEY UPDATE;
    IF NOT FOUND OR NOT app.comm_team_on(c.sub_account_id) THEN RAISE EXCEPTION 'only the agency''s team can add people to a call' USING ERRCODE = '42501'; END IF;
    IF c.status <> 'accepted' THEN RAISE EXCEPTION 'people can be added once the call is on' USING ERRCODE = '22023'; END IF;
    call_id := c.id; agency_id := c.agency_id; sub_account_id := c.sub_account_id;
    SELECT x.id INTO room_id FROM public.comm_call_rooms x WHERE x.call_id = c.id AND x.ended_at IS NULL;
  ELSE
    SELECT x.* INTO r FROM public.comm_call_rooms x JOIN public.comm_call_room_members m ON m.room_id = x.id
      WHERE x.id = p_room AND x.kind = 'conference' AND x.ended_at IS NULL AND m.user_id = v_uid AND m.state = 'joined' AND m.side = 'agency';
    IF NOT FOUND OR NOT app.comm_team_on(r.sub_account_id) THEN RAISE EXCEPTION 'only the agency''s team can add people to a call' USING ERRCODE = '42501'; END IF;
    call_id := r.call_id; room_id := r.id; agency_id := r.agency_id; sub_account_id := r.sub_account_id;
  END IF;
END; $$;
--> statement-breakpoint
-- Whom they can add: the agency's team that can open this client (client calls on or off), then the client's other people.
CREATE FUNCTION app.comm_room_invitees(p_call uuid, p_room uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  h record;
BEGIN
  SELECT * INTO h FROM app.comm_room_host(p_call, p_room);
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object('id', x.user_id, 'name', app.comm_person_name(x.user_id), 'side', x.side, 'busy', app.comm_person_on_call(x.user_id),
      'online', coalesce((SELECT pz.last_seen_at > now() - interval '90 seconds' FROM public.comm_presence pz WHERE pz.user_id = x.user_id), false))
      ORDER BY x.side, lower(app.comm_person_name(x.user_id)))
    FROM (
      SELECT p.user_id, CASE WHEN app.comm_team_member_on(h.sub_account_id, p.user_id) THEN 'agency' ELSE 'client' END AS side
      FROM (SELECT DISTINCT m.user_id FROM public.memberships m WHERE m.agency_id = h.agency_id AND m.status = 'active' AND (m.sub_account_id IS NULL OR m.sub_account_id = h.sub_account_id)) p
      WHERE p.user_id <> auth.uid()
        AND NOT EXISTS (SELECT 1 FROM public.comm_calls c WHERE c.id = h.call_id AND c.status = 'accepted' AND p.user_id IN (c.caller_user_id, c.callee_user_id))
        AND NOT EXISTS (SELECT 1 FROM public.comm_call_room_members m WHERE m.room_id = h.room_id AND m.user_id = p.user_id AND m.state = 'joined')) x), '[]'::jsonb);
END; $$;
--> statement-breakpoint
-- Rings someone into the call. The first time, the 1:1 call gets its conference, with its two people on it.
CREATE FUNCTION app.comm_room_invite(p_call uuid, p_room uuid, p_user uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  h record;
  v_room uuid;
  v_side text;
  v_have record;
  v_invite uuid := gen_random_uuid();
BEGIN
  SELECT * INTO h FROM app.comm_room_host(p_call, p_room);
  v_side := CASE WHEN app.comm_team_member_on(h.sub_account_id, p_user) THEN 'agency'
    WHEN EXISTS (SELECT 1 FROM public.memberships m WHERE m.sub_account_id = h.sub_account_id AND m.user_id = p_user AND m.status = 'active') THEN 'client' END;
  IF v_side IS NULL OR p_user = v_uid THEN RAISE EXCEPTION 'that person can''t be added to this call' USING ERRCODE = '22023'; END IF;
  v_room := h.room_id;
  IF v_room IS NULL THEN
    INSERT INTO public.comm_call_rooms (agency_id, sub_account_id, conversation_id, kind, call_id, started_by, joins)
    SELECT c.agency_id, c.sub_account_id, c.conversation_id, 'conference', c.id, v_uid, 2 FROM public.comm_calls c WHERE c.id = h.call_id RETURNING id INTO v_room;
    INSERT INTO public.comm_call_room_members (room_id, agency_id, sub_account_id, user_id, side, state, joined_at, join_seq)
    SELECT v_room, c.agency_id, c.sub_account_id, x.u, x.side, 'joined', now(), x.n FROM public.comm_calls c
    CROSS JOIN LATERAL (VALUES (c.caller_user_id, CASE WHEN c.direction = 'to_client' THEN 'agency' ELSE 'client' END, 1),
      (c.callee_user_id, CASE WHEN c.direction = 'to_client' THEN 'client' ELSE 'agency' END, 2)) AS x(u, side, n) WHERE c.id = h.call_id;
  ELSE
    PERFORM app.comm_room_expire(v_room);
  END IF;
  PERFORM 1 FROM public.comm_call_rooms r WHERE r.id = v_room AND r.ended_at IS NULL FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'this call has ended' USING ERRCODE = '22023'; END IF;
  SELECT m.id, m.state INTO v_have FROM public.comm_call_room_members m WHERE m.room_id = v_room AND m.user_id = p_user;
  IF v_have.state = 'joined' THEN RAISE EXCEPTION 'they''re already on this call' USING ERRCODE = '22023'; END IF;
  IF v_have.state = 'ringing' THEN RETURN jsonb_build_object('room', v_room, 'invite', v_have.id); END IF;
  IF (SELECT count(*) FROM public.comm_call_room_members m WHERE m.room_id = v_room AND m.state IN ('joined', 'ringing')) >= 6 THEN
    RAISE EXCEPTION 'a call can have up to 6 people' USING ERRCODE = '22023';
  END IF;
  PERFORM app.comm_call_expire(p_user);
  IF app.comm_person_on_call(p_user) THEN RAISE EXCEPTION 'they''re on another call right now' USING ERRCODE = 'P0001', HINT = 'unavailable'; END IF;
  -- A new id for each ring: an old notification can't answer or decline a later one.
  INSERT INTO public.comm_call_room_members (id, room_id, agency_id, sub_account_id, user_id, side, state, invited_by, invited_at)
  VALUES (v_invite, v_room, h.agency_id, h.sub_account_id, p_user, v_side, 'ringing', v_uid, now())
  ON CONFLICT (room_id, user_id) DO UPDATE SET id = EXCLUDED.id, state = 'ringing', side = EXCLUDED.side, invited_by = EXCLUDED.invited_by, invited_at = now(),
    alerted_at = NULL, joined_at = NULL, left_at = NULL, session = NULL, last_seen_at = NULL;
  PERFORM app.comm_room_ping(v_room);
  RETURN jsonb_build_object('room', v_room, 'invite', v_invite);
END; $$;
--> statement-breakpoint
-- ── Being on a room ──
-- What rings for the person now: team calls, and client calls they're being added to.
CREATE FUNCTION app.comm_room_incoming() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_room uuid;
BEGIN
  IF v_uid IS NULL THEN RETURN '[]'::jsonb; END IF;
  FOR v_room IN SELECT m.room_id FROM public.comm_call_room_members m WHERE m.user_id = v_uid AND m.state = 'ringing' LOOP
    PERFORM app.comm_room_expire(v_room);
  END LOOP;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object('id', m.id, 'room_id', r.id, 'kind', r.kind, 'side', m.side, 'created_at', m.invited_at,
      'agency_id', r.agency_id, 'sub_account_id', r.sub_account_id,
      'from', jsonb_build_object('id', m.invited_by, 'name', app.comm_person_name(m.invited_by)),
      'with', CASE WHEN r.kind = 'conference' THEN CASE WHEN m.side = 'agency' THEN (SELECT s.name FROM public.sub_accounts s WHERE s.id = r.sub_account_id)
        ELSE (SELECT app.comm_person_name(CASE WHEN c.direction = 'to_agency' THEN c.caller_user_id ELSE c.callee_user_id END) FROM public.comm_calls c WHERE c.id = r.call_id) END END)
      ORDER BY m.invited_at DESC)
    FROM public.comm_call_room_members m JOIN public.comm_call_rooms r ON r.id = m.room_id AND r.ended_at IS NULL
    WHERE m.user_id = v_uid AND m.state = 'ringing' AND app.comm_room_can_read(r.id)), '[]'::jsonb);
END; $$;
--> statement-breakpoint
-- Picks up a ring from this page. Returns the room.
CREATE FUNCTION app.comm_room_accept(p_invite uuid, p_session uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  m record;
BEGIN
  SELECT * INTO m FROM public.comm_call_room_members WHERE id = p_invite AND user_id = v_uid;
  IF NOT FOUND THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  PERFORM 1 FROM public.comm_call_rooms r WHERE r.id = m.room_id FOR NO KEY UPDATE;
  SELECT * INTO m FROM public.comm_call_room_members WHERE id = p_invite AND user_id = v_uid;
  IF m.state IS DISTINCT FROM 'ringing' OR m.invited_at < now() - interval '60 seconds' THEN RAISE EXCEPTION 'this call has ended' USING ERRCODE = '22023'; END IF;
  IF NOT app.comm_room_can_read(m.room_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  PERFORM app.comm_room_enter(m.room_id, v_uid, m.side, p_session);
  RETURN m.room_id;
END; $$;
--> statement-breakpoint
-- Declines a ring (only while it rings). Returns its state, or null when it isn't theirs.
CREATE FUNCTION app.comm_room_decline(p_invite uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_room uuid;
  v_n int;
BEGIN
  SELECT m.room_id INTO v_room FROM public.comm_call_room_members m WHERE m.id = p_invite AND m.user_id = v_uid;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM 1 FROM public.comm_call_rooms r WHERE r.id = v_room FOR NO KEY UPDATE;
  UPDATE public.comm_call_room_members m SET state = 'declined', left_at = now() WHERE m.id = p_invite AND m.state = 'ringing';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n > 0 THEN PERFORM app.comm_room_settle(v_room); END IF;
  RETURN (SELECT m.state FROM public.comm_call_room_members m WHERE m.id = p_invite);
END; $$;
--> statement-breakpoint
-- A conference's first two people bring their page onto it (their 1:1 call told them there is one).
CREATE FUNCTION app.comm_room_join(p_room uuid, p_session uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_side text;
BEGIN
  SELECT m.side INTO v_side FROM public.comm_call_room_members m JOIN public.comm_call_rooms r ON r.id = m.room_id
  WHERE m.room_id = p_room AND m.user_id = v_uid AND m.state = 'joined' AND r.kind = 'conference';
  IF NOT FOUND OR NOT app.comm_room_can_read(p_room) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  PERFORM app.comm_room_enter(p_room, v_uid, v_side, p_session);
END; $$;
--> statement-breakpoint
-- Leaves from this page (a page whose call was taken over elsewhere changes nothing; no session: from anywhere). In a
-- conference, one of the first two hanging up also ends their 1:1 call.
CREATE FUNCTION app.comm_room_leave(p_room uuid, p_session uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_call uuid;
  v_n int;
BEGIN
  SELECT r.call_id INTO v_call FROM public.comm_call_room_members m JOIN public.comm_call_rooms r ON r.id = m.room_id
  WHERE m.room_id = p_room AND m.user_id = v_uid AND m.state = 'joined' AND (p_session IS NULL OR m.session IS NULL OR m.session = p_session);
  IF NOT FOUND THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM public.comm_calls c WHERE c.id = v_call AND c.status = 'accepted' AND v_uid IN (c.caller_user_id, c.callee_user_id)) THEN
    PERFORM app.comm_call_end(v_call, NULL, NULL); -- its trigger takes them off the conference
  END IF;
  PERFORM 1 FROM public.comm_call_rooms r WHERE r.id = p_room FOR NO KEY UPDATE;
  UPDATE public.comm_call_room_members m SET state = 'left', left_at = now() WHERE m.room_id = p_room AND m.user_id = v_uid AND m.state = 'joined';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n > 0 THEN PERFORM app.comm_room_settle(p_room); END IF;
END; $$;
--> statement-breakpoint
-- The room as this page sees it, with the messages waiting for it, and its sign of life. `p_ack` are messages it has
-- handled. {ended} when the person is no longer on it, {moved} when they took the call over on another page. A client
-- sees who is on the call; the agency's side also who is being rung, and who just didn't pick up.
CREATE FUNCTION app.comm_room_sync(p_room uuid, p_session uuid, p_muted boolean, p_ack bigint[] DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  r record;
  me record;
  b record;
  v_live boolean;
BEGIN
  IF v_uid IS NULL THEN RETURN NULL; END IF;
  PERFORM app.comm_room_expire(p_room);
  SELECT m.* INTO me FROM public.comm_call_room_members m WHERE m.room_id = p_room AND m.user_id = v_uid;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT x.* INTO r FROM public.comm_call_rooms x WHERE x.id = p_room;
  IF r.ended_at IS NOT NULL OR me.state <> 'joined' THEN
    RETURN jsonb_build_object('ended', true, 'answer', (SELECT m.state FROM public.comm_call_room_members m WHERE r.kind = 'direct' AND m.room_id = p_room AND m.user_id <> v_uid LIMIT 1));
  END IF;
  -- No longer on the team or the account: off the call.
  IF NOT app.comm_room_can_read(p_room) THEN
    PERFORM app.comm_room_leave(p_room, NULL);
    RETURN jsonb_build_object('ended', true);
  END IF;
  IF me.session IS DISTINCT FROM p_session THEN RETURN jsonb_build_object('moved', true); END IF;
  IF me.muted IS DISTINCT FROM coalesce(p_muted, false) OR me.last_seen_at IS NULL OR me.last_seen_at < now() - interval '15 seconds' THEN
    UPDATE public.comm_call_room_members m SET last_seen_at = now(), muted = coalesce(p_muted, false) WHERE m.id = me.id AND m.session = p_session;
    IF me.muted IS DISTINCT FROM coalesce(p_muted, false) THEN PERFORM app.comm_room_ping(p_room); END IF;
  END IF;
  IF cardinality(coalesce(p_ack, '{}')) > 0 THEN
    DELETE FROM public.comm_call_room_signals s WHERE s.room_id = p_room AND s.to_user = v_uid AND s.id = ANY (p_ack);
  END IF;
  SELECT c.caller_user_id AS a, c.callee_user_id AS b INTO b FROM public.comm_calls c WHERE c.id = r.call_id AND c.status = 'accepted';
  v_live := FOUND;
  RETURN jsonb_build_object('id', r.id, 'kind', r.kind, 'agency_id', r.agency_id, 'sub_account_id', r.sub_account_id, 'conversation_id', r.conversation_id,
    'call_id', r.call_id, 'call_live', v_live, 'started_at', r.created_at, 'side', me.side, 'joined_at', me.joined_at,
    'can_add', r.kind = 'conference' AND me.side = 'agency',
    'title', CASE r.kind WHEN 'huddle' THEN (SELECT CASE WHEN c.kind = 'internal_team' THEN 'Internal Team' ELSE coalesce(c.name, 'Group') END FROM public.comm_conversations c WHERE c.id = r.conversation_id)
      WHEN 'conference' THEN (SELECT s.name FROM public.sub_accounts s WHERE s.id = r.sub_account_id) END,
    'people', coalesce((SELECT jsonb_agg(jsonb_build_object('id', m.user_id, 'name', app.comm_person_name(m.user_id), 'side', m.side, 'state', m.state,
        'session', CASE WHEN m.state = 'joined' THEN m.session END, 'seq', m.join_seq, 'muted', CASE WHEN m.user_id = v_uid THEN coalesce(p_muted, false) ELSE m.muted END,
        -- These two talk over the 1:1 call's own connection.
        'on_call', v_live AND v_uid IN (b.a, b.b) AND m.user_id IN (b.a, b.b))
        ORDER BY m.state <> 'joined', m.join_seq, m.invited_at)
      FROM public.comm_call_room_members m WHERE m.room_id = p_room AND (m.state = 'joined'
        OR (me.side = 'agency' AND (m.state = 'ringing' OR (m.state IN ('declined', 'missed') AND m.left_at > now() - interval '8 seconds'))))), '[]'::jsonb),
    'signals', coalesce((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'from', s.from_user, 'session', s.from_session, 'payload', s.payload) ORDER BY s.id)
      FROM (SELECT * FROM public.comm_call_room_signals x WHERE x.room_id = p_room AND x.to_user = v_uid AND x.to_session = p_session ORDER BY x.id LIMIT 100) s), '[]'::jsonb));
END; $$;
--> statement-breakpoint
-- WebRTC messages from this page to other pages on the room: [{to, session, payload}]. Ones for a page that's gone are
-- dropped. At most 50 at a time, and 300 waiting between two people.
CREATE FUNCTION app.comm_room_signal(p_room uuid, p_session uuid, p_messages jsonb) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_to uuid[];
  v_n int;
BEGIN
  IF v_uid IS NULL OR NOT EXISTS (SELECT 1 FROM public.comm_call_room_members m JOIN public.comm_call_rooms r ON r.id = m.room_id AND r.ended_at IS NULL
      WHERE m.room_id = p_room AND m.user_id = v_uid AND m.state = 'joined' AND m.session = p_session) OR NOT app.comm_room_can_read(p_room) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_messages) IS DISTINCT FROM 'array' OR jsonb_array_length(p_messages) > 50 THEN RAISE EXCEPTION 'too many messages' USING ERRCODE = '22023'; END IF;
  WITH sent AS (
    INSERT INTO public.comm_call_room_signals (room_id, agency_id, sub_account_id, from_user, to_user, from_session, to_session, payload)
    SELECT p_room, m.agency_id, m.sub_account_id, v_uid, m.user_id, p_session, m.session, e.v->'payload'
    FROM jsonb_array_elements(p_messages) WITH ORDINALITY AS e(v, n)
    JOIN public.comm_call_room_members m ON m.room_id = p_room AND m.user_id::text = e.v->>'to' AND m.session::text = e.v->>'session' AND m.state = 'joined' AND m.user_id <> v_uid
    WHERE jsonb_typeof(e.v->'payload') = 'object' AND length((e.v->'payload')::text) <= 60000
      AND (SELECT count(*) FROM public.comm_call_room_signals s WHERE s.room_id = p_room AND s.from_user = v_uid AND s.to_user = m.user_id) < 300
    ORDER BY e.n
    RETURNING to_user)
  SELECT array_agg(DISTINCT to_user), count(*) INTO v_to, v_n FROM sent;
  IF v_n > 0 THEN PERFORM app.comm_room_ping(p_room, v_to); END IF;
  RETURN v_n;
END; $$;
--> statement-breakpoint
-- ── Existing functions, with rooms in mind ──
-- Busy also counts team calls, huddles and calls they were added to.
CREATE OR REPLACE FUNCTION app.comm_call_state(p_agency uuid, p_user uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN s.user_id IS NULL OR NOT s.enabled THEN 'disabled'
    WHEN s.status = 'offline' THEN 'offline'
    WHEN s.status = 'busy' THEN 'busy'
    WHEN NOT app.comm_call_in_hours(s.days, s.from_time, s.to_time, s.timezone) THEN 'after_hours'
    WHEN app.comm_person_on_call(p_user) THEN 'busy'
    ELSE 'online' END
  FROM (SELECT p_user AS uid) u
  LEFT JOIN public.comm_call_settings s ON s.agency_id = p_agency AND s.user_id = u.uid;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_call_client(p_sub_account uuid, p_callee uuid, p_offer text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_agency uuid;
  v_conv uuid;
  v_id uuid;
BEGIN
  IF v_uid IS NULL OR p_sub_account IS NULL OR p_callee IS NULL OR NOT app.can_access_sub_account(p_sub_account) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account AND deleted_at IS NULL;
  IF v_agency IS NULL OR NOT app.comm_team_on(p_sub_account) THEN RAISE EXCEPTION 'calls to clients are for the agency''s team' USING ERRCODE = '42501'; END IF;
  v_conv := app.comm_client_conversation(p_sub_account);
  IF NOT app.comm_can_read_conversation(v_conv) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p_callee = v_uid OR NOT EXISTS (
      SELECT 1 FROM public.memberships m WHERE m.user_id = p_callee AND m.sub_account_id = p_sub_account AND m.status = 'active')
    OR app.comm_team_member_on(p_sub_account, p_callee) THEN
    RAISE EXCEPTION 'that person isn''t on this client account' USING ERRCODE = '22023';
  END IF;
  IF length(coalesce(p_offer, '')) NOT BETWEEN 1 AND 20000 THEN RAISE EXCEPTION 'the call couldn''t start' USING ERRCODE = '22023'; END IF;
  PERFORM app.comm_call_expire(v_uid);
  PERFORM app.comm_call_expire(p_callee);
  IF EXISTS (SELECT 1 FROM public.comm_calls c WHERE c.caller_user_id = v_uid AND c.created_at > now() - interval '5 seconds') THEN
    RAISE EXCEPTION 'one moment, a call is already starting' USING ERRCODE = '22023';
  END IF;
  IF app.comm_person_on_call(p_callee) THEN
    RAISE EXCEPTION 'they''re on another call right now' USING ERRCODE = 'P0001', HINT = 'unavailable';
  END IF;
  WITH gone AS (
    UPDATE public.comm_calls c SET status = 'cancelled', ended_at = now(), ended_by = v_uid, end_reason = 'cancelled'
    WHERE c.caller_user_id = v_uid AND c.status = 'ringing' RETURNING c.id)
  DELETE FROM public.comm_call_signals s USING gone WHERE s.call_id = gone.id;
  INSERT INTO public.comm_calls (agency_id, sub_account_id, conversation_id, caller_user_id, callee_user_id, direction)
  VALUES (v_agency, p_sub_account, v_conv, v_uid, p_callee, 'to_client') RETURNING id INTO v_id;
  INSERT INTO public.comm_call_signals (call_id, agency_id, sub_account_id, offer_sdp) VALUES (v_id, v_agency, p_sub_account, p_offer);
  PERFORM app.comm_call_ping(v_id);
  RETURN v_id;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_call_back(p_callback uuid, p_offer text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  cb record;
  v_id uuid;
BEGIN
  SELECT * INTO cb FROM public.comm_callbacks WHERE id = p_callback;
  IF NOT FOUND OR v_uid IS NULL OR NOT app.comm_is_operator(cb.conversation_id) OR NOT app.comm_can_read_conversation(cb.conversation_id) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF cb.status IN ('done', 'cancelled') THEN RAISE EXCEPTION 'this callback is closed' USING ERRCODE = '22023'; END IF;
  IF cb.requested_by IS NULL OR cb.requested_by = v_uid OR NOT EXISTS (
    SELECT 1 FROM public.memberships m WHERE m.user_id = cb.requested_by AND m.sub_account_id = cb.sub_account_id AND m.status = 'active') THEN
    RAISE EXCEPTION 'the person who asked is no longer on this account' USING ERRCODE = '22023';
  END IF;
  IF length(coalesce(p_offer, '')) NOT BETWEEN 1 AND 20000 THEN RAISE EXCEPTION 'the call couldn''t start' USING ERRCODE = '22023'; END IF;
  PERFORM app.comm_call_expire(v_uid);
  PERFORM app.comm_call_expire(cb.requested_by);
  IF EXISTS (SELECT 1 FROM public.comm_calls c WHERE c.caller_user_id = v_uid AND c.created_at > now() - interval '5 seconds') THEN
    RAISE EXCEPTION 'one moment, a call is already starting' USING ERRCODE = '22023';
  END IF;
  IF app.comm_person_on_call(cb.requested_by) THEN
    RAISE EXCEPTION 'they''re on another call right now' USING ERRCODE = 'P0001', HINT = 'unavailable';
  END IF;
  WITH gone AS (
    UPDATE public.comm_calls c SET status = 'cancelled', ended_at = now(), ended_by = v_uid
    WHERE c.caller_user_id = v_uid AND c.status = 'ringing' RETURNING c.id)
  DELETE FROM public.comm_call_signals s USING gone WHERE s.call_id = gone.id;
  INSERT INTO public.comm_calls (agency_id, sub_account_id, conversation_id, caller_user_id, callee_user_id, direction, callback_id)
  VALUES (cb.agency_id, cb.sub_account_id, cb.conversation_id, v_uid, cb.requested_by, 'to_client', cb.id) RETURNING id INTO v_id;
  INSERT INTO public.comm_call_signals (call_id, agency_id, sub_account_id, offer_sdp) VALUES (v_id, cb.agency_id, cb.sub_account_id, p_offer);
  PERFORM app.comm_call_ping(v_id);
  RETURN v_id;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_call_get(p_call uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  c record;
  v_caller boolean;
BEGIN
  IF v_uid IS NULL THEN RETURN NULL; END IF;
  PERFORM app.comm_call_expire(v_uid);
  SELECT x.*, sg.offer_sdp, sg.answer_sdp, sg.caller_candidates, sg.callee_candidates, sg.restart_seq, sg.restart_offer, sg.restart_answer,
    s.name AS client_name INTO c
  FROM public.comm_calls x
  JOIN public.sub_accounts s ON s.id = x.sub_account_id
  LEFT JOIN public.comm_call_signals sg ON sg.call_id = x.id
  WHERE x.id = p_call AND (x.caller_user_id = v_uid OR x.callee_user_id = v_uid);
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_caller := c.caller_user_id = v_uid;
  RETURN jsonb_build_object(
    'id', c.id, 'agency_id', c.agency_id, 'sub_account_id', c.sub_account_id, 'conversation_id', c.conversation_id,
    'direction', c.direction, 'status', c.status, 'role', CASE WHEN v_caller THEN 'caller' ELSE 'callee' END,
    'caller', jsonb_build_object('id', c.caller_user_id, 'name', app.comm_person_name(c.caller_user_id)),
    'callee', jsonb_build_object('id', c.callee_user_id, 'name', app.comm_person_name(c.callee_user_id)),
    'client_name', c.client_name, 'callback_id', c.callback_id,
    'created_at', c.created_at, 'answered_at', c.answered_at, 'ended_at', c.ended_at,
    'end_reason', c.end_reason, 'relayed', c.relayed,
    -- The conference it has grown into, while that's on.
    'room_id', (SELECT r.id FROM public.comm_call_rooms r WHERE r.call_id = c.id AND r.ended_at IS NULL),
    -- Each side reads only the other's description: the callee the offer, the caller the answer.
    'offer', CASE WHEN NOT v_caller AND c.status = 'ringing' THEN c.offer_sdp END,
    'answer', CASE WHEN v_caller AND c.status = 'accepted' THEN c.answer_sdp END,
    -- ...and the other side's late candidates: the caller's to the callee while ringing or on the call, the callee's
    -- to the caller once answered.
    'candidates', CASE
      WHEN NOT v_caller AND c.status IN ('ringing', 'accepted') THEN coalesce(c.caller_candidates, '[]'::jsonb)
      WHEN v_caller AND c.status = 'accepted' THEN coalesce(c.callee_candidates, '[]'::jsonb)
      ELSE '[]'::jsonb END,
    'restart', CASE WHEN c.status = 'accepted' AND coalesce(c.restart_seq, 0) > 0 THEN jsonb_build_object(
      'seq', c.restart_seq,
      'offer', CASE WHEN NOT v_caller THEN c.restart_offer END,
      'answer', CASE WHEN v_caller THEN c.restart_answer END) END);
END; $$;
--> statement-breakpoint
-- ── Clients choose whom to call ──
-- The agency's people a client may call: "Client calls" on, and on this client's team. The Account Manager first.
CREATE FUNCTION app.comm_call_people(p_sub_account uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', x.user_id, 'name', x.name, 'manager', x.manager, 'state', x.state,
    'hours', jsonb_build_object('days', to_jsonb(x.days), 'from', x.from_time, 'to', x.to_time, 'timezone', x.timezone)) ORDER BY x.manager DESC, lower(x.name)), '[]'::jsonb)
  FROM (
    SELECT cs.*, app.comm_person_name(cs.user_id) AS name, cs.user_id IS NOT DISTINCT FROM app.comm_account_manager(p_sub_account) AS manager, app.comm_call_state(cs.agency_id, cs.user_id) AS state
    FROM public.sub_accounts s JOIN public.comm_call_settings cs ON cs.agency_id = s.agency_id AND cs.enabled
    WHERE s.id = p_sub_account AND app.comm_team_member_on(p_sub_account, cs.user_id)) x;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_call_availability(p_sub_account uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_agency uuid;
  v_am uuid;
  v_state text;
  s record;
  v_people jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL OR p_sub_account IS NULL OR NOT app.can_access_sub_account(p_sub_account) THEN RETURN NULL; END IF;
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account;
  -- Whom this person can call (the client's people only).
  IF NOT app.comm_team_on(p_sub_account) THEN v_people := app.comm_call_people(p_sub_account); END IF;
  v_am := app.comm_account_manager(p_sub_account);
  IF v_am IS NULL THEN
    RETURN jsonb_build_object('enabled', false, 'manager', NULL, 'state', 'disabled', 'can_call', false, 'people', v_people);
  END IF;
  PERFORM app.comm_call_expire(v_am);
  v_state := app.comm_call_state(v_agency, v_am);
  SELECT days, from_time, to_time, timezone INTO s FROM public.comm_call_settings WHERE agency_id = v_agency AND user_id = v_am;
  RETURN jsonb_build_object(
    'enabled', v_state <> 'disabled',
    'manager', jsonb_build_object('id', v_am, 'name', app.comm_person_name(v_am)),
    'state', v_state,
    -- Calls are for the client's people (the agency's own team sees the client's view, but doesn't call itself).
    'can_call', v_state <> 'disabled' AND v_am <> v_uid AND NOT app.comm_team_on(p_sub_account),
    'hours', CASE WHEN s.days IS NULL THEN NULL ELSE jsonb_build_object('days', to_jsonb(s.days), 'from', s.from_time, 'to', s.to_time, 'timezone', s.timezone) END,
    'people', v_people);
END; $$;
--> statement-breakpoint
-- A client calls one of them (no one picked: their Account Manager).
CREATE FUNCTION app.comm_call_start(p_sub_account uuid, p_offer text, p_callee uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_agency uuid;
  v_am uuid;
  v_conv uuid;
  v_id uuid;
BEGIN
  IF v_uid IS NULL OR p_sub_account IS NULL OR NOT app.can_access_sub_account(p_sub_account) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account;
  IF app.comm_team_on(p_sub_account) THEN RAISE EXCEPTION 'calls are for the client''s people' USING ERRCODE = '42501'; END IF;
  IF length(coalesce(p_offer, '')) NOT BETWEEN 1 AND 20000 THEN RAISE EXCEPTION 'the call couldn''t start' USING ERRCODE = '22023'; END IF;
  v_am := coalesce(p_callee, app.comm_account_manager(p_sub_account));
  -- Someone they picked must take client calls and be on this client's team: nobody else at the agency can be called.
  IF p_callee IS NOT NULL AND (NOT app.comm_team_member_on(p_sub_account, p_callee)
      OR NOT EXISTS (SELECT 1 FROM public.comm_call_settings cs WHERE cs.agency_id = v_agency AND cs.user_id = p_callee AND cs.enabled)) THEN
    RAISE EXCEPTION 'you can only call people who take client calls' USING ERRCODE = '42501';
  END IF;
  IF v_am IS NULL THEN RAISE EXCEPTION 'there''s no Account Manager to call yet' USING ERRCODE = '22023'; END IF;
  PERFORM app.comm_call_expire(v_am);
  PERFORM app.comm_call_expire(v_uid);
  IF EXISTS (SELECT 1 FROM public.comm_calls c WHERE c.caller_user_id = v_uid AND c.created_at > now() - interval '5 seconds') THEN
    RAISE EXCEPTION 'one moment, a call is already starting' USING ERRCODE = '22023';
  END IF;
  -- Your own earlier call that's still ringing stops (so it doesn't count as the manager being busy).
  WITH gone AS (
    UPDATE public.comm_calls c SET status = 'cancelled', ended_at = now(), ended_by = v_uid
    WHERE c.caller_user_id = v_uid AND c.status = 'ringing' RETURNING c.id)
  DELETE FROM public.comm_call_signals s USING gone WHERE s.call_id = gone.id;
  IF app.comm_call_state(v_agency, v_am) <> 'online' THEN
    RAISE EXCEPTION '%', CASE WHEN p_callee IS NULL THEN 'your Account Manager isn''t available right now' ELSE 'they aren''t available right now' END USING ERRCODE = 'P0001', HINT = 'unavailable';
  END IF;
  v_conv := app.comm_client_conversation(p_sub_account);
  INSERT INTO public.comm_calls (agency_id, sub_account_id, conversation_id, caller_user_id, callee_user_id, direction)
  VALUES (v_agency, p_sub_account, v_conv, v_uid, v_am, 'to_agency') RETURNING id INTO v_id;
  INSERT INTO public.comm_call_signals (call_id, agency_id, sub_account_id, offer_sdp) VALUES (v_id, v_agency, p_sub_account, p_offer);
  PERFORM app.comm_call_ping(v_id);
  RETURN v_id;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_call_start(p_sub_account uuid, p_offer text) RETURNS uuid
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.comm_call_start(p_sub_account, p_offer, NULL::uuid);
$$;
--> statement-breakpoint
-- ── Push ──
-- What a ring into a room says, on every push about it.
CREATE FUNCTION app.comm_room_ring_text(p_invite uuid, OUT title text, OUT body text, OUT link text, OUT tag text, OUT missed_title text, OUT missed_body text, OUT missed_link text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT left(x.who || CASE WHEN x.kind = 'direct' THEN ' is calling' ELSE ' is adding you to a call with ' || x.other END, 200),
    CASE WHEN x.kind = 'direct' THEN 'Tap to answer' ELSE 'Tap to join' END,
    x.href || CASE WHEN x.href LIKE '%?%' THEN '&' ELSE '?' END || 'call=' || p_invite, 'call-' || p_invite,
    left('Missed call from ' || x.who, 200), left(CASE WHEN x.kind = 'direct' THEN 'Tap to open the chat' ELSE 'On a call with ' || x.other || ' · Tap to open the chat' END, 300), x.href
  FROM (
    SELECT r.kind, app.comm_person_name(m.invited_by) AS who,
      CASE WHEN r.kind = 'conference' THEN coalesce(CASE WHEN m.side = 'agency' THEN (SELECT s.name FROM public.sub_accounts s WHERE s.id = r.sub_account_id)
        ELSE (SELECT app.comm_person_name(CASE WHEN c.direction = 'to_agency' THEN c.caller_user_id ELSE c.callee_user_id END) FROM public.comm_calls c WHERE c.id = r.call_id) END, 'a client') END AS other,
      CASE WHEN r.kind = 'direct' THEN '/agency/' || r.agency_id || '/chat?team=dm:' || m.invited_by
        WHEN m.side = 'agency' THEN '/agency/' || r.agency_id || '/chat?c=' || r.sub_account_id
        ELSE '/s/' || r.sub_account_id || '/team-chat' END AS href
    FROM public.comm_call_room_members m JOIN public.comm_call_rooms r ON r.id = m.room_id WHERE m.id = p_invite) x;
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
    IF r.id IS NULL THEN RETURN; END IF;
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
REVOKE ALL ON FUNCTION app.comm_room_member_visible(uuid, uuid, text), app.comm_person_on_call(uuid), app.comm_room_ping(uuid, uuid[]), app.comm_room_call_live(uuid), app.comm_room_settle(uuid), app.comm_room_expire(uuid),
  app.comm_room_enter(uuid, uuid, text, uuid), app.comm_call_room_follow(), app.comm_room_host(uuid, uuid), app.comm_call_people(uuid), app.comm_room_ring_text(uuid),
  app.comm_room_can_read(uuid), app.comm_room_start_direct(uuid, uuid, uuid), app.comm_room_huddle_join(uuid, uuid), app.comm_room_huddle(uuid), app.comm_room_invitees(uuid, uuid),
  app.comm_room_invite(uuid, uuid, uuid), app.comm_room_incoming(), app.comm_room_accept(uuid, uuid), app.comm_room_decline(uuid), app.comm_room_join(uuid, uuid), app.comm_room_leave(uuid, uuid),
  app.comm_room_sync(uuid, uuid, boolean, bigint[]), app.comm_room_signal(uuid, uuid, jsonb), app.comm_call_start(uuid, text, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.comm_room_member_visible(uuid, uuid, text), app.comm_room_can_read(uuid), app.comm_room_start_direct(uuid, uuid, uuid), app.comm_room_huddle_join(uuid, uuid), app.comm_room_huddle(uuid), app.comm_room_invitees(uuid, uuid),
  app.comm_room_invite(uuid, uuid, uuid), app.comm_room_incoming(), app.comm_room_accept(uuid, uuid), app.comm_room_decline(uuid), app.comm_room_join(uuid, uuid), app.comm_room_leave(uuid, uuid),
  app.comm_room_sync(uuid, uuid, boolean, bigint[]), app.comm_room_signal(uuid, uuid, jsonb), app.comm_call_start(uuid, text, uuid) TO authenticated;
