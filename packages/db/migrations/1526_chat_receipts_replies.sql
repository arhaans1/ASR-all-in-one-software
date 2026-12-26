-- Team Chat and the Client Hub (docs/COMM-HUB.md "Ticks and message info", "Quoted replies", "Online and last seen"):
-- * comm_messages.reply_to_id: the message an inline reply quotes (threads stay as they are);
-- * comm_read_marks: when each person's read marker passed new messages, for ticks and "Read at";
-- * emoji reactions in every chat, not only My team;
-- * three functions in `public` the browser calls directly on Supabase with the person's own session (comm_seen,
--   comm_read, comm_delivered). PostgREST exposes `public` only; everything they do is in `app`. Signed-in people only.
-- Additive: a column, a table, indexes, one NOT NULL dropped. The app running before this deploy keeps working.
CREATE TABLE "comm_read_marks" (
	"user_id" uuid NOT NULL,
	"topic_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"read_at" timestamp with time zone DEFAULT now() NOT NULL,
	"exact" boolean DEFAULT true NOT NULL,
	CONSTRAINT "comm_read_marks_topic_id_user_id_read_at_pk" PRIMARY KEY("topic_id","user_id","read_at")
);
--> statement-breakpoint
ALTER TABLE "comm_reactions" ALTER COLUMN "sub_account_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "comm_messages" ADD COLUMN "reply_to_id" uuid;--> statement-breakpoint
ALTER TABLE "comm_read_marks" ADD CONSTRAINT "comm_read_marks_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_read_marks" ADD CONSTRAINT "comm_read_marks_topic_id_comm_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."comm_topics"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_read_marks" ADD CONSTRAINT "comm_read_marks_conversation_id_comm_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."comm_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "comm_read_marks_user_idx" ON "comm_read_marks" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "comm_read_marks_conversation_idx" ON "comm_read_marks" USING btree ("conversation_id");--> statement-breakpoint
ALTER TABLE "comm_messages" ADD CONSTRAINT "comm_messages_reply_to_id_comm_messages_id_fk" FOREIGN KEY ("reply_to_id") REFERENCES "public"."comm_messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "comm_messages_reply_to_idx" ON "comm_messages" USING btree ("reply_to_id") WHERE "comm_messages"."reply_to_id" is not null;--> statement-breakpoint
CREATE INDEX "comm_messages_moved_idx" ON "comm_messages" USING btree ("topic_id","moved_at") WHERE "comm_messages"."moved_at" is not null;--> statement-breakpoint
CREATE INDEX "comm_reads_people_idx" ON "comm_reads" USING btree ("conversation_id","topic_id");
--> statement-breakpoint
-- The people in a chat, now with when they were last seen and since when they're in it.
CREATE OR REPLACE FUNCTION app.comm_people(p_conversation uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  c record;
  v_manager uuid;
  v_agency_name text;
  v_internal boolean;
BEGIN
  IF NOT app.comm_can_read_conversation(p_conversation) THEN RETURN '[]'::jsonb; END IF;
  SELECT * INTO c FROM public.comm_conversations WHERE id = p_conversation;
  v_internal := c.kind IN ('client', 'client_dm') AND app.comm_workspace(c.sub_account_id);
  SELECT a.name INTO v_agency_name FROM public.agencies a WHERE a.id = c.agency_id;
  IF c.kind IN ('client', 'client_dm') AND NOT v_internal THEN
    SELECT pr.operator_id INTO v_manager FROM public.projects pr
    WHERE pr.sub_account_id = c.sub_account_id AND pr.status <> 'archived' AND pr.operator_id IS NOT NULL ORDER BY pr.created_at DESC LIMIT 1;
  END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id', x.user_id,
      'name', app.comm_person_name(x.user_id),
      'side', coalesce(x.side, 'former'),
      'current', x.side IS NOT NULL AND NOT (v_internal AND x.side = 'agency'),
      -- On an internal workspace: also on the agency's team (who tickets can go to).
      'team', v_internal AND app.comm_team_member_on(c.sub_account_id, x.user_id),
      'manager', x.user_id = v_manager,
      'label', CASE
        WHEN x.side = 'account' THEN coalesce((SELECT r.name FROM public.memberships m JOIN public.roles r ON r.id = m.role_id
          WHERE m.user_id = x.user_id AND m.sub_account_id = c.sub_account_id AND m.status = 'active' LIMIT 1), 'Team')
        WHEN x.side = 'client' THEN 'Client · ' || coalesce((SELECT r.name FROM public.memberships m JOIN public.roles r ON r.id = m.role_id
          WHERE m.user_id = x.user_id AND m.sub_account_id = c.sub_account_id AND m.status = 'active' LIMIT 1), 'Team')
        WHEN x.side = 'agency' THEN coalesce(v_agency_name, 'Agency') || ' · ' || CASE WHEN x.user_id = v_manager THEN 'Account Manager'
          ELSE coalesce((SELECT r.name FROM public.memberships m JOIN public.roles r ON r.id = m.role_id
            WHERE m.user_id = x.user_id AND m.agency_id = c.agency_id AND m.status = 'active'
              AND (m.sub_account_id IS NULL OR (m.sub_account_id = c.sub_account_id AND r.level = 'agency'))
            ORDER BY m.sub_account_id NULLS FIRST LIMIT 1), 'Team') END
        ELSE NULL END,
      'last_seen_at', (SELECT pz.last_seen_at FROM public.comm_presence pz WHERE pz.user_id = x.user_id),
      -- When they joined: messages from before don't wait for them to turn blue.
      'since', CASE
        WHEN x.side IS NULL OR c.kind IN ('dm', 'client_dm', 'account_dm') THEN NULL
        WHEN c.kind IN ('internal_group', 'account_group') THEN (SELECT g.joined_at FROM public.comm_conversation_members g
          WHERE g.conversation_id = c.id AND g.user_id = x.user_id AND g.role <> 'setting')
        ELSE (SELECT min(m.created_at) FROM public.memberships m WHERE m.user_id = x.user_id AND m.agency_id = c.agency_id AND m.status = 'active'
          AND (m.sub_account_id IS NULL OR m.sub_account_id = c.sub_account_id)) END,
      'online', coalesce((SELECT pz.last_seen_at > now() - interval '90 seconds' FROM public.comm_presence pz WHERE pz.user_id = x.user_id), false))
      ORDER BY x.side NULLS LAST, app.comm_person_name(x.user_id))
    FROM (
      -- Agency people who wrote here without being on the workspace's team keep their name and role, not a place on the list.
      SELECT coalesce(p.user_id, a.user_id) AS user_id,
        coalesce(p.side, CASE WHEN v_internal AND app.comm_team_member_on(c.sub_account_id, a.user_id) THEN 'agency' END) AS side
      FROM app.comm_participant_ids(p_conversation) p
      FULL JOIN (SELECT DISTINCT m.author_user_id AS user_id FROM public.comm_messages m WHERE m.conversation_id = p_conversation AND m.author_user_id IS NOT NULL) a
        ON a.user_id = p.user_id
    ) x
  ), '[]'::jsonb);
