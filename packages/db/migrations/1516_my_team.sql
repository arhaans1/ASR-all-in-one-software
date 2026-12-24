CREATE TABLE "comm_reactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"emoji" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comm_reactions_emoji_check" CHECK (length("comm_reactions"."emoji") between 1 and 16)
);
--> statement-breakpoint
ALTER TABLE "comm_conversations" DROP CONSTRAINT "comm_conversations_kind_check";--> statement-breakpoint
ALTER TABLE "comm_conversations" DROP CONSTRAINT "comm_conversations_client_check";--> statement-breakpoint
ALTER TABLE "comm_conversations" DROP CONSTRAINT "comm_conversations_name_check";--> statement-breakpoint
ALTER TABLE "comm_conversations" DROP CONSTRAINT "comm_conversations_dm_check";--> statement-breakpoint
ALTER TABLE "comm_conversations" DROP CONSTRAINT "comm_conversations_archived_check";--> statement-breakpoint
ALTER TABLE "comm_call_room_members" DROP CONSTRAINT "comm_call_room_members_side_check";--> statement-breakpoint
ALTER TABLE "comm_call_rooms" DROP CONSTRAINT "comm_call_rooms_client_check";--> statement-breakpoint
ALTER TABLE "comm_messages" ADD COLUMN "reacted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "comm_call_room_members" ADD COLUMN "camera" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "comm_reactions" ADD CONSTRAINT "comm_reactions_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_reactions" ADD CONSTRAINT "comm_reactions_conversation_id_comm_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."comm_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_reactions" ADD CONSTRAINT "comm_reactions_message_id_comm_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."comm_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_reactions" ADD CONSTRAINT "comm_reactions_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_reactions" ADD CONSTRAINT "comm_reactions_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "comm_reactions_key" ON "comm_reactions" USING btree ("message_id","user_id","emoji");--> statement-breakpoint
CREATE INDEX "comm_reactions_conversation_idx" ON "comm_reactions" USING btree ("conversation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "comm_conversations_account_dm_key" ON "comm_conversations" USING btree ("sub_account_id","dm_user_a","dm_user_b") WHERE "comm_conversations"."kind" = 'account_dm';--> statement-breakpoint
CREATE INDEX "comm_conversations_sub_account_idx" ON "comm_conversations" USING btree ("sub_account_id","kind");--> statement-breakpoint
ALTER TABLE "comm_conversations" ADD CONSTRAINT "comm_conversations_kind_check" CHECK ("comm_conversations"."kind" in ('client', 'internal_team', 'internal_group', 'dm', 'client_dm', 'account_group', 'account_dm'));--> statement-breakpoint
ALTER TABLE "comm_conversations" ADD CONSTRAINT "comm_conversations_client_check" CHECK (("comm_conversations"."kind" in ('client', 'client_dm', 'account_group', 'account_dm')) = ("comm_conversations"."sub_account_id" is not null));--> statement-breakpoint
ALTER TABLE "comm_conversations" ADD CONSTRAINT "comm_conversations_name_check" CHECK (("comm_conversations"."kind" in ('internal_group', 'account_group')) = ("comm_conversations"."name" is not null) and ("comm_conversations"."name" is null or (length("comm_conversations"."name") between 1 and 60 and "comm_conversations"."name" = btrim("comm_conversations"."name"))));--> statement-breakpoint
ALTER TABLE "comm_conversations" ADD CONSTRAINT "comm_conversations_dm_check" CHECK (("comm_conversations"."kind" in ('dm', 'client_dm', 'account_dm')) = ("comm_conversations"."dm_user_a" is not null and "comm_conversations"."dm_user_b" is not null) and ("comm_conversations"."dm_user_a" is null or "comm_conversations"."dm_user_a" < "comm_conversations"."dm_user_b"));--> statement-breakpoint
ALTER TABLE "comm_conversations" ADD CONSTRAINT "comm_conversations_archived_check" CHECK ("comm_conversations"."archived_at" is null or "comm_conversations"."kind" in ('internal_group', 'account_group'));--> statement-breakpoint
ALTER TABLE "comm_call_room_members" ADD CONSTRAINT "comm_call_room_members_side_check" CHECK ("comm_call_room_members"."side" in ('agency', 'client', 'account'));--> statement-breakpoint
ALTER TABLE "comm_call_rooms" ADD CONSTRAINT "comm_call_rooms_client_check" CHECK (("comm_call_rooms"."kind" <> 'conference' or "comm_call_rooms"."sub_account_id" is not null) and ("comm_call_rooms"."kind" = 'conference') = ("comm_call_rooms"."call_id" is not null));
--> statement-breakpoint
-- Team Chat's "My team" (docs/COMM-HUB.md "My team"): a client account's own people, private to them. The agency's team,
-- its owner included, reads nothing of it: not through the tables, the functions, Realtime, the push links, webhooks or
-- the activity log. Everything below is for that; the agency's own chats and the shared chat keep working as before.
-- 
-- The request is the person's own: "Log in as" (the `imp` claim) never opens My team, whoever is being viewed.
CREATE FUNCTION app.comm_own_session() RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT auth.uid() IS NOT NULL AND coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'imp', '') = '';
$$;
--> statement-breakpoint
-- One of the account's own people: an active login on it with one of its own roles, who isn't on the agency's team there
-- (agency-wide or assigned to this client). Support visits and owner visits have no login on the account, so never.
CREATE FUNCTION app.comm_account_member(p_sub_account uuid, p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p_user IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.memberships m
      JOIN public.roles r ON r.id = m.role_id AND r.level = 'sub_account'
      JOIN public.sub_accounts s ON s.id = m.sub_account_id AND s.deleted_at IS NULL
      WHERE m.sub_account_id = p_sub_account AND m.user_id = p_user AND m.status = 'active')
    AND NOT app.comm_team_member_on(p_sub_account, p_user);
