CREATE TABLE "voice_agent_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid,
	"user_id" uuid,
	"direction" text NOT NULL,
	"status" text DEFAULT 'starting' NOT NULL,
	"purpose" text DEFAULT '' NOT NULL,
	"requested_by" uuid,
	"alerted_at" timestamp with time zone,
	"provider" text,
	"model" text,
	"key_source" text,
	"provider_ref" text,
	"max_seconds" integer DEFAULT 1200 NOT NULL,
	"answered_at" timestamp with time zone,
	"last_beat_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"end_reason" text,
	"duration_s" integer DEFAULT 0 NOT NULL,
	"session" jsonb,
	"lines" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"summary_status" text DEFAULT 'none' NOT NULL,
	"summary_error" text,
	"summary" text DEFAULT '' NOT NULL,
	"action_items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"decisions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_run_at" timestamp with time zone,
	"claim" uuid,
	"claimed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "voice_agent_calls_direction_check" CHECK ("voice_agent_calls"."direction" in ('inbound', 'outbound', 'test') and ("voice_agent_calls"."direction" = 'test') = ("voice_agent_calls"."sub_account_id" is null)),
	CONSTRAINT "voice_agent_calls_status_check" CHECK ("voice_agent_calls"."status" in ('starting', 'ringing', 'active', 'ended', 'missed', 'declined', 'failed')),
	CONSTRAINT "voice_agent_calls_summary_check" CHECK ("voice_agent_calls"."summary_status" in ('none', 'pending', 'processing', 'ready', 'failed')),
	CONSTRAINT "voice_agent_calls_lengths_check" CHECK (char_length("voice_agent_calls"."purpose") <= 2000 and jsonb_typeof("voice_agent_calls"."lines") = 'object' and "voice_agent_calls"."duration_s" >= 0)
);
--> statement-breakpoint
ALTER TABLE "comm_call_recordings" ADD COLUMN "voice_call_id" uuid;--> statement-breakpoint
ALTER TABLE "ai_voice_keys" ADD COLUMN "mind" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_voice_keys" ADD COLUMN "mind_model" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "voice_agent_calls" ADD CONSTRAINT "voice_agent_calls_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_agent_calls" ADD CONSTRAINT "voice_agent_calls_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_agent_calls" ADD CONSTRAINT "voice_agent_calls_requested_by_profiles_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_agent_calls" ADD CONSTRAINT "voice_agent_calls_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "voice_agent_calls_agency_idx" ON "voice_agent_calls" USING btree ("agency_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "voice_agent_calls_sub_account_idx" ON "voice_agent_calls" USING btree ("sub_account_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "voice_agent_calls_user_idx" ON "voice_agent_calls" USING btree ("user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "voice_agent_calls_live_idx" ON "voice_agent_calls" USING btree ("created_at") WHERE status in ('starting', 'ringing', 'active');--> statement-breakpoint
CREATE INDEX "voice_agent_calls_due_idx" ON "voice_agent_calls" USING btree ("next_run_at") WHERE summary_status in ('pending', 'processing');--> statement-breakpoint
ALTER TABLE "comm_call_recordings" ADD CONSTRAINT "comm_call_recordings_voice_call_id_voice_agent_calls_id_fk" FOREIGN KEY ("voice_call_id") REFERENCES "public"."voice_agent_calls"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "comm_call_recordings_voice_call_key" ON "comm_call_recordings" USING btree ("voice_call_id");--> statement-breakpoint
-- ── Calls with the voice Account Manager (docs/VOICE-AGENT.md) ──
ALTER TABLE public.voice_agent_calls ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.voice_agent_calls FROM anon, public;
--> statement-breakpoint
-- Everything but what the agent was told (session): that has the client's own details in it.
REVOKE ALL ON public.voice_agent_calls FROM authenticated;
--> statement-breakpoint
GRANT SELECT (id, agency_id, sub_account_id, user_id, direction, status, purpose, requested_by, alerted_at, provider, model, key_source, provider_ref, max_seconds, answered_at, last_beat_at, ended_at, end_reason, duration_s, lines, summary_status, summary_error, summary, action_items, decisions, attempts, next_run_at, claim, claimed_at, created_at, updated_at) ON public.voice_agent_calls TO authenticated;
--> statement-breakpoint
-- The agency's team on that client; test calls the people who train it. The client's people get nothing here.
CREATE POLICY voice_agent_calls_select ON public.voice_agent_calls FOR SELECT TO authenticated
USING (CASE WHEN sub_account_id IS NULL THEN app.ai_agent_can_set(agency_id) ELSE app.comm_team_on(sub_account_id) END);
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.voice_agent_calls FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OF status OR DELETE ON public.voice_agent_calls FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
-- Seconds a client account used this month (a call that's on counts so far).
CREATE FUNCTION app.voice_month_seconds(p_sub uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(sum(CASE WHEN c.status = 'active' THEN extract(epoch FROM now() - c.answered_at)::int ELSE c.duration_s END), 0)::int
  FROM public.voice_agent_calls c WHERE c.sub_account_id = p_sub AND c.created_at >= date_trunc('month', now());
$$;
--> statement-breakpoint
-- What a client's person sees in the call list: the name, photo and notice the agency set. Null when it can't be called.
CREATE FUNCTION app.voice_agent_card(p_sub uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('name', coalesce(nullif(b.display_name, ''), 'Account Manager'), 'avatar', coalesce(b.avatar_url, ''), 'notice', coalesce(b.call_notice, ''))
  FROM public.sub_accounts s LEFT JOIN public.ai_brains b ON b.agency_id = s.agency_id AND b.sub_account_id IS NULL
  WHERE s.id = p_sub AND app.can_access_sub_account(p_sub) AND NOT app.comm_team_on(p_sub) AND NOT app.comm_workspace(p_sub) AND NOT app.comm_agency_chat_off(p_sub)
    AND app.ai_agent_on(p_sub, 'voice')
    AND EXISTS (SELECT 1 FROM public.ai_voice_keys k WHERE k.agency_id = s.agency_id AND k.in_use AND (k.sub_account_id IS NULL OR k.sub_account_id = p_sub))
    AND (b.monthly_minutes IS NULL OR app.voice_month_seconds(p_sub) < b.monthly_minutes * 60);
$$;
--> statement-breakpoint
-- Ends a call: its time from the server's own clock, its line in the client's # General, and its summary next.
CREATE FUNCTION app.voice_call_close(p_id uuid, p_status text, p_reason text, p_at timestamptz) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c public.voice_agent_calls;
  v_conv uuid;
  v_topic uuid;
  v_name text;
  v_s integer;
BEGIN
  SELECT * INTO c FROM public.voice_agent_calls WHERE id = p_id AND status IN ('starting', 'ringing', 'active') FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  v_s := CASE WHEN c.answered_at IS NULL THEN 0 ELSE greatest(0, least(extract(epoch FROM p_at - c.answered_at)::int, c.max_seconds + 60)) END;
  UPDATE public.voice_agent_calls SET status = p_status, end_reason = left(p_reason, 60), ended_at = p_at, duration_s = v_s, session = NULL,
    summary_status = CASE WHEN c.sub_account_id IS NOT NULL AND c.lines <> '{}'::jsonb THEN 'pending' ELSE 'none' END,
    -- The last words may still be on their way.
    next_run_at = now() + interval '5 seconds'
  WHERE id = p_id;
  -- A client's call that never started leaves no line.
  IF c.sub_account_id IS NULL OR c.user_id IS NULL OR (c.answered_at IS NULL AND c.direction = 'inbound') THEN RETURN; END IF;
  v_conv := app.comm_client_conversation(c.sub_account_id);
  SELECT t.id INTO v_topic FROM public.comm_topics t WHERE t.conversation_id = v_conv AND t.is_default;
  IF v_topic IS NULL THEN RETURN; END IF;
  SELECT coalesce(nullif(b.display_name, ''), 'Account Manager') INTO v_name FROM public.ai_brains b WHERE b.agency_id = c.agency_id AND b.sub_account_id IS NULL;
  v_name := coalesce(v_name, 'Account Manager');
  INSERT INTO public.comm_messages (conversation_id, topic_id, agency_id, sub_account_id, author_user_id, kind, body, system_event)
  VALUES (v_conv, v_topic, c.agency_id, c.sub_account_id, NULL, 'system', '',
    jsonb_build_object('type', 'call', 'call_id', c.id, 'agent', true, 'status', CASE WHEN c.answered_at IS NOT NULL THEN 'ended' ELSE p_status END, 'end_reason', p_reason)
    || CASE WHEN c.direction = 'outbound'
      THEN jsonb_build_object('direction', 'to_client', 'caller', c.id, 'caller_name', v_name, 'callee', c.user_id, 'callee_name', app.comm_person_name(c.user_id))
      ELSE jsonb_build_object('direction', 'to_agency', 'caller', c.user_id, 'caller_name', app.comm_person_name(c.user_id), 'callee', c.id, 'callee_name', v_name) END
    || jsonb_build_object('duration_s', CASE WHEN c.answered_at IS NOT NULL THEN v_s END));
  PERFORM app.comm_ping(v_conv, v_topic);
END; $$;
--> statement-breakpoint
-- A call starts as the person on it. p_sub null: a test, for the people who train it.
CREATE FUNCTION app.voice_call_start(p_agency uuid, p_sub uuid) RETURNS uuid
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
  IF EXISTS (SELECT 1 FROM public.voice_agent_calls c WHERE c.user_id = v_uid AND c.created_at > now() - interval '3 seconds') THEN
    RAISE EXCEPTION 'one moment, a call is already starting' USING ERRCODE = '22023';
  END IF;
  -- One at a time: starting another ends the one on another page.
  FOR v_old IN SELECT c.id FROM public.voice_agent_calls c WHERE c.user_id = v_uid AND c.status IN ('starting', 'active') LOOP
    PERFORM app.voice_call_close(v_old, 'ended', 'replaced', now());
  END LOOP;
  SELECT least(b.max_call_minutes * 60, CASE WHEN p_sub IS NULL OR b.monthly_minutes IS NULL THEN 3600 ELSE greatest(60, b.monthly_minutes * 60 - app.voice_month_seconds(p_sub)) END)
  INTO v_max FROM public.ai_brains b WHERE b.agency_id = v_agency AND b.sub_account_id IS NULL;
  INSERT INTO public.voice_agent_calls (agency_id, sub_account_id, user_id, direction, status, max_seconds)
  VALUES (v_agency, p_sub, v_uid, CASE WHEN p_sub IS NULL THEN 'test' ELSE 'inbound' END, 'starting', coalesce(v_max, 1200)) RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- The person's own call, while it may go on: what the server needs to open it and to run its tools.
CREATE FUNCTION app.voice_call_mine(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', c.id, 'agency_id', c.agency_id, 'sub_account_id', c.sub_account_id, 'direction', c.direction, 'status', c.status, 'purpose', c.purpose, 'max_seconds', c.max_seconds)
  FROM public.voice_agent_calls c WHERE c.id = p_id AND c.user_id = auth.uid() AND app.impersonator_id() IS NULL AND c.status IN ('starting', 'ringing', 'active')
    AND CASE WHEN c.sub_account_id IS NULL THEN app.ai_agent_can_set(c.agency_id) AND app.ai_agent_agency_on(c.agency_id, 'voice')
      ELSE app.can_access_sub_account(c.sub_account_id) AND app.ai_agent_on(c.sub_account_id, 'voice') END
    AND (c.answered_at IS NULL OR c.answered_at > now() - make_interval(secs => c.max_seconds + 60));
$$;
--> statement-breakpoint
-- The page says the call is still on, and hands in the words said since.
CREATE FUNCTION app.voice_call_beat(p_id uuid, p_lines jsonb) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c public.voice_agent_calls;
BEGIN
  SELECT * INTO c FROM public.voice_agent_calls WHERE id = p_id AND user_id = auth.uid() FOR UPDATE;
  IF NOT FOUND OR auth.uid() IS NULL THEN RETURN false; END IF;
  -- The last words may arrive just after the end.
  IF c.status NOT IN ('active') AND NOT (c.ended_at > now() - interval '1 minute' AND c.answered_at IS NOT NULL) THEN RETURN false; END IF;
  IF p_lines IS NOT NULL AND jsonb_typeof(p_lines) = 'object' AND pg_column_size(c.lines) + pg_column_size(p_lines) < 1500000 THEN
    UPDATE public.voice_agent_calls SET lines = lines || p_lines,
      summary_status = CASE WHEN status <> 'active' AND sub_account_id IS NOT NULL AND summary_status = 'none' AND p_lines <> '{}'::jsonb THEN 'pending' ELSE summary_status END WHERE id = p_id;
  END IF;
  IF c.status <> 'active' THEN RETURN false; END IF;
  IF app.voice_call_mine(p_id) IS NULL THEN
    PERFORM app.voice_call_close(p_id, 'ended', 'time_limit', now());
    RETURN false;
  END IF;
  UPDATE public.voice_agent_calls SET last_beat_at = now() WHERE id = p_id;
  RETURN true;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.voice_call_end(p_id uuid, p_reason text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c public.voice_agent_calls;
BEGIN
  SELECT * INTO c FROM public.voice_agent_calls WHERE id = p_id AND user_id = auth.uid();
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM app.voice_call_close(p_id, CASE WHEN c.status = 'ringing' THEN 'declined' WHEN c.answered_at IS NULL OR p_reason = 'failed' THEN 'failed' ELSE 'ended' END, coalesce(p_reason, 'hung_up'), now());
END; $$;
--> statement-breakpoint
-- ── For the server's own steps (app_service) ──
-- The provider answered: the call is on from here.
CREATE FUNCTION app.voice_call_open(p_id uuid, p_provider text, p_model text, p_source text, p_ref text, p_session jsonb) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.voice_agent_calls SET status = 'active', answered_at = now(), last_beat_at = now(), provider = p_provider, model = p_model, key_source = p_source, provider_ref = left(p_ref, 200), session = p_session
  WHERE id = p_id AND status IN ('starting', 'ringing');
  RETURN FOUND;
END; $$;
--> statement-breakpoint
-- ── Who thinks (docs/VOICE-AGENT.md "Mixed mode") ──
GRANT SELECT (mind, mind_model) ON public.ai_voice_keys TO authenticated;
--> statement-breakpoint
CREATE FUNCTION app.ai_voice_key_mind(p_agency uuid, p_sub uuid, p_provider text, p_mind text, p_model text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT coalesce(app.ai_voice_key_can_set(p_agency, p_sub), false) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF coalesce(p_mind, '') <> '' AND p_mind NOT IN ('anthropic', 'openai', 'xai', 'openrouter') THEN RAISE EXCEPTION 'pick one of your AI connections' USING ERRCODE = '22023'; END IF;
  UPDATE public.ai_voice_keys k SET mind = coalesce(p_mind, ''), mind_model = CASE WHEN coalesce(p_mind, '') = '' THEN '' ELSE left(coalesce(p_model, ''), 100) END
  WHERE k.agency_id = p_agency AND k.sub_account_id IS NOT DISTINCT FROM p_sub AND k.provider = p_provider;
END; $$;
--> statement-breakpoint
-- The voice key for a call, now with who thinks: the AI key of whoever owns the voice key (an account's may be its agency's, by the usual rule).
CREATE OR REPLACE FUNCTION app.ai_voice_key_for(p_agency uuid, p_sub uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', k.id, 'source', CASE WHEN k.sub_account_id IS NULL THEN 'agency' ELSE 'account' END, 'provider', k.provider, 'model', k.model, 'voice', k.voice, 'sealed', k.encrypted_key, 'ref', k.provider_ref,
    'mind', k.mind, 'mind_model', k.mind_model, 'mind_key', CASE WHEN k.mind = '' THEN NULL
      WHEN k.sub_account_id IS NULL THEN (SELECT jsonb_build_object('model', a.model, 'sealed', a.encrypted_key) FROM public.agency_ai_keys a WHERE a.agency_id = k.agency_id AND a.provider = k.mind LIMIT 1)
      ELSE (SELECT jsonb_build_object('model', r.model, 'sealed', r.encrypted_key) FROM app.ai_key_resolve(k.sub_account_id, k.mind) r LIMIT 1) END)
  FROM public.ai_voice_keys k WHERE k.agency_id = p_agency AND k.in_use AND (k.sub_account_id IS NULL OR k.sub_account_id = p_sub) ORDER BY k.sub_account_id IS NULL LIMIT 1;
$$;
--> statement-breakpoint
-- One saved voice key, in use or not: to list the voices of that account there.
CREATE FUNCTION app.ai_voice_key_sealed(p_agency uuid, p_sub uuid, p_provider text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT k.encrypted_key FROM public.ai_voice_keys k WHERE k.agency_id = p_agency AND k.sub_account_id IS NOT DISTINCT FROM p_sub AND k.provider = p_provider;
$$;
--> statement-breakpoint
-- One turn of a call that runs on our server: what it was told, and the keys. Only the live call of this person.
CREATE FUNCTION app.voice_turn_load(p_id uuid, p_user uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('session', c.session, 'direction', c.direction, 'provider', c.provider, 'key', app.ai_voice_key_for(c.agency_id, c.sub_account_id))
  FROM public.voice_agent_calls c WHERE c.id = p_id AND c.user_id = p_user AND c.status = 'active' AND c.session IS NOT NULL;
$$;
--> statement-breakpoint
-- What this person's earlier calls were about.
CREATE FUNCTION app.voice_call_history(p_sub uuid, p_user uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('at', x.created_at, 'summary', x.summary, 'action_items', x.action_items) ORDER BY x.created_at DESC), '[]'::jsonb)
  FROM (SELECT c.created_at, c.summary, c.action_items FROM public.voice_agent_calls c
    WHERE c.sub_account_id = p_sub AND c.user_id = p_user AND c.summary_status = 'ready' AND c.summary <> '' ORDER BY c.created_at DESC LIMIT 5) x;
$$;
--> statement-breakpoint
-- What the agency has billed this person for: invoices in its own workspace addressed to their email, and the account's plan.
CREATE FUNCTION app.voice_client_billing(p_sub uuid, p_user uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'invoices', coalesce((SELECT jsonb_agg(to_jsonb(x)) FROM (
      SELECT d.number, d.title, d.status, d.currency, d.total, d.paid_amount, d.issue_date, d.due_date FROM public.billing_documents d
      JOIN public.sub_accounts w ON w.id = d.sub_account_id AND w.kind = 'internal' AND w.agency_id = s.agency_id
      JOIN public.contacts c ON c.id = d.contact_id
      WHERE d.kind = 'invoice' AND d.sent_at IS NOT NULL AND lower(c.email) = (SELECT lower(p.email) FROM public.profiles p WHERE p.id = p_user)
      ORDER BY d.issue_date DESC NULLS LAST LIMIT 8) x), '[]'::jsonb),
    'plan', (SELECT pl.name FROM public.plans pl WHERE pl.id = s.plan_id))
  FROM public.sub_accounts s WHERE s.id = p_sub;
$$;
--> statement-breakpoint
-- Calls whose page went away end at their last beat; ones that never opened are dropped. Returns how many summaries are due.
CREATE FUNCTION app.voice_calls_settle() RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.id, c.status, c.last_beat_at, c.answered_at, c.max_seconds FROM public.voice_agent_calls c
    WHERE (c.status = 'active' AND c.last_beat_at < now() - interval '75 seconds') OR (c.status = 'starting' AND c.created_at < now() - interval '2 minutes') LIMIT 100 FOR UPDATE SKIP LOCKED
  LOOP
    PERFORM app.voice_call_close(r.id, CASE WHEN r.status = 'active' THEN 'ended' ELSE 'failed' END, CASE WHEN r.status = 'active' THEN 'lost' ELSE 'no_start' END, coalesce(r.last_beat_at, now()));
  END LOOP;
  RETURN (SELECT count(*)::int FROM public.voice_agent_calls c WHERE (c.summary_status = 'pending' AND c.next_run_at <= now()) OR (c.summary_status = 'processing' AND c.claimed_at < now() - interval '10 minutes'));
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.voice_summary_claim(p_claim uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c public.voice_agent_calls;
BEGIN
  UPDATE public.voice_agent_calls SET summary_status = 'failed', summary_error = 'The summary kept stopping.', claim = NULL
  WHERE summary_status = 'processing' AND claimed_at < now() - interval '10 minutes' AND attempts >= 5;
  SELECT x.* INTO c FROM public.voice_agent_calls x
  WHERE (x.summary_status = 'pending' AND x.next_run_at <= now()) OR (x.summary_status = 'processing' AND x.claimed_at < now() - interval '10 minutes')
  ORDER BY x.next_run_at LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF c.id IS NULL THEN RETURN NULL; END IF;
  UPDATE public.voice_agent_calls SET summary_status = 'processing', claim = p_claim, claimed_at = now(), attempts = attempts + 1 WHERE id = c.id;
  RETURN jsonb_build_object('id', c.id, 'lines', c.lines, 'person', app.comm_person_name(c.user_id), 'account', (SELECT s.name FROM public.sub_accounts s WHERE s.id = c.sub_account_id),
    'keys', coalesce((SELECT jsonb_agg(jsonb_build_object('provider', k.provider, 'model', k.model, 'key', k.encrypted_key) ORDER BY k.updated_at DESC) FROM public.agency_ai_keys k WHERE k.agency_id = c.agency_id), '[]'::jsonb));
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.voice_summary_done(p_id uuid, p_claim uuid, p_summary text, p_actions jsonb, p_decisions jsonb) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.voice_agent_calls SET summary_status = 'ready', summary_error = NULL, claim = NULL, next_run_at = NULL, summary = p_summary, action_items = coalesce(p_actions, '[]'::jsonb), decisions = coalesce(p_decisions, '[]'::jsonb)
  WHERE id = p_id AND claim = p_claim AND summary_status = 'processing';
  RETURN FOUND;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.voice_summary_failed(p_id uuid, p_claim uuid, p_error text, p_retry boolean) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.voice_agent_calls SET claim = NULL, summary_error = left(p_error, 300), summary_status = CASE WHEN p_retry AND attempts < 5 THEN 'pending' ELSE 'failed' END,
    next_run_at = now() + make_interval(mins => attempts * attempts) WHERE id = p_id AND claim = p_claim;
$$;
--> statement-breakpoint
-- ── Recording it ──
-- The client's own page records a call with the voice Account Manager; for everything else it's the agency's side.
CREATE FUNCTION app.comm_recording_maker_ok(p_sub uuid, p_voice uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN p_voice IS NULL THEN app.comm_team_on(p_sub) ELSE app.can_access_sub_account(p_sub) END;
$$;
--> statement-breakpoint
CREATE FUNCTION app.voice_recording_start(p_call uuid, p_session uuid, p_mime text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c public.voice_agent_calls;
  v_id uuid;
BEGIN
  SELECT * INTO c FROM public.voice_agent_calls WHERE id = p_call AND user_id = auth.uid() AND status = 'active' AND sub_account_id IS NOT NULL;
  IF NOT FOUND OR app.voice_call_mine(p_call) IS NULL THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p_session IS NULL OR p_mime IS NULL OR p_mime NOT IN ('audio/webm', 'audio/mp4', 'audio/ogg') THEN RAISE EXCEPTION 'this browser can''t record calls' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.comm_call_recordings (agency_id, sub_account_id, voice_call_id, recorder_user_id, session, auto, mime, participants)
  VALUES (c.agency_id, c.sub_account_id, c.id, auth.uid(), p_session, true, p_mime,
    jsonb_build_array(jsonb_build_object('id', auth.uid(), 'name', app.comm_person_name(auth.uid()), 'side', 'client'),
      jsonb_build_object('id', c.id, 'name', coalesce((SELECT nullif(b.display_name, '') FROM public.ai_brains b WHERE b.agency_id = c.agency_id AND b.sub_account_id IS NULL), 'Account Manager'), 'side', 'agency')))
  ON CONFLICT (voice_call_id) DO NOTHING RETURNING id INTO v_id;
  RETURN v_id;
END; $$;

--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_recording_open(p_id uuid, p_session uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT jsonb_build_object('sub', r.sub_account_id, 'mime', r.mime, 'parts', r.parts, 'stop', r.stop_reason IS NOT NULL)
  FROM public.comm_call_recordings r
  WHERE r.id = p_id AND r.status = 'recording' AND r.session = p_session AND r.recorder_user_id = auth.uid() AND app.comm_recording_maker_ok(r.sub_account_id, r.voice_call_id);
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_recording_part(p_id uuid, p_session uuid, p_part integer, p_bytes integer, p_duration_ms integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE r record;
BEGIN
  SELECT * INTO r FROM public.comm_call_recordings WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR r.session IS DISTINCT FROM p_session OR r.recorder_user_id IS DISTINCT FROM auth.uid() OR NOT app.comm_recording_maker_ok(r.sub_account_id, r.voice_call_id) THEN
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
END; $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_recording_can_upload(p_name text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT p_name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/p[0-9]{5}$' AND EXISTS (
    SELECT 1 FROM public.comm_call_recordings r WHERE r.id::text = split_part(p_name, '/', 2) AND r.sub_account_id::text = split_part(p_name, '/', 1)
      AND r.status = 'recording' AND r.recorder_user_id = auth.uid() AND app.comm_recording_maker_ok(r.sub_account_id, r.voice_call_id));
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_recording_claim(p_claim uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    'path', r.path,
    -- Its words were written down as they were said (docs/VOICE-AGENT.md).
    'live', (SELECT v.lines FROM public.voice_agent_calls v WHERE v.id = r.voice_call_id AND v.lines <> '{}'::jsonb), 'person', CASE WHEN r.voice_call_id IS NOT NULL THEN app.comm_person_name(r.recorder_user_id) END, 'agent', (SELECT p ->> 'name' FROM jsonb_array_elements(r.participants) p WHERE r.voice_call_id IS NOT NULL AND p ->> 'side' = 'agency' LIMIT 1), 'attempt', r.attempts + 1,
    'keys', coalesce((SELECT jsonb_object_agg(k.provider, k.encrypted_key) FROM public.agency_ai_keys k WHERE k.agency_id = r.agency_id AND k.provider IN ('xai', 'openai')), '{}'::jsonb));
END; $function$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.voice_month_seconds(uuid), app.voice_agent_card(uuid), app.voice_call_close(uuid, text, text, timestamptz), app.voice_call_start(uuid, uuid), app.voice_call_mine(uuid),
  app.voice_call_beat(uuid, jsonb), app.voice_call_end(uuid, text), app.voice_call_open(uuid, text, text, text, text, jsonb), app.voice_call_history(uuid, uuid), app.voice_client_billing(uuid, uuid), app.voice_calls_settle(),
  app.voice_summary_claim(uuid), app.voice_summary_done(uuid, uuid, text, jsonb, jsonb), app.voice_summary_failed(uuid, uuid, text, boolean), app.comm_recording_maker_ok(uuid, uuid),
  app.voice_recording_start(uuid, uuid, text), app.ai_voice_key_mind(uuid, uuid, text, text, text), app.ai_voice_key_sealed(uuid, uuid, text), app.voice_turn_load(uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.voice_agent_card(uuid), app.voice_call_start(uuid, uuid), app.voice_call_mine(uuid), app.voice_call_beat(uuid, jsonb), app.voice_call_end(uuid, text),
  app.voice_recording_start(uuid, uuid, text), app.ai_voice_key_mind(uuid, uuid, text, text, text), app.ai_voice_key_can_set(uuid, uuid) TO authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.voice_call_open(uuid, text, text, text, text, jsonb), app.voice_call_history(uuid, uuid), app.voice_client_billing(uuid, uuid), app.voice_calls_settle(), app.voice_summary_claim(uuid),
  app.voice_summary_done(uuid, uuid, text, jsonb, jsonb), app.voice_summary_failed(uuid, uuid, text, boolean),
  app.ai_voice_key_sealed(uuid, uuid, text), app.voice_turn_load(uuid, uuid) TO app_service;