END; $$;
--> statement-breakpoint
-- An internal workspace's My Team, the same.
CREATE OR REPLACE FUNCTION app.comm_workspace_team(p_sub_account uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT app.comm_workspace(p_sub_account) OR NOT app.can_access_sub_account(p_sub_account) THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('on', app.comm_workspace_on(p_sub_account), 'people', coalesce((
    SELECT jsonb_agg(jsonb_build_object('id', m.user_id, 'name', app.comm_person_name(m.user_id), 'role', r.name, 'busy', app.comm_person_on_call(m.user_id),
        'last_seen_at', (SELECT pz.last_seen_at FROM public.comm_presence pz WHERE pz.user_id = m.user_id),
        'online', coalesce((SELECT pz.last_seen_at > now() - interval '90 seconds' FROM public.comm_presence pz WHERE pz.user_id = m.user_id), false))
      ORDER BY lower(app.comm_person_name(m.user_id)))
    FROM public.memberships m JOIN public.roles r ON r.id = m.role_id
    WHERE m.sub_account_id = p_sub_account AND m.status = 'active'), '[]'::jsonb));
END; $$;
--> statement-breakpoint
-- Emojis on messages in every chat the person can post in (they were My team's only).
CREATE OR REPLACE FUNCTION app.comm_react(p_message uuid, p_emoji text, p_on boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  m record;
  v_n int;
BEGIN
  SELECT x.id, x.conversation_id, x.agency_id, x.sub_account_id, x.kind, x.deleted_at INTO m FROM public.comm_messages x WHERE x.id = p_message;
  IF NOT FOUND OR NOT app.comm_can_post(m.conversation_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF m.kind <> 'user' OR m.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'that message can''t take reactions' USING ERRCODE = '22023'; END IF;
  -- An emoji, not text (the server checks it's a real one; this keeps plain text and markup out).
  IF p_emoji IS NULL OR length(p_emoji) NOT BETWEEN 1 AND 16 OR p_emoji ~ '[\x01-\x7f]' THEN RAISE EXCEPTION 'pick an emoji' USING ERRCODE = '22023'; END IF;
  IF p_on THEN
    IF (SELECT count(DISTINCT r.emoji) FROM public.comm_reactions r WHERE r.message_id = m.id AND r.emoji <> p_emoji) >= 20 THEN
      RAISE EXCEPTION 'that message has enough different emojis' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.comm_reactions (agency_id, sub_account_id, conversation_id, message_id, user_id, emoji)
    VALUES (m.agency_id, m.sub_account_id, m.conversation_id, m.id, auth.uid(), p_emoji) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.comm_reactions r WHERE r.message_id = m.id AND r.user_id = auth.uid() AND r.emoji = p_emoji;
  END IF;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n > 0 THEN UPDATE public.comm_messages SET reacted_at = now() WHERE id = m.id; END IF;
END; $$;
--> statement-breakpoint
-- A post can quote a message of the same topic. The old six-argument calls keep working: the new argument is optional.
DROP FUNCTION app.comm_post_message(uuid, text, uuid, boolean, uuid[], jsonb);
--> statement-breakpoint
CREATE FUNCTION app.comm_post_message(p_topic uuid, p_body text, p_parent uuid DEFAULT NULL::uuid, p_also_in_topic boolean DEFAULT false, p_mentions uuid[] DEFAULT '{}'::uuid[], p_files jsonb DEFAULT '[]'::jsonb, p_reply_to uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  t record;
  v_body text := btrim(coalesce(p_body, ''), E' \t\r\n');
  v_parent uuid;
  v_id uuid;
  v_folder uuid;
  v_asset uuid;
  v_mentions uuid[];
  f jsonb;
  v_bucket text;
  v_path text;
  v_files int := jsonb_array_length(coalesce(p_files, '[]'::jsonb));
BEGIN
  SELECT tp.id, tp.conversation_id, tp.archived_at, c.kind, c.agency_id, c.sub_account_id INTO t
  FROM public.comm_topics tp JOIN public.comm_conversations c ON c.id = tp.conversation_id WHERE tp.id = p_topic;
  IF NOT FOUND OR v_uid IS NULL OR NOT app.comm_can_post(t.conversation_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF t.archived_at IS NOT NULL THEN RAISE EXCEPTION 'this topic is archived' USING ERRCODE = '22023'; END IF;
  IF length(v_body) > 5000 THEN RAISE EXCEPTION 'messages can be up to 5000 characters' USING ERRCODE = '22023'; END IF;
  IF v_body = '' AND v_files = 0 THEN RAISE EXCEPTION 'write a message' USING ERRCODE = '22023'; END IF;
  IF v_files > 10 THEN RAISE EXCEPTION 'up to 10 files at a time' USING ERRCODE = '22023'; END IF;
  IF p_parent IS NOT NULL THEN
    -- Replies to a reply go to the same thread (one level deep).
    SELECT coalesce(m.parent_id, m.id) INTO v_parent FROM public.comm_messages m WHERE m.id = p_parent AND m.topic_id = p_topic AND m.kind = 'user';
    IF v_parent IS NULL THEN RAISE EXCEPTION 'that message isn''t in this topic' USING ERRCODE = '22023'; END IF;
  END IF;
  IF p_reply_to IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.comm_messages m WHERE m.id = p_reply_to AND m.topic_id = p_topic AND m.kind = 'user' AND m.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'the message you''re replying to isn''t here any more' USING ERRCODE = '22023';
  END IF;
  SELECT coalesce(array_agg(DISTINCT u), '{}') INTO v_mentions
  FROM unnest(coalesce(p_mentions, '{}')) u WHERE u <> v_uid AND u IN (SELECT p.user_id FROM app.comm_participant_ids(t.conversation_id) p);

  INSERT INTO public.comm_messages (conversation_id, topic_id, agency_id, sub_account_id, author_user_id, kind, body, parent_id, also_in_topic, mentions, reply_to_id)
  VALUES (t.conversation_id, p_topic, t.agency_id, t.sub_account_id, v_uid, 'user', v_body, v_parent, v_parent IS NOT NULL AND coalesce(p_also_in_topic, false), v_mentions, p_reply_to)
  RETURNING id INTO v_id;

  IF v_files > 0 AND t.kind = 'client' THEN v_folder := app.comm_upload_folder(p_topic); END IF;
  FOR f IN SELECT * FROM jsonb_array_elements(coalesce(p_files, '[]'::jsonb)) LOOP
    v_bucket := f ->> 'bucket';
    v_path := f ->> 'path';
    v_asset := NULL;
    -- Files can only be where the server put this conversation's uploads.
    IF t.kind = 'client' THEN
      IF v_path IS NULL OR v_path !~ ('^' || t.sub_account_id::text || '/chat/[0-9a-f-]{36}\.[a-z0-9]{2,5}$') OR v_bucket NOT IN ('media', 'library') THEN
        RAISE EXCEPTION 'that file isn''t one of this chat''s uploads' USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.media_assets (agency_id, sub_account_id, folder, folder_id, name, bucket, storage, path, mime, size_bytes, width, height, created_by)
      VALUES (t.agency_id, t.sub_account_id, 'other', v_folder, left(coalesce(nullif(f ->> 'name', ''), 'file'), 200), v_bucket, f ->> 'storage', v_path,
        f ->> 'mime', coalesce((f ->> 'size')::int, 0), (f ->> 'width')::int, (f ->> 'height')::int, v_uid)
      RETURNING id INTO v_asset;
    ELSE
      IF v_path IS NULL OR v_path !~ ('^' || t.agency_id::text || '/comm/' || t.conversation_id::text || '/[0-9a-f-]{36}\.[a-z0-9]{2,5}$') OR v_bucket <> 'library' THEN
        RAISE EXCEPTION 'that file isn''t one of this chat''s uploads' USING ERRCODE = '22023';
      END IF;
    END IF;
    INSERT INTO public.comm_attachments (message_id, conversation_id, agency_id, sub_account_id, media_asset_id, bucket, storage, path, file_name, mime, size_bytes, width, height)
    VALUES (v_id, t.conversation_id, t.agency_id, t.sub_account_id, v_asset, v_bucket, f ->> 'storage', v_path, left(coalesce(nullif(f ->> 'name', ''), 'file'), 200),
      f ->> 'mime', coalesce((f ->> 'size')::bigint, 0), (f ->> 'width')::int, (f ->> 'height')::int);
  END LOOP;

  INSERT INTO public.comm_reads (user_id, topic_id, conversation_id, last_read_at) VALUES (v_uid, p_topic, t.conversation_id, now())
  ON CONFLICT (user_id, topic_id) DO UPDATE SET last_read_at = greatest(public.comm_reads.last_read_at, EXCLUDED.last_read_at);
  RETURN v_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.comm_post_message(uuid, text, uuid, boolean, uuid[], jsonb, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.comm_post_message(uuid, text, uuid, boolean, uuid[], jsonb, uuid) TO authenticated;
--> statement-breakpoint
-- ── Read marks ─────────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.comm_read_marks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.comm_read_marks FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT ON public.comm_read_marks TO authenticated;
--> statement-breakpoint
-- Your own marks only (like comm_reads). Others' come through app.comm_receipts and app.comm_message_info, which check the chat.
CREATE POLICY comm_read_marks_own ON public.comm_read_marks FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) AND ((SELECT app.comm_own_session()) OR NOT app.comm_is_my_team(conversation_id)));
--> statement-breakpoint
-- What was read before this: known to be read, not exactly when.
INSERT INTO public.comm_read_marks (user_id, topic_id, conversation_id, read_at, exact)
SELECT user_id, topic_id, conversation_id, last_read_at, false FROM public.comm_reads ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- A `receipt` ping for the open chats (ids and a time, never content), on the channel they already listen to: the chat's
-- own, or each person's private one for My team.
CREATE FUNCTION app.comm_receipt_ping(p_conversation uuid, p_payload jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF to_regprocedure('realtime.send(jsonb, text, text, boolean)') IS NULL THEN RETURN; END IF;
  IF app.comm_is_my_team(p_conversation) THEN
    PERFORM app.comm_my_send(p.user_id, 'receipt', p_payload || jsonb_build_object('conversation_id', p_conversation))
    FROM app.comm_participant_ids(p_conversation) p WHERE p.user_id <> (p_payload ->> 'user_id')::uuid;
    RETURN;
  END IF;
  BEGIN
    EXECUTE 'SELECT realtime.send($1, $2, $3, false)' USING p_payload || jsonb_build_object('conversation_id', p_conversation), 'receipt', 'comm-' || p_conversation::text;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.comm_receipt_ping(uuid, jsonb) FROM PUBLIC;
--> statement-breakpoint
-- A read marker that passed someone else's messages leaves a mark and tells the open chats. Nothing new: neither.
CREATE FUNCTION app.comm_on_read() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_old timestamptz := CASE WHEN TG_OP = 'UPDATE' THEN OLD.last_read_at ELSE '-infinity'::timestamptz END;
BEGIN
  IF NEW.last_read_at <= v_old THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.comm_messages m WHERE m.topic_id = NEW.topic_id AND m.created_at > v_old AND m.kind = 'user' AND m.author_user_id IS DISTINCT FROM NEW.user_id)
     AND NOT EXISTS (SELECT 1 FROM public.comm_messages m WHERE m.topic_id = NEW.topic_id AND m.moved_at > v_old AND m.author_user_id IS DISTINCT FROM NEW.user_id) THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.comm_read_marks (user_id, topic_id, conversation_id, read_at) VALUES (NEW.user_id, NEW.topic_id, NEW.conversation_id, NEW.last_read_at) ON CONFLICT DO NOTHING;
  PERFORM app.comm_receipt_ping(NEW.conversation_id, jsonb_build_object('user_id', NEW.user_id, 'topic_id', NEW.topic_id, 'read_at', NEW.last_read_at));
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.comm_on_read() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER comm_read_marked AFTER INSERT OR UPDATE OF last_read_at ON public.comm_reads FOR EACH ROW EXECUTE FUNCTION app.comm_on_read();
--> statement-breakpoint
-- Marking a topic read writes only when there's something new in it. Someone looking through "Log in as" doesn't read for the person.
CREATE OR REPLACE FUNCTION app.comm_mark_read(p_topic uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_conv uuid;
  v_old timestamptz;
BEGIN
  SELECT conversation_id INTO v_conv FROM public.comm_topics WHERE id = p_topic;
  IF v_conv IS NULL OR NOT app.comm_own_session() OR NOT app.comm_can_read_conversation(v_conv) THEN RETURN; END IF;
  SELECT r.last_read_at INTO v_old FROM public.comm_reads r WHERE r.user_id = auth.uid() AND r.topic_id = p_topic;
  IF v_old IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.comm_messages m WHERE m.topic_id = p_topic AND m.created_at > v_old)
     AND NOT EXISTS (SELECT 1 FROM public.comm_messages m WHERE m.topic_id = p_topic AND m.moved_at > v_old) THEN
    RETURN;
  END IF;
  INSERT INTO public.comm_reads (user_id, topic_id, conversation_id, last_read_at) VALUES (auth.uid(), p_topic, v_conv, now())
  ON CONFLICT (user_id, topic_id) DO UPDATE SET last_read_at = greatest(public.comm_reads.last_read_at, EXCLUDED.last_read_at);
END; $$;
--> statement-breakpoint
-- Everyone's read marker in a chat, by topic: {topic: {person: time}}. For the ticks; only for people in the chat.
CREATE FUNCTION app.comm_receipts(p_conversation uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.comm_can_read_conversation(p_conversation) THEN RETURN '{}'::jsonb; END IF;
  RETURN coalesce((SELECT jsonb_object_agg(x.topic_id, x.people) FROM (
    SELECT r.topic_id, jsonb_object_agg(r.user_id, r.last_read_at) AS people FROM public.comm_reads r WHERE r.conversation_id = p_conversation GROUP BY r.topic_id) x), '{}'::jsonb);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.comm_receipts(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.comm_receipts(uuid) TO authenticated;
--> statement-breakpoint
-- "Message info": who read your message and when, who hasn't yet and whether it reached them. Your own messages only.
-- Read: the first mark at or after the message (or, for a moved one, while it was still in its old topic).
CREATE FUNCTION app.comm_message_info(p_message uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE m record;
BEGIN
  SELECT x.id, x.conversation_id, x.topic_id, x.author_user_id, x.kind, x.deleted_at, x.created_at, x.moved_at, x.moved_from_topic_id INTO m
  FROM public.comm_messages x WHERE x.id = p_message;
  IF NOT FOUND OR m.kind <> 'user' OR m.deleted_at IS NOT NULL OR m.author_user_id IS DISTINCT FROM auth.uid() OR NOT app.comm_can_read_conversation(m.conversation_id) THEN
    RAISE EXCEPTION 'you can only see this for your own messages' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object('sent_at', m.created_at, 'people', coalesce((
    SELECT jsonb_agg(jsonb_build_object('id', y.id, 'name', y.name, 'label', y.label, 'read', y.at IS NOT NULL OR y.last_read,
        'read_at', CASE WHEN y.exact IS DISTINCT FROM false THEN coalesce(y.at, CASE WHEN y.last_read THEN y.last_read_at END) END,
        'delivered', y.at IS NOT NULL OR y.last_read OR coalesce(y.seen >= m.created_at, false)) ORDER BY y.at, y.name)
    FROM (
      SELECT p.id, p.name, p.label, p.since, p.last_seen_at AS seen, k.read_at AS at, k.exact, r.last_read_at, coalesce(r.last_read_at >= coalesce(m.moved_at, m.created_at), false) AS last_read
      FROM jsonb_to_recordset(app.comm_people(m.conversation_id)) AS p(id uuid, name text, label text, current boolean, since timestamptz, last_seen_at timestamptz)
      LEFT JOIN public.comm_reads r ON r.user_id = p.id AND r.topic_id = m.topic_id
      LEFT JOIN LATERAL (
        SELECT a.read_at, a.exact FROM public.comm_read_marks a
        WHERE a.user_id = p.id AND ((a.topic_id = m.topic_id AND a.read_at >= coalesce(m.moved_at, m.created_at))
          OR (a.topic_id = m.moved_from_topic_id AND a.read_at >= m.created_at AND a.read_at <= m.moved_at))
        ORDER BY a.read_at LIMIT 1) k ON true
      WHERE p.current AND p.id <> m.author_user_id
    ) y WHERE y.since IS NULL OR y.since <= m.created_at OR y.at IS NOT NULL OR y.last_read), '[]'::jsonb));
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.comm_message_info(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.comm_message_info(uuid) TO authenticated;
--> statement-breakpoint
-- Who had read one of your own messages before it was moved here (its ticks).
CREATE FUNCTION app.comm_read_before_move(p_message uuid) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT array_agg(DISTINCT a.user_id) FROM public.comm_messages m
  JOIN public.comm_read_marks a ON a.topic_id = m.moved_from_topic_id AND a.read_at >= m.created_at AND a.read_at <= m.moved_at
  WHERE m.id = p_message AND m.author_user_id = auth.uid() AND app.comm_can_read_conversation(m.conversation_id);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.comm_read_before_move(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.comm_read_before_move(uuid) TO authenticated;
--> statement-breakpoint
-- A message reached someone who has the chats open but is looking at another one: they're seen now, and the open chat
-- hears it. Only when someone else wrote there since they were last seen.
CREATE FUNCTION app.comm_delivered(p_conversation uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.comm_own_session() OR NOT app.comm_can_read_conversation(p_conversation)
     OR NOT EXISTS (SELECT 1 FROM app.comm_participant_ids(p_conversation) p WHERE p.user_id = auth.uid()) THEN RETURN; END IF;
  UPDATE public.comm_presence z SET last_seen_at = now()
  WHERE z.user_id = auth.uid() AND EXISTS (SELECT 1 FROM public.comm_messages m
    WHERE m.conversation_id = p_conversation AND m.created_at > z.last_seen_at AND m.kind = 'user' AND m.author_user_id IS DISTINCT FROM auth.uid());
  IF FOUND THEN PERFORM app.comm_receipt_ping(p_conversation, jsonb_build_object('user_id', auth.uid(), 'seen_at', now())); END IF;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.comm_delivered(uuid) FROM PUBLIC;
--> statement-breakpoint
-- ── Called by the browser on Supabase itself (no Vercel function in between) ───────────────────────────────────────────
-- `p_me` is who the page shows. During "Log in as" the browser's session is still the real person's, so nothing happens
-- then. Someone with two-step sign-in needs its second step here too, as in the app.
CREATE FUNCTION app.comm_direct_ok(p_me uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p_me IS NOT NULL AND p_me = auth.uid() AND app.comm_own_session()
    AND (NOT app.mfa_required() OR coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'aal', '') = 'aal2');
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.comm_direct_ok(uuid) FROM PUBLIC;
--> statement-breakpoint
-- Online / last seen: every 60 s while the chats are open and the tab is visible. With a chat open it answers when the
-- others in it were last seen, so nothing else has to ask: {now, seen: {person: time}}.
CREATE FUNCTION public.comm_seen(p_me uuid, p_agency uuid, p_topic uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_conv uuid;
BEGIN
  IF NOT app.comm_direct_ok(p_me) THEN RETURN NULL; END IF;
  PERFORM app.comm_heartbeat(p_agency, p_topic);
  SELECT tp.conversation_id INTO v_conv FROM public.comm_topics tp WHERE tp.id = p_topic;
  IF v_conv IS NULL OR NOT app.comm_can_read_conversation(v_conv) THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('now', clock_timestamp(), 'seen', coalesce((SELECT jsonb_object_agg(z.user_id, z.last_seen_at)
    FROM app.comm_participant_ids(v_conv) p JOIN public.comm_presence z ON z.user_id = p.user_id), '{}'::jsonb));
END; $$;
--> statement-breakpoint
-- The open topic is read.
CREATE FUNCTION public.comm_read(p_me uuid, p_topic uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF app.comm_direct_ok(p_me) THEN PERFORM app.comm_mark_read(p_topic); END IF;
END; $$;
--> statement-breakpoint
-- A new message in another chat reached this person.
CREATE FUNCTION public.comm_delivered(p_me uuid, p_conversation uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF app.comm_direct_ok(p_me) THEN PERFORM app.comm_delivered(p_conversation); END IF;
END; $$;
--> statement-breakpoint
-- Supabase gives new functions in `public` to every role by default: signed-in people only.
REVOKE ALL ON FUNCTION public.comm_seen(uuid, uuid, uuid) FROM PUBLIC, anon, service_role;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.comm_read(uuid, uuid) FROM PUBLIC, anon, service_role;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.comm_delivered(uuid, uuid) FROM PUBLIC, anon, service_role;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.comm_seen(uuid, uuid, uuid) TO authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.comm_read(uuid, uuid) TO authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.comm_delivered(uuid, uuid) TO authenticated;
