CREATE TABLE "device_push_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"push_provider" text NOT NULL,
	"token" text NOT NULL,
	"voip_token" text,
	"device_id" text,
	"app_version" text,
	"badge_count" integer DEFAULT 0 NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"last_sent_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"disabled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "device_push_tokens_token_unique" UNIQUE("token"),
	CONSTRAINT "device_push_tokens_provider_check" CHECK (("device_push_tokens"."platform" = 'ios' and "device_push_tokens"."push_provider" = 'apns') or ("device_push_tokens"."platform" = 'android' and "device_push_tokens"."push_provider" = 'fcm')),
	CONSTRAINT "device_push_tokens_token_check" CHECK (length("device_push_tokens"."token") between 32 and 2000),
	CONSTRAINT "device_push_tokens_voip_check" CHECK ("device_push_tokens"."voip_token" is null or ("device_push_tokens"."platform" = 'ios' and length("device_push_tokens"."voip_token") between 32 and 400)),
	CONSTRAINT "device_push_tokens_device_check" CHECK (("device_push_tokens"."device_id" is null or length("device_push_tokens"."device_id") <= 100) and ("device_push_tokens"."app_version" is null or length("device_push_tokens"."app_version") <= 40))
);
--> statement-breakpoint
ALTER TABLE "device_push_tokens" ADD CONSTRAINT "device_push_tokens_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "device_push_tokens_user_idx" ON "device_push_tokens" USING btree ("user_id") WHERE "device_push_tokens"."disabled_at" is null;--> statement-breakpoint
CREATE INDEX "device_push_tokens_device_idx" ON "device_push_tokens" USING btree ("device_id");
--> statement-breakpoint

-- The ASR CRM phone app's push addresses (docs/MOBILE-APP.md). Personal: each person sees and removes only their own.
-- Saving goes through app.device_push_register, so a phone that changes hands moves its token to the new person.
ALTER TABLE public.device_push_tokens ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY device_push_tokens_own ON public.device_push_tokens FOR ALL TO authenticated
  USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));
--> statement-breakpoint
REVOKE ALL ON public.device_push_tokens FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT, DELETE ON public.device_push_tokens TO authenticated;
--> statement-breakpoint

