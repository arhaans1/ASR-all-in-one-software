-- Communication Hub (docs/COMM-HUB.md): row-level security, triggers and the app.comm_* functions.
-- Reads go through RLS (app.comm_can_read_conversation); every write goes through a SECURITY DEFINER function that
-- checks the caller first. Realtime pings carry no content (only ids and a time), like app.webinar_ping.

-- ── Live feed indexes ────────────────────────────────────────────────────────────────────────────────────────────
-- The live feed's refetch (listCommMessagesSince) reads a topic's messages and replies changed since a time, and
-- messages moved out of it since then.
CREATE INDEX comm_messages_topic_all_idx ON public.comm_messages (topic_id, created_at);
--> statement-breakpoint
CREATE INDEX comm_messages_moved_from_idx ON public.comm_messages (moved_from_topic_id, moved_at) WHERE moved_from_topic_id IS NOT NULL;
--> statement-breakpoint

-- ── Who may read and post ────────────────────────────────────────────────────────────────────────────────────────
-- A client's chat: the agency's members and that client account's active users (app.can_access_sub_account).
-- Internal Team: the agency's members. A group: its members who are still active agency members. A DM: its two people.
CREATE FUNCTION app.comm_can_read_conversation(p_conversation uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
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
    ELSE false
  END;
END; $$;
--> statement-breakpoint
ALTER FUNCTION app.comm_can_read_conversation(uuid) SET plan_cache_mode = force_generic_plan;
--> statement-breakpoint
-- Posting: anyone who can read it, except in an archived group.
CREATE FUNCTION app.comm_can_post(p_conversation uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.comm_can_read_conversation(p_conversation)
    AND EXISTS (SELECT 1 FROM public.comm_conversations c WHERE c.id = p_conversation AND c.archived_at IS NULL);
$$;
--> statement-breakpoint
-- Operators: members of the conversation's agency (they can move messages and manage a client chat's topics).
CREATE FUNCTION app.comm_is_operator(p_conversation uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((SELECT app.is_agency_member(c.agency_id) FROM public.comm_conversations c WHERE c.id = p_conversation), false);
$$;
--> statement-breakpoint
-- Internal groups are made and managed by the agency's owners.
CREATE FUNCTION app.comm_can_manage_groups(p_agency uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT auth.uid() IS NOT NULL AND app.is_agency_owner(p_agency);
$$;
--> statement-breakpoint
-- Everyone in a conversation (internal, for notifications and the people list): 'agency' or 'client' side.
CREATE FUNCTION app.comm_participant_ids(p_conversation uuid) RETURNS TABLE (user_id uuid, side text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT DISTINCT ON (x.user_id) x.user_id, x.side FROM (
    SELECT m.user_id, 'agency'::text AS side, 1 AS o
    FROM public.comm_conversations c
    JOIN public.memberships m ON m.agency_id = c.agency_id AND m.sub_account_id IS NULL AND m.status = 'active'
    WHERE c.id = p_conversation AND c.kind IN ('client', 'internal_team')
    UNION ALL
    SELECT m.user_id, 'client'::text, 2
    FROM public.comm_conversations c
    JOIN public.memberships m ON m.sub_account_id = c.sub_account_id AND m.status = 'active'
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
  ) x
  ORDER BY x.user_id, x.o;
$$;
--> statement-breakpoint
CREATE FUNCTION app.comm_person_name(p_user uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(nullif(btrim(p.full_name), ''), nullif(split_part(p.email, '@', 1), ''), 'Someone') FROM public.profiles p WHERE p.id = p_user;
$$;
--> statement-breakpoint

-- ── Row-level security ───────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.comm_conversations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY comm_conversations_select ON public.comm_conversations FOR SELECT TO authenticated USING (app.comm_can_read_conversation(id));
--> statement-breakpoint
ALTER TABLE public.comm_conversation_members ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY comm_conversation_members_select ON public.comm_conversation_members FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR app.comm_can_manage_groups(agency_id) OR app.comm_can_read_conversation(conversation_id));
--> statement-breakpoint
ALTER TABLE public.comm_topics ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY comm_topics_select ON public.comm_topics FOR SELECT TO authenticated USING (app.comm_can_read_conversation(conversation_id));
--> statement-breakpoint
ALTER TABLE public.comm_messages ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY comm_messages_select ON public.comm_messages FOR SELECT TO authenticated USING (app.comm_can_read_conversation(conversation_id));
--> statement-breakpoint
ALTER TABLE public.comm_attachments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY comm_attachments_select ON public.comm_attachments FOR SELECT TO authenticated USING (app.comm_can_read_conversation(conversation_id));
--> statement-breakpoint
ALTER TABLE public.comm_reads ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY comm_reads_own ON public.comm_reads FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
--> statement-breakpoint
ALTER TABLE public.comm_presence ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY comm_presence_own ON public.comm_presence FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
--> statement-breakpoint
ALTER TABLE public.comm_push_queue ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- No direct writes: every change goes through the functions below. Signed-out visitors get nothing.
REVOKE ALL ON public.comm_conversations, public.comm_conversation_members, public.comm_topics, public.comm_messages,
  public.comm_attachments, public.comm_reads, public.comm_presence, public.comm_push_queue FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.comm_conversations, public.comm_conversation_members, public.comm_topics, public.comm_messages,
  public.comm_attachments, public.comm_reads, public.comm_presence, public.comm_push_queue FROM authenticated;
--> statement-breakpoint
REVOKE ALL ON public.comm_push_queue FROM authenticated;
--> statement-breakpoint

-- ── Audit and timestamps ─────────────────────────────────────────────────────────────────────────────────────────
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.comm_conversations FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
-- Chats made on their own (a client's, Internal Team, a DM, # General) aren't logged; groups and topics people add are.
CREATE TRIGGER audit AFTER DELETE OR UPDATE OF name, archived_at ON public.comm_conversations FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit_insert AFTER INSERT ON public.comm_conversations FOR EACH ROW WHEN (NEW.kind = 'internal_group') EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.comm_conversation_members FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER UPDATE OR DELETE ON public.comm_topics FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit_insert AFTER INSERT ON public.comm_topics FOR EACH ROW WHEN (NOT NEW.is_default) EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER UPDATE OR DELETE ON public.comm_messages FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER DELETE ON public.comm_attachments FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

-- ── Realtime pings (no content) ──────────────────────────────────────────────────────────────────────────────────
-- 'comm-<conversation>' for the people in it, 'comm-rail-<agency>' for the agency's rail. A missed ping only delays
-- the update until the next poll.
CREATE FUNCTION app.comm_ping(p_conversation uuid, p_topic uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid;
BEGIN
  IF to_regprocedure('realtime.send(jsonb, text, text, boolean)') IS NULL THEN RETURN; END IF;
  SELECT agency_id INTO v_agency FROM public.comm_conversations WHERE id = p_conversation;
  IF v_agency IS NULL THEN RETURN; END IF;
  BEGIN
    EXECUTE 'SELECT realtime.send($1, $2, $3, false)'
      USING jsonb_build_object('conversation_id', p_conversation, 'topic_id', p_topic, 'at', now()), 'changed', 'comm-' || p_conversation::text;
    EXECUTE 'SELECT realtime.send($1, $2, $3, false)'
      USING jsonb_build_object('conversation_id', p_conversation, 'at', now()), 'changed', 'comm-rail-' || v_agency::text;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.comm_on_message() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NEW.kind = 'user' THEN
    UPDATE public.comm_conversations SET last_message_at = greatest(coalesce(last_message_at, NEW.created_at), NEW.created_at) WHERE id = NEW.conversation_id;
    INSERT INTO public.comm_push_queue (message_id) VALUES (NEW.id) ON CONFLICT DO NOTHING;
  END IF;
  PERFORM app.comm_ping(NEW.conversation_id, NEW.topic_id);
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER comm_message_changed AFTER INSERT OR UPDATE ON public.comm_messages FOR EACH ROW EXECUTE FUNCTION app.comm_on_message();
--> statement-breakpoint
CREATE FUNCTION app.comm_on_topic() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM app.comm_ping(NEW.conversation_id, NEW.id);
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER comm_topic_changed AFTER INSERT OR UPDATE ON public.comm_topics FOR EACH ROW EXECUTE FUNCTION app.comm_on_topic();
--> statement-breakpoint
-- A Library file deleted (or restored) shows as "File removed from Library" in the chat.
CREATE FUNCTION app.comm_on_media_deleted() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.comm_attachments SET removed_at = CASE WHEN NEW.deleted_at IS NULL THEN NULL ELSE now() END WHERE media_asset_id = NEW.id;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER comm_media_deleted AFTER UPDATE OF deleted_at ON public.media_assets FOR EACH ROW
  WHEN (NEW.deleted_at IS DISTINCT FROM OLD.deleted_at) EXECUTE FUNCTION app.comm_on_media_deleted();
--> statement-breakpoint

-- ── Making conversations ─────────────────────────────────────────────────────────────────────────────────────────
-- Every conversation gets one default topic, "General" (DMs too, where it isn't shown).
CREATE FUNCTION app.comm_add_default_topic(p_conversation uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_id uuid;
BEGIN
  SELECT id INTO v_id FROM public.comm_topics WHERE conversation_id = p_conversation AND is_default;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  INSERT INTO public.comm_topics (conversation_id, agency_id, name, is_default, position)
  SELECT c.id, c.agency_id, 'General', true, 0 FROM public.comm_conversations c WHERE c.id = p_conversation
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN SELECT id INTO v_id FROM public.comm_topics WHERE conversation_id = p_conversation AND is_default; END IF;
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- Internal: a client account's chat (made if missing). Idempotent.
CREATE FUNCTION app.comm_client_conversation(p_sub_account uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_id uuid;
BEGIN
  SELECT id INTO v_id FROM public.comm_conversations WHERE kind = 'client' AND sub_account_id = p_sub_account;
  IF v_id IS NULL THEN
    INSERT INTO public.comm_conversations (agency_id, kind, sub_account_id)
    SELECT s.agency_id, 'client', s.id FROM public.sub_accounts s WHERE s.id = p_sub_account
    ON CONFLICT DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN SELECT id INTO v_id FROM public.comm_conversations WHERE kind = 'client' AND sub_account_id = p_sub_account; END IF;
  END IF;
  IF v_id IS NOT NULL THEN PERFORM app.comm_add_default_topic(v_id); END IF;
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- Internal: the agency's Internal Team chat (made if missing). Idempotent.
CREATE FUNCTION app.comm_team_conversation(p_agency uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_id uuid;
BEGIN
  SELECT id INTO v_id FROM public.comm_conversations WHERE kind = 'internal_team' AND agency_id = p_agency;
  IF v_id IS NULL THEN
    INSERT INTO public.comm_conversations (agency_id, kind)
    SELECT a.id, 'internal_team' FROM public.agencies a WHERE a.id = p_agency
    ON CONFLICT DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN SELECT id INTO v_id FROM public.comm_conversations WHERE kind = 'internal_team' AND agency_id = p_agency; END IF;
  END IF;
  IF v_id IS NOT NULL THEN PERFORM app.comm_add_default_topic(v_id); END IF;
  RETURN v_id;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.comm_ensure_client_conversation(p_sub_account uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT app.can_access_sub_account(p_sub_account) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN app.comm_client_conversation(p_sub_account);
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.comm_ensure_internal_team(p_agency uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT app.is_agency_member(p_agency) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN app.comm_team_conversation(p_agency);
END; $$;
--> statement-breakpoint
-- New agencies and client accounts get their chats straight away.
CREATE FUNCTION app.comm_on_agency_created() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM app.comm_team_conversation(NEW.id);
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER comm_agency_created AFTER INSERT ON public.agencies FOR EACH ROW EXECUTE FUNCTION app.comm_on_agency_created();
--> statement-breakpoint
CREATE FUNCTION app.comm_on_sub_account_created() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM app.comm_client_conversation(NEW.id);
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER comm_sub_account_created AFTER INSERT ON public.sub_accounts FOR EACH ROW EXECUTE FUNCTION app.comm_on_sub_account_created();
--> statement-breakpoint
-- A DM between the caller and another active member of the same agency (made if missing).
CREATE FUNCTION app.comm_open_dm(p_agency uuid, p_other_user uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_a uuid;
  v_b uuid;
  v_id uuid;
BEGIN
  IF v_uid IS NULL OR p_other_user IS NULL OR p_other_user = v_uid THEN RAISE EXCEPTION 'pick a teammate' USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.agency_id = p_agency AND m.user_id = v_uid AND m.sub_account_id IS NULL AND m.status = 'active')
     OR NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.agency_id = p_agency AND m.user_id = p_other_user AND m.sub_account_id IS NULL AND m.status = 'active') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  v_a := least(v_uid, p_other_user);
  v_b := greatest(v_uid, p_other_user);
  SELECT id INTO v_id FROM public.comm_conversations WHERE kind = 'dm' AND agency_id = p_agency AND dm_user_a = v_a AND dm_user_b = v_b;
  IF v_id IS NULL THEN
    INSERT INTO public.comm_conversations (agency_id, kind, dm_user_a, dm_user_b, created_by) VALUES (p_agency, 'dm', v_a, v_b, v_uid)
    ON CONFLICT DO NOTHING RETURNING id INTO v_id;
    IF v_id IS NULL THEN SELECT id INTO v_id FROM public.comm_conversations WHERE kind = 'dm' AND agency_id = p_agency AND dm_user_a = v_a AND dm_user_b = v_b; END IF;
  END IF;
  PERFORM app.comm_add_default_topic(v_id);
  RETURN v_id;
END; $$;
--> statement-breakpoint

-- ── Internal groups (the agency's owners) ────────────────────────────────────────────────────────────────────────
CREATE FUNCTION app.comm_clean_name(p_name text, p_max int) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT nullif(left(btrim(regexp_replace(regexp_replace(coalesce(p_name, ''), '^[\s#]+', ''), '\s+', ' ', 'g')), p_max), '');
$$;
--> statement-breakpoint
CREATE FUNCTION app.comm_set_group_members(p_group uuid, p_members uuid[]) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record;
BEGIN
  SELECT * INTO c FROM public.comm_conversations WHERE id = p_group AND kind = 'internal_group';
  IF NOT FOUND OR NOT app.comm_can_manage_groups(c.agency_id) THEN RAISE EXCEPTION 'only the agency owner can manage groups' USING ERRCODE = '42501'; END IF;
  -- Only active members of the agency can be in a group.
  DELETE FROM public.comm_conversation_members g
  WHERE g.conversation_id = p_group AND g.role <> 'setting' AND NOT (g.user_id = ANY (coalesce(p_members, '{}')));
  INSERT INTO public.comm_conversation_members (conversation_id, user_id, agency_id, role)
  SELECT p_group, m.user_id, c.agency_id, 'member'
  FROM (SELECT DISTINCT unnest(coalesce(p_members, '{}')) AS user_id) u
  JOIN public.memberships m ON m.user_id = u.user_id AND m.agency_id = c.agency_id AND m.sub_account_id IS NULL AND m.status = 'active'
  ON CONFLICT (conversation_id, user_id) DO UPDATE SET role = CASE WHEN public.comm_conversation_members.role = 'setting' THEN 'member' ELSE public.comm_conversation_members.role END;
  PERFORM app.comm_ping(p_group, NULL);
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.comm_create_group(p_agency uuid, p_name text, p_members uuid[]) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_name text := app.comm_clean_name(p_name, 60);
  v_id uuid;
BEGIN
  IF NOT app.comm_can_manage_groups(p_agency) THEN RAISE EXCEPTION 'only the agency owner can make groups' USING ERRCODE = '42501'; END IF;
  IF v_name IS NULL THEN RAISE EXCEPTION 'give the group a name' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.comm_conversations (agency_id, kind, name, created_by) VALUES (p_agency, 'internal_group', v_name, auth.uid()) RETURNING id INTO v_id;
  PERFORM app.comm_add_default_topic(v_id);
  PERFORM app.comm_set_group_members(v_id, p_members);
  RETURN v_id;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.comm_update_group(p_group uuid, p_name text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c record;
  v_name text := app.comm_clean_name(p_name, 60);
BEGIN
  SELECT * INTO c FROM public.comm_conversations WHERE id = p_group AND kind = 'internal_group';
  IF NOT FOUND OR NOT app.comm_can_manage_groups(c.agency_id) THEN RAISE EXCEPTION 'only the agency owner can manage groups' USING ERRCODE = '42501'; END IF;
  IF v_name IS NULL THEN RAISE EXCEPTION 'give the group a name' USING ERRCODE = '22023'; END IF;
  UPDATE public.comm_conversations SET name = v_name WHERE id = p_group;
  PERFORM app.comm_ping(p_group, NULL);
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.comm_archive_group(p_group uuid, p_archived boolean DEFAULT true) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record;
BEGIN
  SELECT * INTO c FROM public.comm_conversations WHERE id = p_group AND kind = 'internal_group';
  IF NOT FOUND OR NOT app.comm_can_manage_groups(c.agency_id) THEN RAISE EXCEPTION 'only the agency owner can manage groups' USING ERRCODE = '42501'; END IF;
  UPDATE public.comm_conversations SET archived_at = CASE WHEN p_archived THEN coalesce(archived_at, now()) END WHERE id = p_group;
  PERFORM app.comm_ping(p_group, NULL);
END; $$;
--> statement-breakpoint
-- The agency's groups: every one for its owners (to manage), else the caller's own. Members by id.
CREATE FUNCTION app.comm_list_groups(p_agency uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', c.id, 'name', c.name, 'archived', c.archived_at IS NOT NULL, 'created_at', c.created_at,
      'members', coalesce((SELECT jsonb_agg(g.user_id ORDER BY g.joined_at) FROM public.comm_conversation_members g WHERE g.conversation_id = c.id AND g.role <> 'setting'), '[]'::jsonb),
      'is_member', EXISTS (SELECT 1 FROM public.comm_conversation_members g WHERE g.conversation_id = c.id AND g.user_id = auth.uid() AND g.role <> 'setting'))
    ORDER BY c.archived_at NULLS FIRST, lower(c.name)), '[]'::jsonb)
  FROM public.comm_conversations c
  WHERE c.agency_id = p_agency AND c.kind = 'internal_group' AND app.is_agency_member(p_agency)
    AND (app.comm_can_manage_groups(p_agency) OR EXISTS (SELECT 1 FROM public.comm_conversation_members g WHERE g.conversation_id = c.id AND g.user_id = auth.uid() AND g.role <> 'setting'));
$$;
--> statement-breakpoint
-- Mute a conversation (no push unless you're @mentioned).
CREATE FUNCTION app.comm_set_muted(p_conversation uuid, p_muted boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.comm_can_read_conversation(p_conversation) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  INSERT INTO public.comm_conversation_members (conversation_id, user_id, agency_id, role, muted)
  SELECT c.id, auth.uid(), c.agency_id, 'setting', p_muted FROM public.comm_conversations c WHERE c.id = p_conversation
  ON CONFLICT (conversation_id, user_id) DO UPDATE SET muted = EXCLUDED.muted;
END; $$;
--> statement-breakpoint

-- ── Topics ───────────────────────────────────────────────────────────────────────────────────────────────────────
-- In a client's chat only the agency's operators manage topics; in Internal Team and groups their members do. DMs have none.
CREATE FUNCTION app.comm_can_manage_topics(p_conversation uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((
    SELECT CASE c.kind WHEN 'client' THEN app.comm_is_operator(c.id) AND app.comm_can_post(c.id)
                       WHEN 'dm' THEN false
                       ELSE app.comm_can_post(c.id) END
    FROM public.comm_conversations c WHERE c.id = p_conversation), false);
$$;
--> statement-breakpoint
-- The Library folder for a client chat's uploads in one topic: "Chat Uploads / # <Topic>" (made if missing).
CREATE FUNCTION app.comm_upload_folder(p_topic uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  t record;
  v_root uuid;
  v_id uuid;
  v_name text;
BEGIN
  SELECT tp.name, c.agency_id, c.sub_account_id INTO t
  FROM public.comm_topics tp JOIN public.comm_conversations c ON c.id = tp.conversation_id
  WHERE tp.id = p_topic AND c.kind = 'client';
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT id INTO v_root FROM public.media_folders WHERE sub_account_id = t.sub_account_id AND parent_id IS NULL AND lower(name) = 'chat uploads' ORDER BY created_at LIMIT 1;
  IF v_root IS NULL THEN
    BEGIN
      INSERT INTO public.media_folders (agency_id, sub_account_id, name, position, created_by)
      VALUES (t.agency_id, t.sub_account_id, 'Chat Uploads', 900, auth.uid()) RETURNING id INTO v_root;
    EXCEPTION WHEN unique_violation THEN
      SELECT id INTO v_root FROM public.media_folders WHERE sub_account_id = t.sub_account_id AND parent_id IS NULL AND lower(name) = 'chat uploads' ORDER BY created_at LIMIT 1;
    END;
  END IF;
  v_name := left('# ' || t.name, 80);
  SELECT id INTO v_id FROM public.media_folders WHERE sub_account_id = t.sub_account_id AND parent_id = v_root AND lower(name) = lower(v_name) ORDER BY created_at LIMIT 1;
  IF v_id IS NULL THEN
    BEGIN
      INSERT INTO public.media_folders (agency_id, sub_account_id, parent_id, name, created_by)
      VALUES (t.agency_id, t.sub_account_id, v_root, v_name, auth.uid()) RETURNING id INTO v_id;
    EXCEPTION WHEN unique_violation THEN
      SELECT id INTO v_id FROM public.media_folders WHERE sub_account_id = t.sub_account_id AND parent_id = v_root AND lower(name) = lower(v_name) ORDER BY created_at LIMIT 1;
    END;
  END IF;
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- Callable: the folder for uploads, for someone who can post in that topic's client chat.
CREATE FUNCTION app.comm_chat_upload_folder(p_topic uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_conv uuid;
BEGIN
  SELECT conversation_id INTO v_conv FROM public.comm_topics WHERE id = p_topic AND archived_at IS NULL;
  IF v_conv IS NULL OR NOT app.comm_can_post(v_conv) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  RETURN app.comm_upload_folder(p_topic);
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.comm_create_topic(p_conversation uuid, p_name text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_name text := app.comm_clean_name(replace(p_name, '/', '-'), 40);
  v_id uuid;
BEGIN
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
CREATE FUNCTION app.comm_rename_topic(p_topic uuid, p_name text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  t record;
  v_name text := app.comm_clean_name(replace(p_name, '/', '-'), 40);
  v_root uuid;
BEGIN
  SELECT tp.*, c.kind, c.sub_account_id INTO t FROM public.comm_topics tp JOIN public.comm_conversations c ON c.id = tp.conversation_id WHERE tp.id = p_topic;
  IF NOT FOUND OR NOT app.comm_can_manage_topics(t.conversation_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF t.is_default THEN RAISE EXCEPTION 'General can''t be renamed' USING ERRCODE = '22023'; END IF;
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
CREATE FUNCTION app.comm_archive_topic(p_topic uuid, p_archived boolean DEFAULT true) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE t record;
BEGIN
  SELECT * INTO t FROM public.comm_topics WHERE id = p_topic;
  IF NOT FOUND OR NOT app.comm_can_manage_topics(t.conversation_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF t.is_default THEN RAISE EXCEPTION 'General can''t be archived' USING ERRCODE = '22023'; END IF;
  BEGIN
    UPDATE public.comm_topics SET archived_at = CASE WHEN p_archived THEN coalesce(archived_at, now()) END WHERE id = p_topic;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'there''s already a topic with that name' USING ERRCODE = '23505';
  END;
END; $$;
--> statement-breakpoint

-- ── Messages ─────────────────────────────────────────────────────────────────────────────────────────────────────
-- Posts a message (or a thread reply) with its files. p_files: [{bucket, storage, path, name, mime, size, width, height}],
-- already stored and checked by their bytes on the server. In a client's chat each file becomes a Library file in
-- "Chat Uploads / # <Topic>"; in internal chats it stays under the agency's own prefix.
CREATE FUNCTION app.comm_post_message(p_topic uuid, p_body text, p_parent uuid DEFAULT NULL, p_also_in_topic boolean DEFAULT false,
  p_mentions uuid[] DEFAULT '{}', p_files jsonb DEFAULT '[]') RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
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
  SELECT coalesce(array_agg(DISTINCT u), '{}') INTO v_mentions
  FROM unnest(coalesce(p_mentions, '{}')) u WHERE u <> v_uid AND u IN (SELECT p.user_id FROM app.comm_participant_ids(t.conversation_id) p);

  INSERT INTO public.comm_messages (conversation_id, topic_id, agency_id, sub_account_id, author_user_id, kind, body, parent_id, also_in_topic, mentions)
  VALUES (t.conversation_id, p_topic, t.agency_id, t.sub_account_id, v_uid, 'user', v_body, v_parent, v_parent IS NOT NULL AND coalesce(p_also_in_topic, false), v_mentions)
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
-- Edit or delete your own message (a deleted one shows "This message was deleted"; its Library files stay).
CREATE FUNCTION app.comm_edit_message(p_message uuid, p_body text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  m record;
  v_body text := btrim(coalesce(p_body, ''), E' \t\r\n');
BEGIN
  SELECT * INTO m FROM public.comm_messages WHERE id = p_message;
  IF NOT FOUND OR m.kind <> 'user' OR m.author_user_id IS DISTINCT FROM auth.uid() OR m.deleted_at IS NOT NULL OR NOT app.comm_can_post(m.conversation_id) THEN
    RAISE EXCEPTION 'you can only edit your own messages' USING ERRCODE = '42501';
  END IF;
  IF length(v_body) > 5000 THEN RAISE EXCEPTION 'messages can be up to 5000 characters' USING ERRCODE = '22023'; END IF;
  IF v_body = '' AND NOT EXISTS (SELECT 1 FROM public.comm_attachments a WHERE a.message_id = p_message) THEN RAISE EXCEPTION 'write a message' USING ERRCODE = '22023'; END IF;
  UPDATE public.comm_messages SET body = v_body, edited_at = now() WHERE id = p_message AND body IS DISTINCT FROM v_body;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.comm_delete_message(p_message uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE m record;
BEGIN
  SELECT * INTO m FROM public.comm_messages WHERE id = p_message;
  IF NOT FOUND OR m.kind <> 'user' OR m.author_user_id IS DISTINCT FROM auth.uid() OR NOT app.comm_can_read_conversation(m.conversation_id) THEN
    RAISE EXCEPTION 'you can only delete your own messages' USING ERRCODE = '42501';
  END IF;
  UPDATE public.comm_messages SET body = '', mentions = '{}', deleted_at = coalesce(deleted_at, now()) WHERE id = p_message;
END; $$;
--> statement-breakpoint
-- Moves a message (with its whole thread) to another topic of the same conversation and leaves a line in the old
-- topic. Client chats: the agency's operators only. Library files in the old topic's "Chat Uploads" folder follow.
CREATE FUNCTION app.comm_move_message(p_message uuid, p_to_topic uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  m record;
  v_from record;
  v_to record;
  v_from_folder uuid;
  v_to_folder uuid;
  v_root uuid;
  v_line uuid;
BEGIN
  SELECT * INTO m FROM public.comm_messages WHERE id = p_message;
  IF NOT FOUND OR NOT app.comm_can_manage_topics(m.conversation_id) THEN RAISE EXCEPTION 'only the agency team can move messages' USING ERRCODE = '42501'; END IF;
  IF m.kind <> 'user' THEN RAISE EXCEPTION 'that message can''t be moved' USING ERRCODE = '22023'; END IF;
  IF m.parent_id IS NOT NULL THEN RAISE EXCEPTION 'move the thread''s first message instead' USING ERRCODE = '22023'; END IF;
  SELECT * INTO v_from FROM public.comm_topics WHERE id = m.topic_id;
  SELECT * INTO v_to FROM public.comm_topics WHERE id = p_to_topic AND conversation_id = m.conversation_id AND archived_at IS NULL;
  IF v_to.id IS NULL THEN RAISE EXCEPTION 'pick another topic in this chat' USING ERRCODE = '22023'; END IF;
  IF v_to.id = v_from.id THEN RAISE EXCEPTION 'it''s already in that topic' USING ERRCODE = '22023'; END IF;

  UPDATE public.comm_messages SET topic_id = v_to.id, moved_from_topic_id = v_from.id, moved_by = v_uid, moved_at = now()
  WHERE id = p_message OR parent_id = p_message;

  INSERT INTO public.comm_messages (conversation_id, topic_id, agency_id, sub_account_id, author_user_id, kind, body, system_event)
  VALUES (m.conversation_id, v_from.id, m.agency_id, m.sub_account_id, NULL, 'system', '',
    jsonb_build_object('type', 'moved', 'by', v_uid, 'by_name', app.comm_person_name(v_uid), 'from_topic', v_from.id, 'from_name', v_from.name,
      'to_topic', v_to.id, 'to_name', v_to.name, 'message_id', p_message))
  RETURNING id INTO v_line;

  -- The files' Library folder: from "# <old>" to "# <new>" (only files still in the old topic's folder).
  IF m.sub_account_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.comm_attachments a JOIN public.comm_messages x ON x.id = a.message_id
      WHERE (x.id = p_message OR x.parent_id = p_message) AND a.media_asset_id IS NOT NULL) THEN
    SELECT id INTO v_root FROM public.media_folders WHERE sub_account_id = m.sub_account_id AND parent_id IS NULL AND lower(name) = 'chat uploads' ORDER BY created_at LIMIT 1;
    SELECT id INTO v_from_folder FROM public.media_folders WHERE sub_account_id = m.sub_account_id AND parent_id = v_root AND lower(name) = lower(left('# ' || v_from.name, 80)) LIMIT 1;
    IF v_from_folder IS NOT NULL THEN
      v_to_folder := app.comm_upload_folder(v_to.id);
      UPDATE public.media_assets ma SET folder_id = v_to_folder
      FROM public.comm_attachments a JOIN public.comm_messages x ON x.id = a.message_id
      WHERE (x.id = p_message OR x.parent_id = p_message) AND ma.id = a.media_asset_id AND ma.folder_id = v_from_folder;
    END IF;
  END IF;
  RETURN v_line;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.comm_mark_read(p_topic uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_conv uuid;
BEGIN
  SELECT conversation_id INTO v_conv FROM public.comm_topics WHERE id = p_topic;
  IF v_conv IS NULL OR NOT app.comm_can_read_conversation(v_conv) THEN RETURN; END IF;
  INSERT INTO public.comm_reads (user_id, topic_id, conversation_id, last_read_at) VALUES (auth.uid(), p_topic, v_conv, now())
  ON CONFLICT (user_id, topic_id) DO UPDATE SET last_read_at = now();
END; $$;
--> statement-breakpoint

-- ── People, presence and typing ──────────────────────────────────────────────────────────────────────────────────
-- The people in a conversation (and anyone who posted in it before), with their side and label for the chat:
-- "<Agency> · Account Manager" (the operator of the client's latest project) or "<Agency> · <role>", "Client · <role>".
CREATE FUNCTION app.comm_people(p_conversation uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c record;
  v_manager uuid;
  v_agency_name text;
BEGIN
  IF NOT app.comm_can_read_conversation(p_conversation) THEN RETURN '[]'::jsonb; END IF;
  SELECT * INTO c FROM public.comm_conversations WHERE id = p_conversation;
  SELECT a.name INTO v_agency_name FROM public.agencies a WHERE a.id = c.agency_id;
  IF c.kind = 'client' THEN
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
        WHEN x.side = 'client' THEN 'Client · ' || coalesce((SELECT r.name FROM public.memberships m JOIN public.roles r ON r.id = m.role_id
          WHERE m.user_id = x.user_id AND m.sub_account_id = c.sub_account_id LIMIT 1), 'Team')
        WHEN x.side = 'agency' THEN coalesce(v_agency_name, 'Agency') || ' · ' || CASE WHEN x.user_id = v_manager THEN 'Account Manager'
          ELSE coalesce((SELECT r.name FROM public.memberships m JOIN public.roles r ON r.id = m.role_id
            WHERE m.user_id = x.user_id AND m.agency_id = c.agency_id AND m.sub_account_id IS NULL LIMIT 1), 'Team') END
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
-- A heartbeat every 30 s while the hub or Team Chat is open: online dots, and no push for the topic being looked at.
CREATE FUNCTION app.comm_heartbeat(p_agency uuid, p_active_topic uuid DEFAULT NULL) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_topic uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.user_id = auth.uid() AND m.agency_id = p_agency AND m.status = 'active') THEN RETURN; END IF;
  IF p_active_topic IS NOT NULL THEN
    SELECT t.id INTO v_topic FROM public.comm_topics t WHERE t.id = p_active_topic AND app.comm_can_read_conversation(t.conversation_id);
  END IF;
  INSERT INTO public.comm_presence (user_id, agency_id, last_seen_at, active_topic_id) VALUES (auth.uid(), p_agency, now(), v_topic)
  ON CONFLICT (user_id) DO UPDATE SET agency_id = EXCLUDED.agency_id, last_seen_at = now(), active_topic_id = EXCLUDED.active_topic_id;
END; $$;
--> statement-breakpoint
-- "… is typing": a ping with only the person's id and the topic (names come from the people list).
CREATE FUNCTION app.comm_typing(p_topic uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_conv uuid;
BEGIN
  SELECT conversation_id INTO v_conv FROM public.comm_topics WHERE id = p_topic;
  IF v_conv IS NULL OR NOT app.comm_can_post(v_conv) OR to_regprocedure('realtime.send(jsonb, text, text, boolean)') IS NULL THEN RETURN; END IF;
  BEGIN
    EXECUTE 'SELECT realtime.send($1, $2, $3, false)'
      USING jsonb_build_object('user_id', auth.uid(), 'topic_id', p_topic, 'at', now()), 'typing', 'comm-' || v_conv::text;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
END; $$;
--> statement-breakpoint

-- ── The hub's rail and search ────────────────────────────────────────────────────────────────────────────────────
-- Internal: a conversation's newest visible message and the caller's unread count.
CREATE FUNCTION app.comm_summary(p_conversation uuid, p_user uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'last', (
      SELECT jsonb_build_object('body', left(regexp_replace(m.body, '\s+', ' ', 'g'), 140), 'at', m.created_at,
        'author', CASE WHEN m.author_user_id IS NULL THEN NULL WHEN m.author_user_id = p_user THEN 'You' ELSE app.comm_person_name(m.author_user_id) END,
        'topic', CASE WHEN t.is_default THEN NULL ELSE t.name END,
        'files', (SELECT count(*) FROM public.comm_attachments a WHERE a.message_id = m.id),
        'deleted', m.deleted_at IS NOT NULL)
      FROM public.comm_messages m JOIN public.comm_topics t ON t.id = m.topic_id
      WHERE m.conversation_id = p_conversation AND m.kind = 'user' AND (m.parent_id IS NULL OR m.also_in_topic)
      ORDER BY m.created_at DESC LIMIT 1),
    'unread', (
      SELECT count(*) FROM public.comm_messages m
      LEFT JOIN public.comm_reads r ON r.user_id = p_user AND r.topic_id = m.topic_id
      WHERE m.conversation_id = p_conversation AND m.kind = 'user' AND m.deleted_at IS NULL
        AND m.author_user_id IS DISTINCT FROM p_user AND m.created_at > coalesce(r.last_read_at, '-infinity'::timestamptz)));
$$;
--> statement-breakpoint
-- Everything the agency hub's left rail shows, in one call: Internal Team, the caller's groups, every teammate (DMs),
-- and every client account (newest message first). Agency members only.
CREATE FUNCTION app.comm_hub_rail(p_agency uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_team uuid;
BEGIN
  IF v_uid IS NULL OR NOT app.is_agency_member(p_agency) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  v_team := app.comm_team_conversation(p_agency);
  RETURN jsonb_build_object(
    'me', v_uid,
    'can_manage_groups', app.comm_can_manage_groups(p_agency),
    'team', (SELECT jsonb_build_object('conversation_id', c.id, 'last_message_at', c.last_message_at,
        'members', (SELECT count(*) FROM public.memberships m WHERE m.agency_id = p_agency AND m.sub_account_id IS NULL AND m.status = 'active'))
        || app.comm_summary(c.id, v_uid)
      FROM public.comm_conversations c WHERE c.id = v_team),
    'groups', coalesce((
      SELECT jsonb_agg(jsonb_build_object('conversation_id', c.id, 'name', c.name, 'last_message_at', c.last_message_at,
          'members', (SELECT count(*) FROM app.comm_participant_ids(c.id)))
          || app.comm_summary(c.id, v_uid) ORDER BY c.last_message_at DESC NULLS LAST, lower(c.name))
      FROM public.comm_conversations c
      WHERE c.agency_id = p_agency AND c.kind = 'internal_group' AND c.archived_at IS NULL
        AND EXISTS (SELECT 1 FROM public.comm_conversation_members g WHERE g.conversation_id = c.id AND g.user_id = v_uid AND g.role <> 'setting')), '[]'::jsonb),
    'teammates', coalesce((
      SELECT jsonb_agg(jsonb_build_object('user_id', u.user_id, 'name', app.comm_person_name(u.user_id), 'conversation_id', d.id,
          'last_message_at', d.last_message_at,
          'online', coalesce((SELECT pz.last_seen_at > now() - interval '90 seconds' FROM public.comm_presence pz WHERE pz.user_id = u.user_id), false))
          || CASE WHEN d.id IS NULL THEN jsonb_build_object('last', NULL, 'unread', 0) ELSE app.comm_summary(d.id, v_uid) END
          ORDER BY d.last_message_at DESC NULLS LAST, lower(app.comm_person_name(u.user_id)))
      FROM (SELECT DISTINCT m.user_id FROM public.memberships m WHERE m.agency_id = p_agency AND m.sub_account_id IS NULL AND m.status = 'active' AND m.user_id <> v_uid) u
      LEFT JOIN public.comm_conversations d ON d.kind = 'dm' AND d.agency_id = p_agency
        AND d.dm_user_a = least(v_uid, u.user_id) AND d.dm_user_b = greatest(v_uid, u.user_id)), '[]'::jsonb),
    'clients', coalesce((
      SELECT jsonb_agg(jsonb_build_object('sub_account_id', s.id, 'name', s.name, 'conversation_id', c.id, 'last_message_at', c.last_message_at,
          'mine', EXISTS (SELECT 1 FROM public.projects pr WHERE pr.sub_account_id = s.id AND pr.operator_id = v_uid AND pr.status <> 'archived'))
          || CASE WHEN c.id IS NULL THEN jsonb_build_object('last', NULL, 'unread', 0) ELSE app.comm_summary(c.id, v_uid) END
          ORDER BY c.last_message_at DESC NULLS LAST, lower(s.name))
      FROM public.sub_accounts s
      LEFT JOIN public.comm_conversations c ON c.kind = 'client' AND c.sub_account_id = s.id
      WHERE s.agency_id = p_agency AND s.deleted_at IS NULL), '[]'::jsonb));
END; $$;
--> statement-breakpoint
-- Messages the caller can read in the agency's chats, matching every word (as prefixes). Agency members only.
CREATE FUNCTION app.comm_search(p_agency uuid, p_query text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_q tsquery;
  v_words text;
BEGIN
  IF v_uid IS NULL OR NOT app.is_agency_member(p_agency) THEN RETURN '[]'::jsonb; END IF;
  SELECT string_agg(quote_literal(w) || ':*', ' & ') INTO v_words
  FROM (SELECT regexp_replace(lower(x), '[^[:alnum:]]', '', 'g') AS w FROM regexp_split_to_table(left(coalesce(p_query, ''), 200), '\s+') x) y
  WHERE length(w) > 0;
  IF v_words IS NULL THEN RETURN '[]'::jsonb; END IF;
  v_q := to_tsquery('simple', v_words);
  RETURN coalesce((
    SELECT jsonb_agg(r ORDER BY r ->> 'at' DESC) FROM (
      SELECT jsonb_build_object('message_id', m.id, 'conversation_id', c.id, 'kind', c.kind, 'sub_account_id', c.sub_account_id,
        'name', CASE c.kind WHEN 'client' THEN (SELECT s.name FROM public.sub_accounts s WHERE s.id = c.sub_account_id)
                            WHEN 'internal_team' THEN 'Internal Team'
                            WHEN 'internal_group' THEN c.name
                            ELSE app.comm_person_name(CASE WHEN c.dm_user_a = v_uid THEN c.dm_user_b ELSE c.dm_user_a END) END,
        'other_user', CASE WHEN c.kind = 'dm' THEN CASE WHEN c.dm_user_a = v_uid THEN c.dm_user_b ELSE c.dm_user_a END END,
        'topic_id', m.topic_id, 'topic', t.name, 'thread', m.parent_id,
        'snippet', left(regexp_replace(m.body, '\s+', ' ', 'g'), 160), 'author', app.comm_person_name(m.author_user_id), 'at', m.created_at) AS r
      FROM public.comm_messages m
      JOIN public.comm_conversations c ON c.id = m.conversation_id
      JOIN public.comm_topics t ON t.id = m.topic_id
      WHERE c.agency_id = p_agency AND m.kind = 'user' AND m.deleted_at IS NULL
        AND to_tsvector('simple', m.body) @@ v_q
        AND (c.kind IN ('client', 'internal_team')
          OR (c.kind = 'internal_group' AND EXISTS (SELECT 1 FROM public.comm_conversation_members g WHERE g.conversation_id = c.id AND g.user_id = v_uid AND g.role <> 'setting'))
          OR (c.kind = 'dm' AND v_uid IN (c.dm_user_a, c.dm_user_b)))
      ORDER BY m.created_at DESC
      LIMIT 20) q), '[]'::jsonb);
END; $$;
--> statement-breakpoint

-- ── Push notifications (the every-minute tick, app_service) ─────────────────────────────────────────────────────
-- New messages' notifications: everyone in the conversation except the author, minus muted people (unless
-- @mentioned) and anyone looking at that topic right now. A thread reply (not also sent to the topic) goes to the
-- thread's people and @mentions. Same shape as app.push_due; devices' keys never leave the server.
CREATE FUNCTION app.comm_push_due(p_limit int) RETURNS TABLE (kind text, user_id uuid, title text, body text, link text, tag text, subs jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE v_limit int := greatest(1, least(coalesce(p_limit, 100), 500));
BEGIN
  UPDATE public.comm_push_queue SET claimed_at = now() WHERE claimed_at IS NULL AND created_at <= now() - interval '1 hour';
  DELETE FROM public.comm_push_queue WHERE claimed_at < now() - interval '1 day';
  RETURN QUERY
  WITH claimed AS (
    UPDATE public.comm_push_queue q SET claimed_at = now()
    WHERE q.message_id IN (
      SELECT x.message_id FROM public.comm_push_queue x
      WHERE x.claimed_at IS NULL AND x.created_at <= now() - interval '2 seconds'
      ORDER BY x.created_at LIMIT v_limit FOR UPDATE SKIP LOCKED)
    RETURNING q.message_id),
  msgs AS (
    SELECT m.*, c.kind AS ckind, c.name AS cname, c.sub_account_id AS csub, t.name AS tname, t.is_default AS tdefault,
      (SELECT s.name FROM public.sub_accounts s WHERE s.id = c.sub_account_id) AS client_name,
      app.comm_person_name(m.author_user_id) AS author_name,
      EXISTS (SELECT 1 FROM public.comm_attachments a WHERE a.message_id = m.id) AS has_files
    FROM claimed q
    JOIN public.comm_messages m ON m.id = q.message_id
    JOIN public.comm_conversations c ON c.id = m.conversation_id
    JOIN public.comm_topics t ON t.id = m.topic_id
    WHERE m.deleted_at IS NULL AND m.kind = 'user'),
  rcpt AS (
    SELECT m.id AS mid, p.user_id AS uid, p.side
    FROM msgs m CROSS JOIN LATERAL app.comm_participant_ids(m.conversation_id) p
    WHERE p.user_id IS DISTINCT FROM m.author_user_id
      AND (m.parent_id IS NULL OR m.also_in_topic OR p.user_id = ANY (m.mentions)
        OR EXISTS (SELECT 1 FROM public.comm_messages r WHERE (r.id = m.parent_id OR r.parent_id = m.parent_id) AND r.author_user_id = p.user_id))
      AND (p.user_id = ANY (m.mentions) OR NOT EXISTS (
        SELECT 1 FROM public.comm_conversation_members g WHERE g.conversation_id = m.conversation_id AND g.user_id = p.user_id AND g.muted))
      AND NOT EXISTS (SELECT 1 FROM public.comm_presence pz WHERE pz.user_id = p.user_id AND pz.active_topic_id = m.topic_id AND pz.last_seen_at > now() - interval '90 seconds')
      AND EXISTS (SELECT 1 FROM public.push_subscriptions s WHERE s.user_id = p.user_id))
  SELECT 'comm'::text, r.uid,
    left(CASE m.ckind
      WHEN 'client' THEN coalesce(m.client_name, 'Client') || ' · #' || m.tname
      WHEN 'internal_team' THEN 'Internal Team' || CASE WHEN m.tdefault THEN '' ELSE ' · #' || m.tname END
      WHEN 'internal_group' THEN coalesce(m.cname, 'Group') || CASE WHEN m.tdefault THEN '' ELSE ' · #' || m.tname END
      ELSE m.author_name END, 200),
    left(CASE WHEN m.ckind = 'dm' THEN '' ELSE m.author_name || ': ' END
      || CASE WHEN m.body = '' AND m.has_files THEN 'Sent a file' ELSE left(regexp_replace(m.body, '\s+', ' ', 'g'), 140) END, 300),
    CASE WHEN r.side = 'client' THEN '/s/' || m.csub || '/team-chat?topic=' || m.topic_id
      ELSE '/agency/' || m.agency_id || '/chat?' || CASE m.ckind
        WHEN 'client' THEN 'c=' || m.csub
        WHEN 'internal_team' THEN 'team=internal'
        WHEN 'internal_group' THEN 'team=group:' || m.conversation_id
        ELSE 'team=dm:' || m.author_user_id END || '&topic=' || m.topic_id END
      || CASE WHEN m.parent_id IS NOT NULL THEN '&thread=' || m.parent_id ELSE '' END,
    'comm-' || m.conversation_id,
    (SELECT jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)) FROM public.push_subscriptions s WHERE s.user_id = r.uid)
  FROM rcpt r JOIN msgs m ON m.id = r.mid;
END; $$;
--> statement-breakpoint

-- ── Grants ───────────────────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION
  app.comm_can_read_conversation(uuid), app.comm_can_post(uuid), app.comm_is_operator(uuid), app.comm_can_manage_groups(uuid),
  app.comm_participant_ids(uuid), app.comm_person_name(uuid), app.comm_ping(uuid, uuid), app.comm_on_message(), app.comm_on_topic(),
  app.comm_on_media_deleted(), app.comm_add_default_topic(uuid), app.comm_client_conversation(uuid), app.comm_team_conversation(uuid),
  app.comm_ensure_client_conversation(uuid), app.comm_ensure_internal_team(uuid), app.comm_on_agency_created(), app.comm_on_sub_account_created(),
  app.comm_open_dm(uuid, uuid), app.comm_clean_name(text, int), app.comm_set_group_members(uuid, uuid[]), app.comm_create_group(uuid, text, uuid[]),
  app.comm_update_group(uuid, text), app.comm_archive_group(uuid, boolean), app.comm_list_groups(uuid), app.comm_set_muted(uuid, boolean),
  app.comm_can_manage_topics(uuid), app.comm_upload_folder(uuid), app.comm_chat_upload_folder(uuid), app.comm_create_topic(uuid, text),
  app.comm_rename_topic(uuid, text), app.comm_archive_topic(uuid, boolean), app.comm_post_message(uuid, text, uuid, boolean, uuid[], jsonb),
  app.comm_edit_message(uuid, text), app.comm_delete_message(uuid), app.comm_move_message(uuid, uuid), app.comm_mark_read(uuid),
  app.comm_people(uuid), app.comm_heartbeat(uuid, uuid), app.comm_typing(uuid), app.comm_summary(uuid, uuid), app.comm_hub_rail(uuid),
  app.comm_search(uuid, text), app.comm_push_due(int)
FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app.comm_can_read_conversation(uuid), app.comm_can_post(uuid), app.comm_is_operator(uuid), app.comm_can_manage_groups(uuid),
  app.comm_ensure_client_conversation(uuid), app.comm_ensure_internal_team(uuid), app.comm_open_dm(uuid, uuid),
  app.comm_set_group_members(uuid, uuid[]), app.comm_create_group(uuid, text, uuid[]), app.comm_update_group(uuid, text),
  app.comm_archive_group(uuid, boolean), app.comm_list_groups(uuid), app.comm_set_muted(uuid, boolean), app.comm_can_manage_topics(uuid),
  app.comm_chat_upload_folder(uuid), app.comm_create_topic(uuid, text), app.comm_rename_topic(uuid, text), app.comm_archive_topic(uuid, boolean),
  app.comm_post_message(uuid, text, uuid, boolean, uuid[], jsonb), app.comm_edit_message(uuid, text), app.comm_delete_message(uuid),
  app.comm_move_message(uuid, uuid), app.comm_mark_read(uuid), app.comm_people(uuid), app.comm_heartbeat(uuid, uuid), app.comm_typing(uuid),
  app.comm_hub_rail(uuid), app.comm_search(uuid, text)
TO authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.comm_push_due(int) TO app_service;