$$;
--> statement-breakpoint
-- Whether the signed-in person has My team on this account at all.
CREATE FUNCTION app.comm_my_team_on(p_sub_account uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.comm_own_session() AND app.comm_account_member(p_sub_account, auth.uid());
$$;
--> statement-breakpoint
-- Who makes and manages My team channels: the account's own owner and admins (settings.edit).
CREATE FUNCTION app.comm_my_team_admin(p_sub_account uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.comm_my_team_on(p_sub_account) AND EXISTS (
    SELECT 1 FROM public.memberships m
    JOIN public.roles r ON r.id = m.role_id AND r.level = 'sub_account'
    WHERE m.sub_account_id = p_sub_account AND m.user_id = auth.uid() AND m.status = 'active' AND app.membership_grants(m.id, 'settings.edit'));
$$;
--> statement-breakpoint
CREATE FUNCTION app.comm_is_my_team(p_conversation uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.comm_conversations c WHERE c.id = p_conversation AND c.kind IN ('account_group', 'account_dm'));
$$;
--> statement-breakpoint
-- Reading: My team channels by membership, its direct messages by the two people, always as the person themselves.
CREATE OR REPLACE FUNCTION app.comm_can_read_conversation(p_conversation uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  c record;
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR p_conversation IS NULL THEN RETURN false; END IF;
  SELECT x.kind, x.agency_id, x.sub_account_id, x.dm_user_a, x.dm_user_b INTO c FROM public.comm_conversations x WHERE x.id = p_conversation;
  IF NOT FOUND THEN RETURN false; END IF;
  RETURN CASE c.kind
    WHEN 'client' THEN app.can_access_sub_account(c.sub_account_id)
    WHEN 'internal_team' THEN app.is_agency_member(c.agency_id)
    WHEN 'internal_group' THEN app.is_agency_member(c.agency_id) AND EXISTS (
      SELECT 1 FROM public.comm_conversation_members m WHERE m.conversation_id = p_conversation AND m.user_id = v_uid AND m.role <> 'setting')
    WHEN 'dm' THEN v_uid IN (c.dm_user_a, c.dm_user_b) AND app.is_agency_member(c.agency_id)
    -- Only its two people, while both still belong: the teammate on the agency, the client's person on the account.
    WHEN 'client_dm' THEN v_uid IN (c.dm_user_a, c.dm_user_b) AND app.can_access_sub_account(c.sub_account_id)
    WHEN 'account_group' THEN app.comm_my_team_on(c.sub_account_id) AND EXISTS (
      SELECT 1 FROM public.comm_conversation_members m WHERE m.conversation_id = p_conversation AND m.user_id = v_uid AND m.role <> 'setting')
    WHEN 'account_dm' THEN v_uid IN (c.dm_user_a, c.dm_user_b) AND app.comm_my_team_on(c.sub_account_id)
      AND app.comm_account_member(c.sub_account_id, CASE WHEN v_uid = c.dm_user_a THEN c.dm_user_b ELSE c.dm_user_a END)
    ELSE false
  END;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_is_operator(p_conversation uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce((SELECT CASE c.kind WHEN 'client' THEN app.comm_team_on(c.sub_account_id)
                                      WHEN 'client_dm' THEN false
                                      WHEN 'account_group' THEN false
                                      WHEN 'account_dm' THEN false
                                      ELSE app.is_agency_member(c.agency_id) END
    FROM public.comm_conversations c WHERE c.id = p_conversation), false);
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_can_manage_topics(p_conversation uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce((
    SELECT CASE c.kind WHEN 'client' THEN app.comm_is_operator(c.id) AND app.comm_can_post(c.id)
                       WHEN 'dm' THEN false
                       WHEN 'client_dm' THEN false
                       WHEN 'account_dm' THEN false
                       WHEN 'account_group' THEN app.comm_can_post(c.id) AND app.comm_my_team_admin(c.sub_account_id)
                       ELSE app.comm_can_post(c.id) END
    FROM public.comm_conversations c WHERE c.id = p_conversation), false);
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_participant_ids(p_conversation uuid)
RETURNS TABLE(user_id uuid, side text)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT DISTINCT ON (x.user_id) x.user_id, x.side FROM (
    SELECT m.user_id, 'agency'::text AS side, 1 AS o
    FROM public.comm_conversations c
    JOIN public.memberships m ON m.agency_id = c.agency_id AND m.sub_account_id IS NULL AND m.status = 'active'
    WHERE c.id = p_conversation AND c.kind IN ('client', 'internal_team')
    UNION ALL
    SELECT m.user_id, CASE WHEN r.level = 'agency' THEN 'agency' ELSE 'client' END::text, CASE WHEN r.level = 'agency' THEN 1 ELSE 2 END
    FROM public.comm_conversations c
    JOIN public.memberships m ON m.sub_account_id = c.sub_account_id AND m.status = 'active'
    JOIN public.roles r ON r.id = m.role_id
    WHERE c.id = p_conversation AND c.kind = 'client'
    UNION ALL
    SELECT g.user_id, 'agency'::text, 1
    FROM public.comm_conversations c
    JOIN public.comm_conversation_members g ON g.conversation_id = c.id AND g.role <> 'setting'
    JOIN public.memberships m ON m.agency_id = c.agency_id AND m.user_id = g.user_id AND m.sub_account_id IS NULL AND m.status = 'active'
    WHERE c.id = p_conversation AND c.kind = 'internal_group'
    UNION ALL
    SELECT u.u, 'agency'::text, 1
    FROM public.comm_conversations c
    CROSS JOIN LATERAL unnest(ARRAY[c.dm_user_a, c.dm_user_b]) AS u(u)
    JOIN public.memberships m ON m.agency_id = c.agency_id AND m.user_id = u.u AND m.sub_account_id IS NULL AND m.status = 'active'
    WHERE c.id = p_conversation AND c.kind = 'dm'
    UNION ALL
    SELECT u.u, CASE WHEN app.comm_team_member_on(c.sub_account_id, u.u) THEN 'agency' ELSE 'client' END::text,
      CASE WHEN app.comm_team_member_on(c.sub_account_id, u.u) THEN 1 ELSE 2 END
    FROM public.comm_conversations c
    CROSS JOIN LATERAL unnest(ARRAY[c.dm_user_a, c.dm_user_b]) AS u(u)
    WHERE c.id = p_conversation AND c.kind = 'client_dm'
      AND (app.comm_team_member_on(c.sub_account_id, u.u)
        OR EXISTS (SELECT 1 FROM public.memberships m WHERE m.sub_account_id = c.sub_account_id AND m.user_id = u.u AND m.status = 'active'))
    UNION ALL
    SELECT g.user_id, 'account'::text, 1
    FROM public.comm_conversations c
    JOIN public.comm_conversation_members g ON g.conversation_id = c.id AND g.role <> 'setting'
    WHERE c.id = p_conversation AND c.kind = 'account_group' AND app.comm_account_member(c.sub_account_id, g.user_id)
    UNION ALL
    SELECT u.u, 'account'::text, 1
    FROM public.comm_conversations c
    CROSS JOIN LATERAL unnest(ARRAY[c.dm_user_a, c.dm_user_b]) AS u(u)
    WHERE c.id = p_conversation AND c.kind = 'account_dm' AND app.comm_account_member(c.sub_account_id, u.u)
  ) x
  ORDER BY x.user_id, x.o;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_people(p_conversation uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  c record;
  v_manager uuid;
  v_agency_name text;
BEGIN
  IF NOT app.comm_can_read_conversation(p_conversation) THEN RETURN '[]'::jsonb; END IF;
  SELECT * INTO c FROM public.comm_conversations WHERE id = p_conversation;
  SELECT a.name INTO v_agency_name FROM public.agencies a WHERE a.id = c.agency_id;
  IF c.kind IN ('client', 'client_dm') THEN
    SELECT pr.operator_id INTO v_manager FROM public.projects pr
    WHERE pr.sub_account_id = c.sub_account_id AND pr.status <> 'archived' AND pr.operator_id IS NOT NULL ORDER BY pr.created_at DESC LIMIT 1;
  END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id', x.user_id,
      'name', app.comm_person_name(x.user_id),
      'side', coalesce(x.side, 'former'),
      'current', x.side IS NOT NULL,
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
      'online', coalesce((SELECT pz.last_seen_at > now() - interval '90 seconds' FROM public.comm_presence pz WHERE pz.user_id = x.user_id), false))
      ORDER BY x.side NULLS LAST, app.comm_person_name(x.user_id))
    FROM (
      SELECT coalesce(p.user_id, a.user_id) AS user_id, p.side
      FROM app.comm_participant_ids(p_conversation) p
      FULL JOIN (SELECT DISTINCT m.author_user_id AS user_id FROM public.comm_messages m WHERE m.conversation_id = p_conversation AND m.author_user_id IS NOT NULL) a
        ON a.user_id = p.user_id
    ) x
  ), '[]'::jsonb);
END; $$;
--> statement-breakpoint
-- Realtime for My team: one private channel per person, comm-my-<their id>, which only their own signed-in session can
-- open (the policy on realtime.messages below). Nothing about My team is sent on the public channels.
CREATE FUNCTION app.comm_my_send(p_user uuid, p_event text, p_payload jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_user IS NULL OR to_regprocedure('realtime.send(jsonb, text, text, boolean)') IS NULL THEN RETURN; END IF;
  BEGIN
    EXECUTE 'SELECT realtime.send($1, $2, $3, true)' USING p_payload || jsonb_build_object('at', now()), p_event, 'comm-my-' || p_user::text;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
END; $$;
--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('realtime.messages') IS NULL OR to_regprocedure('realtime.topic()') IS NULL THEN
    RAISE NOTICE 'realtime not present; My team refreshes by polling';
    RETURN;
  END IF;
  DROP POLICY IF EXISTS comm_my_receive ON realtime.messages;
  CREATE POLICY comm_my_receive ON realtime.messages FOR SELECT TO authenticated
    USING (realtime.topic() = 'comm-my-' || (SELECT auth.uid())::text);
EXCEPTION WHEN insufficient_privilege THEN
  RAISE WARNING 'no rights on realtime.messages; My team refreshes by polling';
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_ping(p_conversation uuid, p_topic uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_agency uuid;
  v_kind text;
  v_a uuid;
  v_b uuid;
BEGIN
  IF to_regprocedure('realtime.send(jsonb, text, text, boolean)') IS NULL THEN RETURN; END IF;
  SELECT agency_id, kind, dm_user_a, dm_user_b INTO v_agency, v_kind, v_a, v_b FROM public.comm_conversations WHERE id = p_conversation;
  IF v_agency IS NULL THEN RETURN; END IF;
  IF v_kind IN ('account_group', 'account_dm') THEN
    PERFORM app.comm_my_send(p.user_id, 'changed', jsonb_build_object('conversation_id', p_conversation, 'topic_id', p_topic))
    FROM app.comm_participant_ids(p_conversation) p;
    RETURN;
  END IF;
  BEGIN
    EXECUTE 'SELECT realtime.send($1, $2, $3, false)'
      USING jsonb_build_object('conversation_id', p_conversation, 'topic_id', p_topic, 'at', now()), 'changed', 'comm-' || p_conversation::text;
    EXECUTE 'SELECT realtime.send($1, $2, $3, false)'
      USING jsonb_build_object('conversation_id', p_conversation, 'at', now()), 'changed', 'comm-rail-' || v_agency::text;
    IF v_kind = 'client_dm' THEN
      EXECUTE 'SELECT realtime.send($1, $2, $3, false)'
        USING jsonb_build_object('conversation_id', p_conversation, 'at', now()), 'changed', 'comm-user-' || v_a::text;
      EXECUTE 'SELECT realtime.send($1, $2, $3, false)'
        USING jsonb_build_object('conversation_id', p_conversation, 'at', now()), 'changed', 'comm-user-' || v_b::text;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_typing(p_topic uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE v_conv uuid;
BEGIN
  SELECT conversation_id INTO v_conv FROM public.comm_topics WHERE id = p_topic;
  IF v_conv IS NULL OR NOT app.comm_can_post(v_conv) OR to_regprocedure('realtime.send(jsonb, text, text, boolean)') IS NULL THEN RETURN; END IF;
  IF app.comm_is_my_team(v_conv) THEN
    PERFORM app.comm_my_send(p.user_id, 'typing', jsonb_build_object('user_id', auth.uid(), 'topic_id', p_topic, 'conversation_id', v_conv))
    FROM app.comm_participant_ids(v_conv) p WHERE p.user_id <> auth.uid();
    RETURN;
  END IF;
  BEGIN
    EXECUTE 'SELECT realtime.send($1, $2, $3, false)'
      USING jsonb_build_object('user_id', auth.uid(), 'topic_id', p_topic, 'at', now()), 'typing', 'comm-' || v_conv::text;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
END; $$;
--> statement-breakpoint
-- A channel's first topic is "Main" here: My team has no #general (and no channel everyone is put in).
CREATE OR REPLACE FUNCTION app.comm_add_default_topic(p_conversation uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE v_id uuid;
BEGIN
  SELECT id INTO v_id FROM public.comm_topics WHERE conversation_id = p_conversation AND is_default;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  INSERT INTO public.comm_topics (conversation_id, agency_id, name, is_default, position)
  SELECT c.id, c.agency_id, CASE WHEN c.kind IN ('account_group', 'account_dm') THEN 'Main' ELSE 'General' END, true, 0 FROM public.comm_conversations c WHERE c.id = p_conversation
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN SELECT id INTO v_id FROM public.comm_topics WHERE conversation_id = p_conversation AND is_default; END IF;
  RETURN v_id;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_create_topic(p_conversation uuid, p_name text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_name text := app.comm_clean_name(replace(p_name, '/', '-'), 40);
  v_id uuid;
BEGIN
  IF app.comm_is_my_team(p_conversation) AND NOT app.comm_can_manage_topics(p_conversation) THEN
    RAISE EXCEPTION 'only the account''s owner and admins can add topics' USING ERRCODE = '42501';
  END IF;
  IF NOT app.comm_can_manage_topics(p_conversation) THEN RAISE EXCEPTION 'only the agency team can add topics here' USING ERRCODE = '42501'; END IF;
  IF v_name IS NULL THEN RAISE EXCEPTION 'give the topic a name' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.comm_topics (conversation_id, agency_id, name, position, created_by)
  SELECT c.id, c.agency_id, v_name, coalesce((SELECT max(position) + 1 FROM public.comm_topics t WHERE t.conversation_id = c.id), 1), auth.uid()
  FROM public.comm_conversations c WHERE c.id = p_conversation
  RETURNING id INTO v_id;
  RETURN v_id;
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'there''s already a topic with that name' USING ERRCODE = '23505';
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_rename_topic(p_topic uuid, p_name text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  t record;
  v_name text := app.comm_clean_name(replace(p_name, '/', '-'), 40);
  v_root uuid;
BEGIN
  SELECT tp.*, c.kind, c.sub_account_id INTO t FROM public.comm_topics tp JOIN public.comm_conversations c ON c.id = tp.conversation_id WHERE tp.id = p_topic;
  IF NOT FOUND OR NOT app.comm_can_manage_topics(t.conversation_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF t.is_default THEN RAISE EXCEPTION '% can''t be renamed', t.name USING ERRCODE = '22023'; END IF;
  IF v_name IS NULL THEN RAISE EXCEPTION 'give the topic a name' USING ERRCODE = '22023'; END IF;
  BEGIN
    UPDATE public.comm_topics SET name = v_name WHERE id = p_topic;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'there''s already a topic with that name' USING ERRCODE = '23505';
  END;
  -- Its Library folder follows, unless that name is taken there.
  IF t.kind = 'client' THEN
    SELECT id INTO v_root FROM public.media_folders WHERE sub_account_id = t.sub_account_id AND parent_id IS NULL AND lower(name) = 'chat uploads' ORDER BY created_at LIMIT 1;
    IF v_root IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.media_folders WHERE sub_account_id = t.sub_account_id AND parent_id = v_root AND lower(name) = lower(left('# ' || v_name, 80))) THEN
      UPDATE public.media_folders SET name = left('# ' || v_name, 80)
      WHERE sub_account_id = t.sub_account_id AND parent_id = v_root AND lower(name) = lower(left('# ' || t.name, 80));
    END IF;
  END IF;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_archive_topic(p_topic uuid, p_archived boolean DEFAULT true)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE t record;
BEGIN
  SELECT * INTO t FROM public.comm_topics WHERE id = p_topic;
  IF NOT FOUND OR NOT app.comm_can_manage_topics(t.conversation_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF t.is_default THEN RAISE EXCEPTION '% can''t be archived', t.name USING ERRCODE = '22023'; END IF;
  BEGIN
    UPDATE public.comm_topics SET archived_at = CASE WHEN p_archived THEN coalesce(archived_at, now()) END WHERE id = p_topic;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'there''s already a topic with that name' USING ERRCODE = '23505';
  END;
END; $$;
--> statement-breakpoint
-- Push: My team messages open on its tab.
CREATE OR REPLACE FUNCTION app.comm_push_rows(p_ids uuid[])
RETURNS TABLE(kind text, user_id uuid, title text, body text, link text, tag text, topic_id uuid, subs jsonb)
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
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
      WHEN 'account_group' THEN '#' || coalesce(m.cname, 'channel') || CASE WHEN m.tdefault THEN '' ELSE ' · #' || m.tname END
      WHEN 'client_dm' THEN m.author_name || CASE WHEN r.side = 'agency' THEN ' · ' || coalesce(m.client_name, 'Client') ELSE '' END
      ELSE m.author_name END, 200),
    left(CASE WHEN m.ckind IN ('dm', 'client_dm', 'account_dm') THEN '' ELSE m.author_name || ': ' END
      || CASE WHEN m.body = '' AND m.has_files THEN 'Sent a file' ELSE left(regexp_replace(m.body, '\s+', ' ', 'g'), 140) END, 300),
    CASE WHEN m.ckind = 'account_group' THEN '/s/' || m.csub || '/team-chat?tab=team&channel=' || m.conversation_id || '&topic=' || m.topic_id
      WHEN m.ckind = 'account_dm' THEN '/s/' || m.csub || '/team-chat?tab=team&with=' || m.author_user_id
      WHEN r.side = 'client' AND m.ckind = 'client_dm' THEN '/s/' || m.csub || '/team-chat?dm=' || m.author_user_id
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
-- Team Chat webhooks are the agency's: a My team message is never queued for one.
CREATE OR REPLACE FUNCTION app.comm_webhook_enqueue()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- Also runs for the earlier Team chat's messages (team_chat_messages), which have no conversation.
  IF app.comm_is_my_team((to_jsonb(NEW) ->> 'conversation_id')::uuid) THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM public.comm_hub_webhooks w WHERE w.agency_id = NEW.agency_id AND w.enabled) THEN
    INSERT INTO public.comm_webhook_queue (message_id) VALUES (NEW.id) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
-- The activity log is the agency's to read. My team rows are logged without the account or the agency, so nobody's activity
-- log shows them; rows that go because their whole chat goes (an account or a login removed) aren't logged one by one.
CREATE FUNCTION app.comm_audit_row() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r jsonb := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  v_kind text := CASE WHEN TG_TABLE_NAME = 'comm_conversations' THEN r ->> 'kind' END;
  v_private boolean;
  v_meta jsonb := '{}'::jsonb;
BEGIN
  IF v_kind IS NULL AND r ? 'conversation_id' THEN
    SELECT c.kind INTO v_kind FROM public.comm_conversations c WHERE c.id = (r ->> 'conversation_id')::uuid;
  ELSIF v_kind IS NULL THEN
    SELECT c.kind INTO v_kind FROM public.comm_call_rooms x JOIN public.comm_conversations c ON c.id = x.conversation_id WHERE x.id = (r ->> 'room_id')::uuid;
  END IF;
  IF v_kind IS NULL THEN RETURN NULL; END IF;
  v_private := v_kind IN ('account_group', 'account_dm');
  IF TG_OP = 'UPDATE' THEN
    SELECT jsonb_build_object('changed', coalesce(jsonb_agg(n.key ORDER BY n.key), '[]'::jsonb)) INTO v_meta
    FROM jsonb_each(r) n WHERE n.key NOT IN ('updated_at', 'reacted_at') AND n.value IS DISTINCT FROM to_jsonb(OLD) -> n.key;
    IF v_meta -> 'changed' = '[]'::jsonb THEN RETURN NULL; END IF;
  END IF;
  INSERT INTO public.audit_log (agency_id, sub_account_id, actor_user_id, impersonator_user_id, action, entity_type, entity_id, metadata)
  VALUES (CASE WHEN NOT v_private THEN (r ->> 'agency_id')::uuid END, CASE WHEN NOT v_private THEN (r ->> 'sub_account_id')::uuid END,
    auth.uid(), app.impersonator_id(), lower(TG_OP), TG_TABLE_NAME, coalesce(r ->> 'id', r ->> 'user_id')::uuid, v_meta);
  RETURN NULL;
END; $$;
--> statement-breakpoint
DROP TRIGGER audit ON public.comm_conversations;
--> statement-breakpoint
DROP TRIGGER audit_insert ON public.comm_conversations;
--> statement-breakpoint
DROP TRIGGER audit ON public.comm_conversation_members;
--> statement-breakpoint
DROP TRIGGER audit ON public.comm_topics;
--> statement-breakpoint
DROP TRIGGER audit_insert ON public.comm_topics;
--> statement-breakpoint
DROP TRIGGER audit ON public.comm_messages;
--> statement-breakpoint
DROP TRIGGER audit ON public.comm_attachments;
--> statement-breakpoint
DROP TRIGGER audit ON public.comm_call_rooms;
--> statement-breakpoint
DROP TRIGGER audit ON public.comm_call_room_members;
--> statement-breakpoint
CREATE TRIGGER audit AFTER DELETE OR UPDATE OF name, archived_at ON public.comm_conversations FOR EACH ROW EXECUTE FUNCTION app.comm_audit_row();
--> statement-breakpoint
CREATE TRIGGER audit_insert AFTER INSERT ON public.comm_conversations FOR EACH ROW WHEN (NEW.kind IN ('internal_group', 'account_group')) EXECUTE FUNCTION app.comm_audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE OR UPDATE ON public.comm_conversation_members FOR EACH ROW EXECUTE FUNCTION app.comm_audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER DELETE OR UPDATE ON public.comm_topics FOR EACH ROW EXECUTE FUNCTION app.comm_audit_row();
--> statement-breakpoint
CREATE TRIGGER audit_insert AFTER INSERT ON public.comm_topics FOR EACH ROW WHEN (NOT NEW.is_default) EXECUTE FUNCTION app.comm_audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER DELETE OR UPDATE ON public.comm_messages FOR EACH ROW EXECUTE FUNCTION app.comm_audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER DELETE ON public.comm_attachments FOR EACH ROW EXECUTE FUNCTION app.comm_audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE OR UPDATE OF ended_at ON public.comm_call_rooms FOR EACH ROW EXECUTE FUNCTION app.comm_audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE OR UPDATE OF state ON public.comm_call_room_members FOR EACH ROW EXECUTE FUNCTION app.comm_audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.comm_reactions FOR EACH ROW EXECUTE FUNCTION app.comm_audit_row();
--> statement-breakpoint
-- Policies. Membership rows were also shown to the agency's owner (for its groups) and to the person themselves; for My team
-- only those in the channel see them, and read marks only the person's own session.
DROP POLICY comm_conversation_members_select ON public.comm_conversation_members;
--> statement-breakpoint
CREATE POLICY comm_conversation_members_select ON public.comm_conversation_members FOR SELECT TO authenticated
  USING (app.comm_can_read_conversation(conversation_id)
    OR ((user_id = (SELECT auth.uid()) OR app.comm_can_manage_groups(agency_id)) AND NOT app.comm_is_my_team(conversation_id)));
--> statement-breakpoint
DROP POLICY comm_reads_own ON public.comm_reads;
--> statement-breakpoint
CREATE POLICY comm_reads_own ON public.comm_reads FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) AND ((SELECT app.comm_own_session()) OR NOT app.comm_is_my_team(conversation_id)));
--> statement-breakpoint
ALTER TABLE public.comm_reactions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.comm_reactions FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT ON public.comm_reactions TO authenticated;
--> statement-breakpoint
CREATE POLICY comm_reactions_select ON public.comm_reactions FOR SELECT TO authenticated USING (app.comm_can_read_conversation(conversation_id));
--> statement-breakpoint
-- The My team list: your channels, everyone else on the account (with your direct messages) and what's unread. Null for
-- anyone who isn't one of the account's own people.
CREATE FUNCTION app.comm_my_team(p_sub_account uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF NOT app.comm_my_team_on(p_sub_account) THEN RETURN NULL; END IF;
  RETURN jsonb_build_object(
    'me', v_uid,
    'can_manage', app.comm_my_team_admin(p_sub_account),
    'channels', coalesce((
      SELECT jsonb_agg(jsonb_build_object('conversation_id', c.id, 'name', c.name, 'last_message_at', c.last_message_at, 'muted', g.muted,
          'members', (SELECT count(*) FROM app.comm_participant_ids(c.id)),
          'on_huddle', (SELECT count(*) FROM public.comm_call_rooms r JOIN public.comm_call_room_members m ON m.room_id = r.id AND m.state = 'joined'
            AND coalesce(m.last_seen_at, m.joined_at) > now() - interval '90 seconds'
            WHERE r.conversation_id = c.id AND r.kind = 'huddle' AND r.ended_at IS NULL))
          || app.comm_summary(c.id, v_uid) ORDER BY lower(c.name))
      FROM public.comm_conversations c
      JOIN public.comm_conversation_members g ON g.conversation_id = c.id AND g.user_id = v_uid AND g.role <> 'setting'
      WHERE c.sub_account_id = p_sub_account AND c.kind = 'account_group' AND c.archived_at IS NULL), '[]'::jsonb),
    'teammates', coalesce((
      SELECT jsonb_agg(jsonb_build_object('user_id', u.user_id, 'name', app.comm_person_name(u.user_id), 'role', u.role, 'conversation_id', d.id,
          'last_message_at', d.last_message_at,
          'online', coalesce((SELECT pz.last_seen_at > now() - interval '90 seconds' FROM public.comm_presence pz WHERE pz.user_id = u.user_id), false))
          || CASE WHEN d.id IS NULL THEN jsonb_build_object('last', NULL, 'unread', 0) ELSE app.comm_summary(d.id, v_uid) END
          ORDER BY d.last_message_at DESC NULLS LAST, lower(app.comm_person_name(u.user_id)))
      FROM (SELECT DISTINCT ON (m.user_id) m.user_id, r.name AS role FROM public.memberships m JOIN public.roles r ON r.id = m.role_id AND r.level = 'sub_account'
        WHERE m.sub_account_id = p_sub_account AND m.status = 'active' AND m.user_id <> v_uid AND app.comm_account_member(p_sub_account, m.user_id)
        ORDER BY m.user_id, r.rank DESC) u
      LEFT JOIN public.comm_conversations d ON d.kind = 'account_dm' AND d.sub_account_id = p_sub_account
        AND d.dm_user_a = least(v_uid, u.user_id) AND d.dm_user_b = greatest(v_uid, u.user_id)), '[]'::jsonb));
END; $$;
--> statement-breakpoint
-- Every channel of the account with who's in it, archived ones too, for its owner and admins to manage. Names and people
-- only: they read a channel's messages when they're in it.
CREATE FUNCTION app.comm_my_team_channels(p_sub_account uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.comm_my_team_admin(p_sub_account) THEN RAISE EXCEPTION 'only the account''s owner and admins can manage channels' USING ERRCODE = '42501'; END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'archived', c.archived_at IS NOT NULL, 'created_at', c.created_at,
        'members', coalesce((SELECT jsonb_agg(p.user_id) FROM app.comm_participant_ids(c.id) p), '[]'::jsonb),
        'is_member', EXISTS (SELECT 1 FROM public.comm_conversation_members g WHERE g.conversation_id = c.id AND g.user_id = auth.uid() AND g.role <> 'setting'))
      ORDER BY c.archived_at NULLS FIRST, lower(c.name))
    FROM public.comm_conversations c WHERE c.sub_account_id = p_sub_account AND c.kind = 'account_group'), '[]'::jsonb);
END; $$;
--> statement-breakpoint
-- The channel, once the person may manage it (42501 otherwise, whether or not it exists).
CREATE FUNCTION app.comm_my_team_channel_for_admin(p_channel uuid) RETURNS public.comm_conversations
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE c public.comm_conversations;
BEGIN
  SELECT * INTO c FROM public.comm_conversations WHERE id = p_channel AND kind = 'account_group' FOR NO KEY UPDATE;
  IF NOT FOUND OR NOT app.comm_my_team_admin(c.sub_account_id) THEN
    RAISE EXCEPTION 'only the account''s owner and admins can manage channels' USING ERRCODE = '42501';
  END IF;
  RETURN c;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.comm_my_team_name(p_sub_account uuid, p_name text, p_except uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_name text := app.comm_clean_name(p_name, 60);
BEGIN
  IF v_name IS NULL THEN RAISE EXCEPTION 'give the channel a name' USING ERRCODE = '22023'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('comm_my_team:' || p_sub_account::text, 0));
  IF EXISTS (SELECT 1 FROM public.comm_conversations c WHERE c.sub_account_id = p_sub_account AND c.kind = 'account_group' AND c.archived_at IS NULL
      AND lower(c.name) = lower(v_name) AND c.id IS DISTINCT FROM p_except) THEN
    RAISE EXCEPTION 'there''s already a channel with that name' USING ERRCODE = '23505';
  END IF;
  RETURN v_name;
END; $$;
--> statement-breakpoint
-- Someone out of a channel (or the whole channel, archived) is off its huddle at once.
CREATE FUNCTION app.comm_my_team_off_huddle(p_channel uuid, p_users uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_room uuid;
BEGIN
  SELECT r.id INTO v_room FROM public.comm_call_rooms r WHERE r.conversation_id = p_channel AND r.ended_at IS NULL FOR NO KEY UPDATE;
  IF v_room IS NULL THEN RETURN; END IF;
  UPDATE public.comm_call_room_members m SET state = 'left', left_at = now()
  WHERE m.room_id = v_room AND m.state = 'joined' AND (p_users IS NULL OR m.user_id = ANY (p_users));
  IF FOUND THEN PERFORM app.comm_room_settle(v_room); END IF;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.comm_my_team_set_members(p_channel uuid, p_members uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c public.comm_conversations := app.comm_my_team_channel_for_admin(p_channel);
  v_want uuid[];
  v_gone uuid[];
BEGIN
  -- Only the account's own people: never anyone from the agency or another account.
  SELECT array_agg(DISTINCT u) INTO v_want FROM unnest(coalesce(p_members, '{}')) u WHERE app.comm_account_member(c.sub_account_id, u);
  IF v_want IS NULL THEN RAISE EXCEPTION 'pick at least one person' USING ERRCODE = '22023'; END IF;
  WITH gone AS (
    DELETE FROM public.comm_conversation_members g WHERE g.conversation_id = c.id AND g.role <> 'setting' AND NOT (g.user_id = ANY (v_want)) RETURNING g.user_id)
  SELECT array_agg(gone.user_id) INTO v_gone FROM gone;
  INSERT INTO public.comm_conversation_members (conversation_id, user_id, agency_id, role)
  SELECT c.id, u, c.agency_id, 'member' FROM unnest(v_want) u
  ON CONFLICT (conversation_id, user_id) DO UPDATE SET role = 'member' WHERE public.comm_conversation_members.role = 'setting';
  IF v_gone IS NOT NULL THEN
    PERFORM app.comm_my_team_off_huddle(c.id, v_gone);
    PERFORM app.comm_my_send(u, 'changed', jsonb_build_object('conversation_id', c.id)) FROM unnest(v_gone) u;
  END IF;
  PERFORM app.comm_ping(c.id, NULL);
END; $$;
--> statement-breakpoint
-- A new channel with the people the owner or admin picked; whoever makes it is in it.
CREATE FUNCTION app.comm_my_team_create_channel(p_sub_account uuid, p_name text, p_members uuid[]) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_name text;
  v_id uuid;
BEGIN
  IF NOT app.comm_my_team_admin(p_sub_account) THEN RAISE EXCEPTION 'only the account''s owner and admins can make channels' USING ERRCODE = '42501'; END IF;
  v_name := app.comm_my_team_name(p_sub_account, p_name, NULL);
  INSERT INTO public.comm_conversations (agency_id, kind, sub_account_id, name, created_by)
  SELECT s.agency_id, 'account_group', s.id, v_name, auth.uid() FROM public.sub_accounts s WHERE s.id = p_sub_account RETURNING id INTO v_id;
  PERFORM app.comm_add_default_topic(v_id);
  PERFORM app.comm_my_team_set_members(v_id, array_append(coalesce(p_members, '{}'), auth.uid()));
  RETURN v_id;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.comm_my_team_rename_channel(p_channel uuid, p_name text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE c public.comm_conversations := app.comm_my_team_channel_for_admin(p_channel);
BEGIN
  UPDATE public.comm_conversations SET name = app.comm_my_team_name(c.sub_account_id, p_name, c.id) WHERE id = c.id;
  PERFORM app.comm_ping(c.id, NULL);
END; $$;
--> statement-breakpoint
-- Archived: still there to read for its people, nothing new in it. Brought back under a name nobody took meanwhile.
CREATE FUNCTION app.comm_my_team_archive_channel(p_channel uuid, p_archived boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE c public.comm_conversations := app.comm_my_team_channel_for_admin(p_channel);
BEGIN
  IF p_archived THEN
    UPDATE public.comm_conversations SET archived_at = coalesce(archived_at, now()) WHERE id = c.id;
    PERFORM app.comm_my_team_off_huddle(c.id, NULL);
  ELSE
    PERFORM app.comm_my_team_name(c.sub_account_id, c.name, c.id);
    UPDATE public.comm_conversations SET archived_at = NULL WHERE id = c.id;
  END IF;
  PERFORM app.comm_ping(c.id, NULL);
END; $$;
--> statement-breakpoint
-- The direct messages between you and someone on your account (made on first open).
CREATE FUNCTION app.comm_my_team_open_dm(p_sub_account uuid, p_other_user uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_a uuid := least(v_uid, p_other_user);
  v_b uuid := greatest(v_uid, p_other_user);
  v_id uuid;
BEGIN
  IF NOT app.comm_my_team_on(p_sub_account) OR p_other_user IS NULL OR NOT app.comm_account_member(p_sub_account, p_other_user) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_other_user = v_uid THEN RAISE EXCEPTION 'pick a teammate' USING ERRCODE = '22023'; END IF;
  SELECT id INTO v_id FROM public.comm_conversations WHERE kind = 'account_dm' AND sub_account_id = p_sub_account AND dm_user_a = v_a AND dm_user_b = v_b;
  IF v_id IS NULL THEN
    INSERT INTO public.comm_conversations (agency_id, kind, sub_account_id, dm_user_a, dm_user_b, created_by)
    SELECT s.agency_id, 'account_dm', s.id, v_a, v_b, v_uid FROM public.sub_accounts s WHERE s.id = p_sub_account
    ON CONFLICT DO NOTHING RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      SELECT id INTO v_id FROM public.comm_conversations WHERE kind = 'account_dm' AND sub_account_id = p_sub_account AND dm_user_a = v_a AND dm_user_b = v_b;
    END IF;
  END IF;
  PERFORM app.comm_add_default_topic(v_id);
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- Adds or takes back your emoji on a My team message.
CREATE FUNCTION app.comm_react(p_message uuid, p_emoji text, p_on boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  m record;
  v_n int;
BEGIN
  SELECT x.id, x.conversation_id, x.agency_id, x.sub_account_id, x.kind, x.deleted_at INTO m FROM public.comm_messages x WHERE x.id = p_message;
  IF NOT FOUND OR NOT app.comm_is_my_team(m.conversation_id) OR NOT app.comm_can_post(m.conversation_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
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
-- Calls. My team's 1:1 calls and huddles are rooms with the account's id and people on side 'account'; only who can read the
-- chat can see, join or signal in them. They have no comm_calls row, so the agency's recorder can never open one
-- (comm_call_recordings needs a client call).
CREATE OR REPLACE FUNCTION app.comm_room_can_read(p_room uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.comm_call_rooms r WHERE r.id = p_room AND CASE
      WHEN r.kind = 'conference' THEN app.can_access_sub_account(r.sub_account_id) AND EXISTS (
        SELECT 1 FROM public.comm_call_room_members m WHERE m.room_id = r.id AND m.user_id = auth.uid() AND m.state IN ('ringing', 'joined'))
      WHEN r.sub_account_id IS NOT NULL THEN app.comm_is_my_team(r.conversation_id) AND app.comm_can_read_conversation(r.conversation_id)
      ELSE app.is_agency_member(r.agency_id) AND app.comm_can_read_conversation(r.conversation_id) END);
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_room_ping(p_room uuid, p_users uuid[] DEFAULT NULL::uuid[])
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_private boolean := (SELECT r.kind <> 'conference' AND r.sub_account_id IS NOT NULL FROM public.comm_call_rooms r WHERE r.id = p_room);
BEGIN
  IF to_regprocedure('realtime.send(jsonb, text, text, boolean)') IS NULL THEN RETURN; END IF;
  FOR v_user IN SELECT m.user_id FROM public.comm_call_room_members m
    WHERE m.room_id = p_room AND (CASE WHEN p_users IS NULL THEN m.state IN ('ringing', 'joined') OR m.updated_at >= now() - interval '1 second' ELSE m.user_id = ANY (p_users) END)
  LOOP
    IF v_private THEN
      PERFORM app.comm_my_send(v_user, 'call', jsonb_build_object('call_id', p_room));
      CONTINUE;
    END IF;
    BEGIN
      EXECUTE 'SELECT realtime.send($1, $2, $3, false)'
        USING jsonb_build_object('call_id', p_room, 'at', now()), 'call', 'comm-call-' || v_user::text;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END LOOP;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_room_huddle_join(p_conversation uuid, p_session uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  c record;
  v_room uuid;
BEGIN
  SELECT * INTO c FROM public.comm_conversations WHERE id = p_conversation;
  IF NOT FOUND OR v_uid IS NULL OR c.kind NOT IN ('internal_team', 'internal_group', 'account_group')
    OR (c.kind <> 'account_group' AND NOT app.is_agency_member(c.agency_id))
    OR NOT app.comm_can_read_conversation(p_conversation) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF c.archived_at IS NOT NULL THEN RAISE EXCEPTION '%', CASE WHEN c.kind = 'account_group' THEN 'this channel is archived' ELSE 'this group is archived' END USING ERRCODE = '22023'; END IF;
  SELECT r.id INTO v_room FROM public.comm_call_rooms r WHERE r.conversation_id = p_conversation AND r.kind = 'huddle' AND r.ended_at IS NULL;
  IF v_room IS NOT NULL THEN
    PERFORM app.comm_room_expire(v_room);
    SELECT r.id INTO v_room FROM public.comm_call_rooms r WHERE r.id = v_room AND r.ended_at IS NULL;
  END IF;
  IF v_room IS NULL THEN
    INSERT INTO public.comm_call_rooms (agency_id, sub_account_id, conversation_id, kind, started_by) VALUES (c.agency_id, c.sub_account_id, p_conversation, 'huddle', v_uid)
    ON CONFLICT DO NOTHING RETURNING id INTO v_room;
    -- Two people started it at once: one huddle.
    IF v_room IS NULL THEN SELECT r.id INTO v_room FROM public.comm_call_rooms r WHERE r.conversation_id = p_conversation AND r.kind = 'huddle' AND r.ended_at IS NULL; END IF;
  END IF;
  PERFORM app.comm_room_enter(v_room, v_uid, CASE WHEN c.kind = 'account_group' THEN 'account' ELSE 'agency' END, p_session);
  RETURN v_room;
END; $$;
--> statement-breakpoint
-- A 1:1 call between two of the account's own people.
CREATE FUNCTION app.comm_my_team_call(p_sub_account uuid, p_user uuid, p_session uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_conv uuid;
  v_agency uuid;
  v_room uuid;
  v_invite uuid;
BEGIN
  -- Both must be the account's own people (42501 otherwise).
  v_conv := app.comm_my_team_open_dm(p_sub_account, p_user);
  IF EXISTS (SELECT 1 FROM public.comm_call_rooms r WHERE r.started_by = v_uid AND r.kind = 'direct' AND r.created_at > now() - interval '3 seconds') THEN
    RAISE EXCEPTION 'one moment, a call is already starting' USING ERRCODE = '22023';
  END IF;
  PERFORM app.comm_call_expire(p_user);
  IF app.comm_person_on_call(p_user) THEN RAISE EXCEPTION 'they''re on another call right now' USING ERRCODE = 'P0001', HINT = 'unavailable'; END IF;
  INSERT INTO public.comm_call_rooms (agency_id, sub_account_id, conversation_id, kind, started_by)
  SELECT c.agency_id, c.sub_account_id, c.id, 'direct', v_uid FROM public.comm_conversations c WHERE c.id = v_conv RETURNING id, agency_id INTO v_room, v_agency;
  INSERT INTO public.comm_call_room_members (room_id, agency_id, sub_account_id, user_id, side, state, invited_by, invited_at)
  VALUES (v_room, v_agency, p_sub_account, p_user, 'account', 'ringing', v_uid, now()) RETURNING id INTO v_invite;
  PERFORM app.comm_room_enter(v_room, v_uid, 'account', p_session);
  RETURN jsonb_build_object('room', v_room, 'invite', v_invite);
END; $$;
--> statement-breakpoint
-- Your camera on or off on a My team call, for the others' screens (the video itself goes straight between the browsers).
CREATE FUNCTION app.comm_room_camera(p_room uuid, p_session uuid, p_on boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.comm_room_can_read(p_room) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  UPDATE public.comm_call_room_members m SET camera = coalesce(p_on, false)
  WHERE m.room_id = p_room AND m.user_id = auth.uid() AND m.state = 'joined' AND m.session = p_session AND m.side = 'account' AND m.camera IS DISTINCT FROM coalesce(p_on, false);
  IF FOUND THEN PERFORM app.comm_room_ping(p_room); END IF;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_room_enter(p_room uuid, p_user uuid, p_side text, p_session uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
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
    left_at = NULL, session = EXCLUDED.session, join_seq = EXCLUDED.join_seq, last_seen_at = now(), muted = false, camera = false;
  DELETE FROM public.comm_call_room_signals s WHERE s.room_id = p_room AND (s.to_user = p_user OR s.from_user = p_user);
  PERFORM app.comm_room_ping(p_room);
  IF r.kind = 'huddle' THEN PERFORM app.comm_ping(r.conversation_id, NULL); END IF;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_room_settle(p_room uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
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
        VALUES (r.conversation_id, v_topic, r.agency_id, r.sub_account_id, NULL, 'system', '',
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
CREATE OR REPLACE FUNCTION app.comm_room_ring_text(p_invite uuid, OUT title text, OUT body text, OUT link text, OUT tag text, OUT missed_title text, OUT missed_body text, OUT missed_link text)
RETURNS record
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT left(x.who || CASE WHEN x.kind = 'direct' THEN ' is calling' ELSE ' is adding you to a call with ' || x.other END, 200),
    CASE WHEN x.kind = 'direct' THEN 'Tap to answer' ELSE 'Tap to join' END,
    x.href || CASE WHEN x.href LIKE '%?%' THEN '&' ELSE '?' END || 'call=' || p_invite, 'call-' || p_invite,
    left('Missed call from ' || x.who, 200), left(CASE WHEN x.kind = 'direct' THEN 'Tap to open the chat' ELSE 'On a call with ' || x.other || ' · Tap to open the chat' END, 300), x.href
  FROM (
    SELECT r.kind, app.comm_person_name(m.invited_by) AS who,
      CASE WHEN r.kind = 'conference' THEN coalesce(CASE WHEN m.side = 'agency' THEN (SELECT s.name FROM public.sub_accounts s WHERE s.id = r.sub_account_id)
        ELSE (SELECT app.comm_person_name(CASE WHEN c.direction = 'to_agency' THEN c.caller_user_id ELSE c.callee_user_id END) FROM public.comm_calls c WHERE c.id = r.call_id) END, 'a client') END AS other,
      CASE WHEN r.kind = 'direct' AND r.sub_account_id IS NOT NULL THEN '/s/' || r.sub_account_id || '/team-chat?tab=team&with=' || m.invited_by
        WHEN r.kind = 'direct' THEN '/agency/' || r.agency_id || '/chat?team=dm:' || m.invited_by
        WHEN m.side = 'agency' THEN '/agency/' || r.agency_id || '/chat?c=' || r.sub_account_id
        ELSE '/s/' || r.sub_account_id || '/team-chat' END AS href
    FROM public.comm_call_room_members m JOIN public.comm_call_rooms r ON r.id = m.room_id WHERE m.id = p_invite) x;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_room_sync(p_room uuid, p_session uuid, p_muted boolean, p_ack bigint[] DEFAULT '{}'::bigint[])
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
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
        'session', CASE WHEN m.state = 'joined' THEN m.session END, 'seq', m.join_seq, 'camera', m.camera, 'muted', CASE WHEN m.user_id = v_uid THEN coalesce(p_muted, false) ELSE m.muted END,
        -- These two talk over the 1:1 call's own connection.
        'on_call', v_live AND v_uid IN (b.a, b.b) AND m.user_id IN (b.a, b.b))
        ORDER BY m.state <> 'joined', m.join_seq, m.invited_at)
      FROM public.comm_call_room_members m WHERE m.room_id = p_room AND (m.state = 'joined'
        OR (me.side <> 'client' AND (m.state = 'ringing' OR (m.state IN ('declined', 'missed') AND m.left_at > now() - interval '8 seconds'))))), '[]'::jsonb),
    'signals', coalesce((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'from', s.from_user, 'session', s.from_session, 'payload', s.payload) ORDER BY s.id)
      FROM (SELECT * FROM public.comm_call_room_signals x WHERE x.room_id = p_room AND x.to_user = v_uid AND x.to_session = p_session ORDER BY x.id LIMIT 100) s), '[]'::jsonb));
END; $$;
--> statement-breakpoint
-- Files in My team are kept like the agency's internal ones, in the private "library" bucket under <agency>/comm/<chat>/, which
-- no one's storage session can read (the folder isn't an account's), and only given out after an RLS read of the attachment.
-- They never become Library files. When the chat goes (the account or a login removed), so do they.
CREATE FUNCTION app.comm_my_team_file_gone() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.storage_trash (path) VALUES (OLD.path) ON CONFLICT DO NOTHING;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER comm_my_team_file_gone AFTER DELETE ON public.comm_attachments
  FOR EACH ROW WHEN (OLD.storage = 'r2' AND OLD.sub_account_id IS NOT NULL AND OLD.bucket = 'library' AND split_part(OLD.path, '/', 2) = 'comm')
  EXECUTE FUNCTION app.comm_my_team_file_gone();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.orphan_storage_files(p_limit integer)
RETURNS TABLE(bucket_id text, name text)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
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
    UNION ALL
    (SELECT o.bucket_id::text, o.name::text, o.created_at
       FROM storage.objects o
      WHERE o.bucket_id = 'library'
        AND o.created_at < now() - interval '1 day'
        AND split_part(o.name, '/', 2) = 'comm'
        AND split_part(o.name, '/', 3) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND NOT EXISTS (SELECT 1 FROM public.comm_conversations c WHERE c.id = split_part(o.name, '/', 3)::uuid))
  ) q
  ORDER BY q.created_at
  LIMIT least(greatest(coalesce(p_limit, 100), 1), 1000);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.comm_account_member(uuid, uuid), app.comm_my_send(uuid, text, jsonb), app.comm_audit_row(), app.comm_my_team_channel_for_admin(uuid),
  app.comm_my_team_name(uuid, text, uuid), app.comm_my_team_off_huddle(uuid, uuid[]), app.comm_my_team_file_gone(),
  app.comm_own_session(), app.comm_my_team_on(uuid), app.comm_my_team_admin(uuid), app.comm_is_my_team(uuid), app.comm_my_team(uuid), app.comm_my_team_channels(uuid),
  app.comm_my_team_set_members(uuid, uuid[]), app.comm_my_team_create_channel(uuid, text, uuid[]), app.comm_my_team_rename_channel(uuid, text),
  app.comm_my_team_archive_channel(uuid, boolean), app.comm_my_team_open_dm(uuid, uuid), app.comm_react(uuid, text, boolean),
  app.comm_my_team_call(uuid, uuid, uuid), app.comm_room_camera(uuid, uuid, boolean) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.comm_own_session(), app.comm_my_team_on(uuid), app.comm_my_team_admin(uuid), app.comm_is_my_team(uuid), app.comm_my_team(uuid), app.comm_my_team_channels(uuid),
  app.comm_my_team_set_members(uuid, uuid[]), app.comm_my_team_create_channel(uuid, text, uuid[]), app.comm_my_team_rename_channel(uuid, text),
  app.comm_my_team_archive_channel(uuid, boolean), app.comm_my_team_open_dm(uuid, uuid), app.comm_react(uuid, text, boolean),
  app.comm_my_team_call(uuid, uuid, uuid), app.comm_room_camera(uuid, uuid, boolean) TO authenticated;