-- Saves this phone for the signed-in person, each time the app opens (up to 10 phones each; the longest unseen goes).
-- Turns a switched-off token back on and starts its badge at 0 again. Not while viewing as someone else.
CREATE FUNCTION app.device_push_register(p_platform text, p_token text, p_device_id text, p_app_version text, p_voip_token text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_me uuid := auth.uid();
  v_id uuid;
  v_token text := CASE WHEN p_platform = 'ios' THEN lower(p_token) ELSE p_token END;
  v_voip text := CASE WHEN p_platform = 'ios' THEN lower(nullif(p_voip_token, '')) END;
  v_device text := left(nullif(btrim(p_device_id), ''), 100);
BEGIN
  IF v_me IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501'; END IF;
  IF app.impersonator_id() IS NOT NULL THEN RAISE EXCEPTION 'not while viewing as someone else' USING ERRCODE = '42501'; END IF;
  IF p_platform IS NULL OR p_platform NOT IN ('ios', 'android') THEN RAISE EXCEPTION 'unknown platform' USING ERRCODE = '22023'; END IF;
  IF NOT coalesce(CASE p_platform WHEN 'ios' THEN v_token ~ '^[0-9a-f]+$' AND length(v_token) BETWEEN 64 AND 400
      ELSE v_token ~ '^[A-Za-z0-9_:.-]+$' AND length(v_token) BETWEEN 32 AND 2000 END, false)
    OR (v_voip IS NOT NULL AND NOT (v_voip ~ '^[0-9a-f]+$' AND length(v_voip) BETWEEN 64 AND 400)) THEN
    RAISE EXCEPTION 'bad push token' USING ERRCODE = '22023';
  END IF;
  -- The phone's older token (its own only: a device id is just a name the app sends).
  DELETE FROM public.device_push_tokens WHERE user_id = v_me AND device_id = v_device AND platform = p_platform AND token <> v_token;
  INSERT INTO public.device_push_tokens AS d (user_id, platform, push_provider, token, voip_token, device_id, app_version)
  VALUES (v_me, p_platform, CASE p_platform WHEN 'ios' THEN 'apns' ELSE 'fcm' END, v_token, v_voip, v_device, left(nullif(btrim(p_app_version), ''), 40))
  ON CONFLICT (token) DO UPDATE SET user_id = v_me, platform = EXCLUDED.platform, push_provider = EXCLUDED.push_provider,
    voip_token = CASE WHEN d.user_id = v_me THEN coalesce(EXCLUDED.voip_token, d.voip_token) ELSE EXCLUDED.voip_token END,
    device_id = EXCLUDED.device_id, app_version = EXCLUDED.app_version, badge_count = 0, failures = 0, disabled_at = NULL, last_seen_at = now(),
    last_sent_at = CASE WHEN d.user_id = v_me THEN d.last_sent_at END,
    created_at = CASE WHEN d.user_id = v_me THEN d.created_at ELSE now() END
  RETURNING d.id INTO v_id;
  DELETE FROM public.device_push_tokens WHERE id IN (
    SELECT id FROM public.device_push_tokens WHERE user_id = v_me ORDER BY (id = v_id) DESC, last_seen_at DESC OFFSET 10);
  RETURN v_id;
END; $$;
--> statement-breakpoint

-- Everywhere a person's push goes: browsers and installed web apps, and phones with the ASR CRM app. Null when nowhere.
CREATE FUNCTION app.push_targets(p_user uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT jsonb_agg(x.target) FROM (
    SELECT jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth) AS target
    FROM public.push_subscriptions s WHERE s.user_id = p_user
    UNION ALL
    SELECT jsonb_build_object('native', true, 'id', d.id, 'platform', d.platform, 'provider', d.push_provider, 'token', d.token, 'badge', d.badge_count)
    FROM public.device_push_tokens d WHERE d.user_id = p_user AND d.disabled_at IS NULL) x;
$$;
--> statement-breakpoint
CREATE FUNCTION app.has_push_target(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.push_subscriptions s WHERE s.user_id = p_user)
    OR EXISTS (SELECT 1 FROM public.device_push_tokens d WHERE d.user_id = p_user AND d.disabled_at IS NULL);
$$;
--> statement-breakpoint

-- After each send to a phone (withService): a token Apple or Google says is gone is turned off, and so are ten failures
-- in a row. `p_counts` is a notification that counts on the app's badge. Tokens off for 90 days are removed.
CREATE FUNCTION app.native_push_sent(p_id uuid, p_ok boolean, p_gone boolean, p_counts boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_ok THEN
    UPDATE public.device_push_tokens SET last_sent_at = now(), failures = 0, badge_count = badge_count + CASE WHEN p_counts THEN 1 ELSE 0 END WHERE id = p_id;
  ELSE
    UPDATE public.device_push_tokens SET failures = failures + 1,
      disabled_at = CASE WHEN p_gone OR failures >= 9 THEN coalesce(disabled_at, now()) ELSE disabled_at END WHERE id = p_id;
    IF p_gone THEN DELETE FROM public.device_push_tokens WHERE disabled_at < now() - interval '90 days'; END IF;
  END IF;
END; $$;
--> statement-breakpoint

-- The senders below are as they were (0861, 1477, 1467), but they also reach phones with the app: each read of
-- push_subscriptions is now app.push_targets / app.has_push_target.
CREATE OR REPLACE FUNCTION app.push_due(p_limit int)
RETURNS TABLE (kind text, user_id uuid, title text, body text, link text, tag text, subs jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_from timestamptz;
  -- A few seconds behind, so a message whose transaction commits just after this run isn't skipped.
  v_to timestamptz := now() - interval '5 seconds';
  v_limit int := greatest(1, least(coalesce(p_limit, 100), 500));
BEGIN
  RETURN QUERY
  WITH claimed AS (
    UPDATE public.team_notifications n SET pushed_at = now()
    WHERE n.id IN (
      SELECT x.id FROM public.team_notifications x
      WHERE x.pushed_at IS NULL AND x.created_at > now() - interval '1 hour'
      ORDER BY x.created_at
      LIMIT v_limit
      FOR UPDATE SKIP LOCKED)
    RETURNING n.*)
  SELECT 'alert'::text, c.user_id, c.title, c.body, c.link, ('alert-' || c.id)::text,
    app.push_targets(c.user_id)
  FROM claimed c
  WHERE app.has_push_target(c.user_id);

  -- Old alerts nobody will be pushed (no device then) leave the partial index.
  UPDATE public.team_notifications SET pushed_at = now() WHERE pushed_at IS NULL AND created_at <= now() - interval '1 hour';

  SELECT st.messages_until INTO v_from FROM public.push_state st WHERE st.id = 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;  -- another run is reading messages
  v_from := greatest(v_from, v_to - interval '10 minutes');
  UPDATE public.push_state SET messages_until = v_to WHERE id = 1;

  RETURN QUERY
  WITH fresh AS (
    SELECT m.id, m.sub_account_id, m.agency_id, m.conversation_id, m.channel, m.subject, m.body, m.created_at, cv.assigned_user_id AS u, cv.contact_id
    FROM public.messages m
    JOIN public.conversations cv ON cv.id = m.conversation_id
    WHERE m.direction = 'inbound' AND m.created_at > v_from AND m.created_at <= v_to AND cv.assigned_user_id IS NOT NULL
      AND app.has_push_target(cv.assigned_user_id)
  ), latest AS (
    SELECT DISTINCT ON (f.u, f.conversation_id) f.*, count(*) OVER (PARTITION BY f.u, f.conversation_id) AS n
    FROM fresh f
    ORDER BY f.u, f.conversation_id, f.created_at DESC
  )
  SELECT 'message'::text, l.u,
    left(coalesce(nullif(trim(concat_ws(' ', ct.first_name, ct.last_name)), ''), ct.email, ct.phone, 'A contact')
      || CASE l.channel WHEN 'whatsapp' THEN ' · WhatsApp' WHEN 'whatsapp_qr' THEN ' · WhatsApp' WHEN 'email' THEN ' · Email'
           WHEN 'chat' THEN ' · Chat' WHEN 'facebook' THEN ' · Facebook' WHEN 'instagram' THEN ' · Instagram' ELSE '' END, 200),
    left(CASE WHEN l.n > 1 THEN l.n || ' new messages. Latest: ' ELSE '' END
      || coalesce(nullif(trim(CASE WHEN l.channel = 'email' THEN coalesce(nullif(l.subject, ''), l.body) ELSE l.body END), ''), 'Sent a file'), 300),
    '/s/' || l.sub_account_id || '/conversations?c=' || l.conversation_id,
    'conv-' || l.conversation_id,
    app.push_targets(l.u)
  FROM latest l
  JOIN public.contacts ct ON ct.id = l.contact_id
  WHERE EXISTS (
    SELECT 1 FROM public.memberships mm
    WHERE mm.user_id = l.u AND mm.agency_id = l.agency_id AND mm.status = 'active'
      AND (mm.sub_account_id IS NULL OR mm.sub_account_id = l.sub_account_id)
      AND app.membership_grants(mm.id, 'conversations.view'))
  LIMIT v_limit;
END; $$;
--> statement-breakpoint

-- Also: messages in an "Announcements" topic say so (kind 'announcement'), for the phone's Announcements channel.
CREATE OR REPLACE FUNCTION app.comm_push_rows(p_ids uuid[]) RETURNS TABLE (kind text, user_id uuid, title text, body text, link text, tag text, topic_id uuid, subs jsonb)
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
#variable_conflict use_column
BEGIN
  IF p_ids IS NULL OR cardinality(p_ids) = 0 THEN RETURN; END IF;
  RETURN QUERY
  WITH msgs AS (
    SELECT m.*, c.kind AS ckind, c.name AS cname, c.sub_account_id AS csub, t.name AS tname, t.is_default AS tdefault,
      (SELECT s.name FROM public.sub_accounts s WHERE s.id = c.sub_account_id) AS client_name,
      app.comm_person_name(m.author_user_id) AS author_name,
      EXISTS (SELECT 1 FROM public.comm_attachments a WHERE a.message_id = m.id) AS has_files
    FROM public.comm_messages m
    JOIN public.comm_conversations c ON c.id = m.conversation_id
    JOIN public.comm_topics t ON t.id = m.topic_id
    WHERE m.id = ANY (p_ids) AND m.deleted_at IS NULL AND m.kind = 'user'),
  rcpt AS (
    SELECT m.id AS mid, p.user_id AS uid, p.side
    FROM msgs m CROSS JOIN LATERAL app.comm_participant_ids(m.conversation_id) p
    WHERE p.user_id IS DISTINCT FROM m.author_user_id
      AND (m.parent_id IS NULL OR m.also_in_topic OR p.user_id = ANY (m.mentions)
        OR EXISTS (SELECT 1 FROM public.comm_messages r WHERE (r.id = m.parent_id OR r.parent_id = m.parent_id) AND r.author_user_id = p.user_id))
      AND (p.user_id = ANY (m.mentions) OR NOT EXISTS (
        SELECT 1 FROM public.comm_conversation_members g WHERE g.conversation_id = m.conversation_id AND g.user_id = p.user_id AND g.muted))
      AND app.has_push_target(p.user_id))
  SELECT CASE WHEN m.tname ~* '^announcements?$' THEN 'announcement' ELSE 'comm' END, r.uid,
    left(CASE m.ckind
      WHEN 'client' THEN coalesce(m.client_name, 'Client') || ' · #' || m.tname
      WHEN 'internal_team' THEN 'Internal Team' || CASE WHEN m.tdefault THEN '' ELSE ' · #' || m.tname END
      WHEN 'internal_group' THEN coalesce(m.cname, 'Group') || CASE WHEN m.tdefault THEN '' ELSE ' · #' || m.tname END
      WHEN 'client_dm' THEN m.author_name || CASE WHEN r.side = 'agency' THEN ' · ' || coalesce(m.client_name, 'Client') ELSE '' END
      ELSE m.author_name END, 200),
    left(CASE WHEN m.ckind IN ('dm', 'client_dm') THEN '' ELSE m.author_name || ': ' END
      || CASE WHEN m.body = '' AND m.has_files THEN 'Sent a file' ELSE left(regexp_replace(m.body, '\s+', ' ', 'g'), 140) END, 300),
    CASE WHEN r.side = 'client' AND m.ckind = 'client_dm' THEN '/s/' || m.csub || '/team-chat?dm=' || m.author_user_id
      WHEN r.side = 'client' THEN '/s/' || m.csub || '/team-chat?topic=' || m.topic_id
      ELSE '/agency/' || m.agency_id || '/chat?' || CASE m.ckind
        WHEN 'client' THEN 'c=' || m.csub
        WHEN 'client_dm' THEN 'c=' || m.csub || '&dm=' || m.author_user_id
        WHEN 'internal_team' THEN 'team=internal'
        WHEN 'internal_group' THEN 'team=group:' || m.conversation_id
        ELSE 'team=dm:' || m.author_user_id END || '&topic=' || m.topic_id END
      || CASE WHEN m.parent_id IS NOT NULL THEN '&thread=' || m.parent_id ELSE '' END,
    'comm-' || m.conversation_id,
    m.topic_id,
    app.push_targets(r.uid)
  FROM rcpt r JOIN msgs m ON m.id = r.mid;
END; $$;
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
  IF r.id IS NULL THEN RETURN; END IF;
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

-- App review sign-in (docs/MOBILE-APP.md "Reviewer sign-in"): the fixed code may only open an ordinary client-account
-- login, never ASR's staff or anyone on an agency's team.
CREATE FUNCTION app.app_review_account_ok(p_email text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM auth.users u WHERE lower(u.email) = lower(btrim(p_email))
      AND NOT EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = u.id)
      AND EXISTS (SELECT 1 FROM public.memberships m WHERE m.user_id = u.id AND m.status = 'active' AND m.sub_account_id IS NOT NULL)
      AND NOT EXISTS (
        SELECT 1 FROM public.memberships m JOIN public.roles r ON r.id = m.role_id
        WHERE m.user_id = u.id AND m.status = 'active' AND (m.sub_account_id IS NULL OR r.level = 'agency')));
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.device_push_register(text, text, text, text, text), app.push_targets(uuid), app.has_push_target(uuid),
  app.native_push_sent(uuid, boolean, boolean, boolean), app.app_review_account_ok(text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.device_push_register(text, text, text, text, text) TO authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.native_push_sent(uuid, boolean, boolean, boolean), app.app_review_account_ok(text) TO app_service;
