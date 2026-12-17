-- Messages (docs/COMMUNITY.md "Messages"): one-to-one and group conversations between portal members, Realtime pings,
-- read receipts, attachments and reports. Builds on member chat (0434/0435), which it replaces:
--
-- * The conversations live in member_threads / member_thread_members / member_thread_messages now. The old
--   member_chats rows were copied in below (same ids; there were none in production) and nothing writes the old
--   tables any more. The old functions keep their signatures and read and write the new tables, so the deployed app
--   keeps working while this migration is ahead of it, and /chats links keep working afterwards.
-- * Private to the people in them, as member chat always was: RLS is on and no policy lets the team, or anyone
--   signed in, read threads, members, messages, attachments or inboxes. Members have no Supabase session, so
--   everything goes through the app.student_message_* functions below, EXECUTE-granted to app_service only and called
--   after the signed student session, each checking that the member is in the thread (and, to send, still has access
--   to the portal). The team reads only members' reports (the community module) and counts without any content.
-- * Realtime (the live webinar's pattern, 0050): after a change the database sends a content-free "changed" ping on the
--   thread's random topic and on each member's own inbox topic; the browser refetches through the server. The thread
--   topic changes when someone leaves or is removed, so they stop hearing it. Typing goes browser to browser on the
--   thread topic, carrying only an opaque key for the person (md5 of topic and contact).

-- ── Tables: RLS, grants, triggers ─────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.member_threads ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.member_thread_members ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.member_thread_messages ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.member_message_attachments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.member_inboxes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.member_message_reports ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.member_threads, public.member_thread_members, public.member_thread_messages,
  public.member_message_attachments, public.member_inboxes FROM anon, authenticated;
--> statement-breakpoint
REVOKE ALL ON public.member_message_reports FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT ON public.member_message_reports TO authenticated;
--> statement-breakpoint
-- Reports: the team with the community module reads them; they change only through app.resolve_member_chat_report.
CREATE POLICY member_message_reports_select ON public.member_message_reports FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
-- Who started a conversation (ids and a group's name, never messages) and reports are audited, as member chat was.
CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.member_threads FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.member_message_reports FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.member_threads FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.member_message_reports FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER portal_default BEFORE INSERT ON public.member_threads FOR EACH ROW EXECUTE FUNCTION app.portal_default();
--> statement-breakpoint
CREATE TRIGGER portal_default BEFORE INSERT ON public.member_message_reports FOR EACH ROW EXECUTE FUNCTION app.portal_default();
--> statement-breakpoint

-- ── Copy member chat in (same ids, the account's first portal) ────────────────────────────────────────────────
INSERT INTO public.member_threads (id, agency_id, sub_account_id, portal_id, kind, contact_a, contact_b, last_message_at, created_at)
SELECT c.id, c.agency_id, c.sub_account_id, c.sub_account_id, 'dm', c.contact_a, c.contact_b, c.last_message_at, c.created_at
FROM public.member_chats c
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO public.member_thread_members (agency_id, sub_account_id, thread_id, contact_id, role, joined_at, last_read_at, emailed_at)
SELECT c.agency_id, c.sub_account_id, c.id, x.contact_id, 'member', c.created_at, x.read_at, x.emailed_at
FROM public.member_chats c
CROSS JOIN LATERAL (VALUES (c.contact_a, c.a_read_at, c.a_emailed_at), (c.contact_b, c.b_read_at, c.b_emailed_at)) x(contact_id, read_at, emailed_at)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO public.member_thread_messages (id, agency_id, sub_account_id, thread_id, sender_contact_id, body, kind, created_at)
SELECT m.id, m.agency_id, m.sub_account_id, m.chat_id, m.sender_contact_id, m.body, 'text', m.created_at
FROM public.member_chat_messages m
ON CONFLICT DO NOTHING;
--> statement-breakpoint

-- ── Realtime pings ────────────────────────────────────────────────────────────────────────────────────────────
-- A content-free "changed" ping on a topic; skipped where Realtime isn't installed, and a failure never blocks a write.
CREATE FUNCTION app.message_ping(p_topic text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_topic IS NULL OR to_regprocedure('realtime.send(jsonb, text, text, boolean)') IS NULL THEN RETURN; END IF;
  BEGIN
    EXECUTE 'SELECT realtime.send($1, $2, $3, false)' USING jsonb_build_object('at', now()), 'changed', p_topic;
  EXCEPTION WHEN OTHERS THEN
    NULL; -- a missed ping only delays the update until the next poll
  END;
END; $$;
--> statement-breakpoint
-- The thread's own topic, and (p_inboxes) each current member's inbox topic.
CREATE FUNCTION app.message_ping_thread(p_thread_id uuid, p_inboxes boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_topic text; r record;
BEGIN
  IF to_regprocedure('realtime.send(jsonb, text, text, boolean)') IS NULL THEN RETURN; END IF;
  SELECT realtime_topic INTO v_topic FROM public.member_threads WHERE id = p_thread_id;
  PERFORM app.message_ping('mt-' || v_topic);
  IF p_inboxes THEN
    FOR r IN SELECT i.realtime_topic FROM public.member_thread_members tm JOIN public.member_inboxes i ON i.contact_id = tm.contact_id
             WHERE tm.thread_id = p_thread_id AND tm.left_at IS NULL LOOP
      PERFORM app.message_ping('mi-' || r.realtime_topic);
    END LOOP;
  END IF;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.on_member_message_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_TABLE_NAME = 'member_thread_messages' THEN
    PERFORM app.message_ping_thread(NEW.thread_id, true);
  ELSIF NEW.last_read_at IS DISTINCT FROM OLD.last_read_at THEN
    -- Read receipts: only the thread's open views need to know.
    PERFORM app.message_ping_thread(NEW.thread_id, false);
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER live_ping AFTER INSERT OR UPDATE ON public.member_thread_messages FOR EACH ROW EXECUTE FUNCTION app.on_member_message_change();
--> statement-breakpoint
CREATE TRIGGER live_ping AFTER UPDATE OF last_read_at ON public.member_thread_members FOR EACH ROW EXECUTE FUNCTION app.on_member_message_change();
--> statement-breakpoint

-- ── Helpers ───────────────────────────────────────────────────────────────────────────────────────────────────
-- Who may start group chats in this portal (the main community's setting): everyone, team (the team's own portal
-- profiles) or off. Null when member chat is off.
CREATE FUNCTION app.member_group_mode(p_sub_account_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.member_group_chat_mode FROM public.communities c
  WHERE c.sub_account_id = p_sub_account_id AND c.portal_id = app.portal_or_first(p_sub_account_id)
    AND c.kind = 'general' AND c.status = 'published' AND c.member_chat
  LIMIT 1;
$$;
--> statement-breakpoint
-- The team's own portal profile (team in the portal), for "team only" group chats.
CREATE FUNCTION app.member_is_team(p_sub_account_id uuid, p_contact_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = p_contact_id AND c.sub_account_id = p_sub_account_id AND c.team_user_id IS NOT NULL)
      OR EXISTS (SELECT 1 FROM app.portal_people(p_sub_account_id) pp WHERE pp.contact_id = p_contact_id AND pp.team);
$$;
--> statement-breakpoint
-- Either of two members blocked the other.
CREATE FUNCTION app.members_blocked(p_a uuid, p_b uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.member_blocks b
                 WHERE (b.contact_id = p_a AND b.blocked_contact_id = p_b) OR (b.contact_id = p_b AND b.blocked_contact_id = p_a));
$$;
--> statement-breakpoint
-- A thread of this portal the member is in (not left), or null.
CREATE FUNCTION app.member_thread_of(p_sub_account_id uuid, p_me uuid, p_thread_id uuid) RETURNS public.member_threads
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT t.* FROM public.member_threads t JOIN public.member_thread_members tm ON tm.thread_id = t.id
  WHERE t.id = p_thread_id AND t.sub_account_id = p_sub_account_id AND t.portal_id = app.portal_or_first(p_sub_account_id)
    AND tm.contact_id = p_me AND tm.left_at IS NULL;
$$;
--> statement-breakpoint
-- The opaque key a member's typing pings carry in a thread.
CREATE FUNCTION app.message_typing_key(p_topic text, p_contact_id uuid) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT left(md5(p_topic || ':' || p_contact_id::text), 12);
$$;
--> statement-breakpoint
-- The member's inbox topic (made the first time it's asked for).
CREATE FUNCTION app.member_inbox_topic(p_sub_account_id uuid, p_me uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v text;
BEGIN
  SELECT realtime_topic INTO v FROM public.member_inboxes WHERE contact_id = p_me;
  IF v IS NULL THEN
    INSERT INTO public.member_inboxes (agency_id, sub_account_id, contact_id)
    SELECT c.agency_id, c.sub_account_id, c.id FROM public.contacts c WHERE c.id = p_me AND c.sub_account_id = p_sub_account_id
    ON CONFLICT (contact_id) DO NOTHING;
    SELECT realtime_topic INTO v FROM public.member_inboxes WHERE contact_id = p_me;
  END IF;
  RETURN v;
END; $$;
--> statement-breakpoint
-- An avatar for a member (their profile photo), or null.
CREATE FUNCTION app.member_avatar(p_contact_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT mp.avatar_url FROM public.member_profiles mp WHERE mp.contact_id = p_contact_id;
$$;
--> statement-breakpoint
-- A system line in a group ("Asha added Ravi"), written as the person who did it.
CREATE FUNCTION app.message_system(p_thread_id uuid, p_me uuid, p_body text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.member_thread_messages (agency_id, sub_account_id, thread_id, sender_contact_id, body, kind)
  SELECT t.agency_id, t.sub_account_id, t.id, p_me, left(p_body, 2000), 'system' FROM public.member_threads t WHERE t.id = p_thread_id;
$$;
--> statement-breakpoint
-- Checks the attachments the server hands in ([{key, name, mime, size, kind, width, height, duration_ms}], keys in the
-- sender's own folder "<account>/<contact>/", up to 10, none used before). Raises 22023 otherwise.
CREATE FUNCTION app.message_check_files(p_sub_account_id uuid, p_me uuid, p_files jsonb) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE f jsonb; v_prefix text := p_sub_account_id::text || '/' || p_me::text || '/';
BEGIN
  IF p_files IS NULL OR jsonb_typeof(p_files) <> 'array' THEN RETURN; END IF;
  IF jsonb_array_length(p_files) > 10 THEN RAISE EXCEPTION 'you can attach up to 10 files to a message' USING ERRCODE = '22023'; END IF;
  FOR f IN SELECT value FROM jsonb_array_elements(p_files) LOOP
    IF jsonb_typeof(f) <> 'object' OR left(f->>'key', length(v_prefix)) <> v_prefix OR (f->>'key') !~ '^[0-9a-f/-]+\.[a-z0-9]{1,5}$'
       OR coalesce(f->>'kind', '') NOT IN ('image', 'file', 'voice') OR coalesce(f->>'name', '') = '' OR coalesce(f->>'mime', '') = ''
       OR coalesce((f->>'size')::bigint, 0) NOT BETWEEN 1 AND 26214400 THEN
      RAISE EXCEPTION 'that file couldn''t be attached, please try again' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM public.member_message_attachments a WHERE a.storage_key = f->>'key') THEN
      RAISE EXCEPTION 'that file couldn''t be attached, please try again' USING ERRCODE = '22023';
    END IF;
  END LOOP;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.message_ping(text), app.message_ping_thread(uuid, boolean), app.on_member_message_change(),
  app.member_group_mode(uuid), app.member_is_team(uuid, uuid), app.members_blocked(uuid, uuid), app.member_thread_of(uuid, uuid, uuid),
  app.message_typing_key(text, uuid), app.member_inbox_topic(uuid, uuid), app.member_avatar(uuid), app.message_system(uuid, uuid, text),
  app.message_check_files(uuid, uuid, jsonb) FROM public, anon, authenticated;
--> statement-breakpoint

-- ── Inbox ─────────────────────────────────────────────────────────────────────────────────────────────────────
-- The member's conversations in this portal (up to 200, pinned first, then newest), with what the list shows; null
-- without portal access. DMs without any message yet are left out.
CREATE FUNCTION app.student_message_inbox(p_sub_account_id uuid, p_me uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v jsonb; v_mode text;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_me) THEN RETURN NULL; END IF;
  v_mode := app.member_group_mode(p_sub_account_id);
  IF v_mode IS NULL THEN RETURN jsonb_build_object('enabled', false, 'threads', '[]'::jsonb); END IF;
  SELECT coalesce(jsonb_agg(x ORDER BY x.pinned DESC, x.last_at DESC), '[]'::jsonb) INTO v FROM (
    SELECT t.id, t.kind,
      CASE WHEN t.kind = 'group' THEN t.title ELSE app.member_display_name(o.other) END AS title,
      o.other AS contact_id,
      CASE WHEN t.kind = 'dm' THEN app.member_avatar(o.other) END AS avatar_url,
      t.photo_key IS NOT NULL AS has_photo,
      (SELECT count(*) FROM public.member_thread_members x WHERE x.thread_id = t.id AND x.left_at IS NULL)::int AS member_count,
      CASE WHEN t.kind = 'group' THEN (
        SELECT coalesce(jsonb_agg(jsonb_build_object('contact_id', g.contact_id, 'name', app.member_display_name(g.contact_id), 'avatar_url', app.member_avatar(g.contact_id))), '[]'::jsonb)
        FROM (SELECT x.contact_id FROM public.member_thread_members x WHERE x.thread_id = t.id AND x.left_at IS NULL AND x.contact_id <> p_me ORDER BY x.joined_at, x.contact_id LIMIT 2) g)
      END AS faces,
      coalesce(lm.created_at, t.last_message_at) AS last_at,
      CASE WHEN lm.deleted_at IS NOT NULL THEN NULL ELSE left(lm.body, 120) END AS last_body,
      lm.kind AS last_kind, lm.deleted_at IS NOT NULL AS last_deleted,
      lm.sender_contact_id = p_me AS last_from_me,
      CASE WHEN lm.sender_contact_id IS NOT NULL AND lm.sender_contact_id <> p_me THEN app.member_display_name(lm.sender_contact_id) END AS last_sender,
      me.muted, me.pinned, me.archived,
      CASE WHEN t.kind = 'dm' THEN app.student_has_access(p_sub_account_id, o.other) ELSE true END AS active,
      CASE WHEN t.kind = 'dm' THEN (SELECT mp.last_active_at FROM public.member_profiles mp WHERE mp.contact_id = o.other) END AS last_active_at,
      (SELECT count(*) FROM public.member_thread_messages m WHERE m.thread_id = t.id AND m.sender_contact_id <> p_me AND m.kind <> 'system'
         AND m.deleted_at IS NULL AND m.created_at > coalesce(me.last_read_at, '-infinity') AND m.created_at >= me.joined_at)::int AS unread
    FROM public.member_thread_members me
    JOIN public.member_threads t ON t.id = me.thread_id
    CROSS JOIN LATERAL (SELECT CASE WHEN t.kind = 'dm' THEN CASE WHEN t.contact_a = p_me THEN t.contact_b ELSE t.contact_a END END AS other) o
    LEFT JOIN LATERAL (SELECT m.body, m.kind, m.sender_contact_id, m.created_at, m.deleted_at FROM public.member_thread_messages m
                       WHERE m.thread_id = t.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) lm ON true
    WHERE me.contact_id = p_me AND me.left_at IS NULL AND t.sub_account_id = p_sub_account_id
      AND t.portal_id = app.portal_or_first(p_sub_account_id) AND (t.kind = 'group' OR lm.created_at IS NOT NULL)
    ORDER BY me.pinned DESC, t.last_message_at DESC LIMIT 200) x;
  RETURN jsonb_build_object('enabled', true, 'threads', v, 'inbox_topic', app.member_inbox_topic(p_sub_account_id, p_me),
    'can_create_group', v_mode = 'everyone' OR (v_mode = 'team' AND app.member_is_team(p_sub_account_id, p_me)), 'group_mode', v_mode);
END; $$;
--> statement-breakpoint

-- ── One conversation ──────────────────────────────────────────────────────────────────────────────────────────
-- Everything a thread view needs: who's in it (names, photos, last read, last active, typing keys), whether the member
-- can send and why not, and messages: changed since p_after (new, edited or deleted; for live updates), else the 60
-- before p_before (older pages), else the latest 60; oldest first. `now` is the next p_after (a little early, so a
-- message committed late is still picked up; the browser keeps one copy of each).
CREATE FUNCTION app.student_message_thread(p_sub_account_id uuid, p_me uuid, p_thread_id uuid, p_after timestamptz, p_before timestamptz) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE t public.member_threads; me public.member_thread_members; v_other uuid; v_msgs jsonb; v_members jsonb; v_can boolean; v_why text;
  v_access boolean; v_more boolean := false;
BEGIN
  t := app.member_thread_of(p_sub_account_id, p_me, p_thread_id);
  IF t.id IS NULL OR NOT app.member_chat_on(p_sub_account_id) THEN RETURN NULL; END IF;
  SELECT * INTO me FROM public.member_thread_members WHERE thread_id = t.id AND contact_id = p_me;
  v_access := app.student_has_access(p_sub_account_id, p_me);
  IF t.kind = 'dm' THEN v_other := CASE WHEN t.contact_a = p_me THEN t.contact_b ELSE t.contact_a END; END IF;
  -- Can the member send here?
  IF NOT v_access THEN v_why := 'no_access';
  ELSIF t.kind = 'dm' AND EXISTS (SELECT 1 FROM public.member_blocks WHERE contact_id = p_me AND blocked_contact_id = v_other) THEN v_why := 'blocked_by_me';
  ELSIF t.kind = 'dm' AND EXISTS (SELECT 1 FROM public.member_blocks WHERE contact_id = v_other AND blocked_contact_id = p_me) THEN v_why := 'blocked_me';
  ELSIF t.kind = 'dm' AND NOT app.student_has_access(p_sub_account_id, v_other) THEN v_why := 'other_gone';
  END IF;
  v_can := v_why IS NULL;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'contact_id', x.contact_id, 'name', app.member_display_name(x.contact_id), 'avatar_url', app.member_avatar(x.contact_id),
      'role', x.role, 'last_read_at', x.last_read_at, 'joined_at', x.joined_at,
      'last_active_at', (SELECT mp.last_active_at FROM public.member_profiles mp WHERE mp.contact_id = x.contact_id),
      'key', app.message_typing_key(t.realtime_topic, x.contact_id), 'me', x.contact_id = p_me,
      'blocked', EXISTS (SELECT 1 FROM public.member_blocks b WHERE b.contact_id = p_me AND b.blocked_contact_id = x.contact_id),
      'team', app.member_is_team(p_sub_account_id, x.contact_id))
    ORDER BY (x.role = 'owner') DESC, (x.role = 'admin') DESC, x.joined_at, lower(app.member_display_name(x.contact_id)), x.contact_id), '[]'::jsonb)
  INTO v_members FROM public.member_thread_members x WHERE x.thread_id = t.id AND x.left_at IS NULL;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id, 'sender', m.sender_contact_id, 'mine', m.sender_contact_id = p_me, 'kind', m.kind,
      'body', CASE WHEN m.deleted_at IS NULL THEN m.body END, 'at', m.created_at, 'edited_at', m.edited_at, 'deleted', m.deleted_at IS NOT NULL,
      'reply_to', CASE WHEN m.reply_to_id IS NOT NULL THEN (
        SELECT jsonb_build_object('id', r.id, 'sender', r.sender_contact_id, 'name', app.member_display_name(r.sender_contact_id),
          'body', CASE WHEN r.deleted_at IS NULL THEN left(r.body, 140) END, 'kind', r.kind, 'deleted', r.deleted_at IS NOT NULL)
        FROM public.member_thread_messages r WHERE r.id = m.reply_to_id) END,
      'files', CASE WHEN m.deleted_at IS NULL THEN (
        SELECT coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'kind', a.kind, 'name', a.file_name, 'mime', a.mime, 'size', a.size_bytes,
          'width', a.width, 'height', a.height, 'duration_ms', a.duration_ms) ORDER BY a.created_at, a.id), '[]'::jsonb)
        FROM public.member_message_attachments a WHERE a.message_id = m.id) ELSE '[]'::jsonb END
    ) ORDER BY m.created_at, m.id), '[]'::jsonb)
  INTO v_msgs
  FROM (SELECT x.* FROM public.member_thread_messages x
        WHERE x.thread_id = t.id
          AND (p_after IS NULL OR x.created_at > p_after OR x.edited_at > p_after OR x.deleted_at > p_after)
          AND (p_after IS NOT NULL OR p_before IS NULL OR x.created_at < p_before)
        ORDER BY x.created_at DESC, x.id DESC LIMIT CASE WHEN p_after IS NULL THEN 60 ELSE 200 END) m;
  -- Older messages to load (a page of 60 was full and more are before it).
  IF p_after IS NULL THEN
    SELECT count(*) > 60 INTO v_more FROM (
      SELECT 1 FROM public.member_thread_messages x WHERE x.thread_id = t.id AND (p_before IS NULL OR x.created_at < p_before) LIMIT 61) z;
  END IF;

  RETURN jsonb_build_object(
    'id', t.id, 'kind', t.kind,
    'title', CASE WHEN t.kind = 'group' THEN t.title ELSE app.member_display_name(v_other) END,
    'has_photo', t.photo_key IS NOT NULL, 'other', v_other,
    'topic', 'mt-' || t.realtime_topic, 'my_key', app.message_typing_key(t.realtime_topic, p_me),
    'role', me.role, 'muted', me.muted, 'pinned', me.pinned, 'archived', me.archived, 'last_read_at', me.last_read_at,
    'can_send', v_can, 'why_not', v_why,
    'members', v_members, 'messages', v_msgs, 'more', coalesce(v_more, false),
    'now', now() - interval '15 seconds');
END; $$;
--> statement-breakpoint
-- The member read the thread up to now (a no-op when nothing new arrived, so it doesn't ping for nothing).
CREATE FUNCTION app.student_message_read(p_sub_account_id uuid, p_me uuid, p_thread_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE t public.member_threads;
BEGIN
  t := app.member_thread_of(p_sub_account_id, p_me, p_thread_id);
  IF t.id IS NULL THEN RETURN false; END IF;
  UPDATE public.member_thread_members SET last_read_at = now()
  WHERE thread_id = t.id AND contact_id = p_me AND (last_read_at IS NULL OR last_read_at < t.last_message_at);
  RETURN true;
END; $$;
--> statement-breakpoint
-- The DM thread with another member in this portal, if there is one (opening a profile's Message, /chats/<contact>).
CREATE FUNCTION app.student_message_dm(p_sub_account_id uuid, p_me uuid, p_other uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT t.id FROM public.member_threads t JOIN public.member_thread_members tm ON tm.thread_id = t.id AND tm.contact_id = p_me AND tm.left_at IS NULL
  WHERE t.sub_account_id = p_sub_account_id AND t.portal_id = app.portal_or_first(p_sub_account_id) AND t.kind = 'dm'
    AND t.contact_a = least(p_me, p_other) AND t.contact_b = greatest(p_me, p_other);
$$;
--> statement-breakpoint
-- Someone to start a conversation with (the "new message" page): name, photo, whether the member can message them.
CREATE FUNCTION app.student_message_person(p_sub_account_id uuid, p_me uuid, p_other uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN p_me = p_other OR NOT app.student_has_access(p_sub_account_id, p_me) OR NOT app.member_chat_on(p_sub_account_id)
              OR NOT app.student_has_access(p_sub_account_id, p_other) THEN NULL ELSE
    jsonb_build_object('contact_id', p_other, 'name', app.member_display_name(p_other), 'avatar_url', app.member_avatar(p_other),
      'last_active_at', (SELECT mp.last_active_at FROM public.member_profiles mp WHERE mp.contact_id = p_other),
      'can_send', app.member_can_chat(p_sub_account_id, p_me, p_other),
      'blocked_by_me', EXISTS (SELECT 1 FROM public.member_blocks WHERE contact_id = p_me AND blocked_contact_id = p_other),
      'thread_id', app.student_message_dm(p_sub_account_id, p_me, p_other)) END;
$$;
--> statement-breakpoint
-- People the member can add or message in this portal (search by name; up to 30), leaving out blocks either way.
CREATE FUNCTION app.student_message_people(p_sub_account_id uuid, p_me uuid, p_q text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN NOT app.student_has_access(p_sub_account_id, p_me) OR NOT app.member_chat_on(p_sub_account_id) THEN '[]'::jsonb ELSE (
    SELECT coalesce(jsonb_agg(jsonb_build_object('contact_id', x.contact_id, 'name', x.name, 'avatar_url', app.member_avatar(x.contact_id), 'team', x.team)
      ORDER BY x.team DESC, lower(x.name)), '[]'::jsonb)
    FROM (
      SELECT pp.contact_id, pp.team, app.member_display_name(pp.contact_id) AS name
      FROM app.portal_people(p_sub_account_id) pp
      WHERE pp.contact_id <> p_me AND NOT app.members_blocked(p_me, pp.contact_id)
        AND (coalesce(btrim(p_q), '') = '' OR app.member_display_name(pp.contact_id) ILIKE '%' || replace(replace(replace(btrim(p_q), '\', '\\'), '%', '\%'), '_', '\_') || '%')
      ORDER BY pp.team DESC, app.member_display_name(pp.contact_id) LIMIT 30) x) END;
$$;
--> statement-breakpoint

-- ── Sending ───────────────────────────────────────────────────────────────────────────────────────────────────
-- Sends a message to a thread the member is in (with up to 10 checked attachments and maybe a reply-to). Limits: 30
-- messages per 10 minutes, and 20 new conversations a day (a DM whose first message is theirs counts as one).
CREATE FUNCTION app.student_message_send(p_sub_account_id uuid, p_me uuid, p_thread_id uuid, p_body text, p_reply_to uuid, p_files jsonb) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE t public.member_threads; v_body text := nullif(btrim(coalesce(p_body, '')), ''); v_other uuid; v_id uuid; v_kind text := 'text';
  v_files jsonb := CASE WHEN jsonb_typeof(p_files) = 'array' THEN p_files ELSE '[]'::jsonb END; f jsonb;
BEGIN
  t := app.member_thread_of(p_sub_account_id, p_me, p_thread_id);
  IF t.id IS NULL OR NOT app.member_chat_on(p_sub_account_id) THEN RAISE EXCEPTION 'you can''t send messages here' USING ERRCODE = '42501'; END IF;
  IF v_body IS NULL AND jsonb_array_length(v_files) = 0 THEN RAISE EXCEPTION 'write a message first' USING ERRCODE = '22023'; END IF;
  IF char_length(v_body) > 2000 THEN RAISE EXCEPTION 'messages can be up to 2000 characters' USING ERRCODE = '22023'; END IF;
  IF NOT app.student_has_access(p_sub_account_id, p_me) THEN RAISE EXCEPTION 'you can''t send messages here any more' USING ERRCODE = '42501'; END IF;
  IF t.kind = 'dm' THEN
    v_other := CASE WHEN t.contact_a = p_me THEN t.contact_b ELSE t.contact_a END;
    IF NOT app.member_can_chat(p_sub_account_id, p_me, v_other) THEN RAISE EXCEPTION 'you can''t message this member' USING ERRCODE = '42501'; END IF;
  END IF;
  PERFORM app.message_check_files(p_sub_account_id, p_me, v_files);
  IF (SELECT count(*) FROM public.member_thread_messages WHERE sender_contact_id = p_me AND kind <> 'system' AND created_at > now() - interval '10 minutes') >= 30 THEN
    RAISE EXCEPTION 'you''re sending messages too fast, please wait a few minutes' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.member_threads WHERE id = t.id FOR UPDATE;
  -- The first message of a DM starts a conversation.
  IF t.kind = 'dm' AND NOT EXISTS (SELECT 1 FROM public.member_thread_messages WHERE thread_id = t.id) THEN
    IF (SELECT count(*) FROM public.member_threads x WHERE x.sub_account_id = p_sub_account_id AND x.created_at > now() - interval '1 day'
          AND (x.created_by_contact_id = p_me OR (x.kind = 'dm' AND (SELECT m.sender_contact_id FROM public.member_thread_messages m WHERE m.thread_id = x.id ORDER BY m.created_at, m.id LIMIT 1) = p_me))) >= 20 THEN
      RAISE EXCEPTION 'you''ve started a lot of new conversations today, please try again tomorrow' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF p_reply_to IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.member_thread_messages WHERE id = p_reply_to AND thread_id = t.id AND kind <> 'system') THEN
    p_reply_to := NULL;
  END IF;
  IF jsonb_array_length(v_files) > 0 THEN v_kind := v_files->0->>'kind'; END IF;
  INSERT INTO public.member_thread_messages (agency_id, sub_account_id, thread_id, sender_contact_id, body, reply_to_id, kind)
  VALUES (t.agency_id, t.sub_account_id, t.id, p_me, v_body, p_reply_to, v_kind) RETURNING id INTO v_id;
  FOR f IN SELECT value FROM jsonb_array_elements(v_files) LOOP
    INSERT INTO public.member_message_attachments (agency_id, sub_account_id, thread_id, message_id, kind, storage_key, file_name, mime, size_bytes, width, height, duration_ms)
    VALUES (t.agency_id, t.sub_account_id, t.id, v_id, f->>'kind', f->>'key', left(f->>'name', 200), left(f->>'mime', 120), (f->>'size')::int,
      nullif(f->>'width', '')::int, nullif(f->>'height', '')::int, nullif(f->>'duration_ms', '')::int);
  END LOOP;
  UPDATE public.member_threads SET last_message_at = now() WHERE id = t.id;
  -- Sent: read up to now for the sender; an archived conversation comes back for everyone.
  UPDATE public.member_thread_members SET archived = false, last_read_at = CASE WHEN contact_id = p_me THEN now() ELSE last_read_at END
  WHERE thread_id = t.id AND left_at IS NULL AND (contact_id = p_me OR archived);
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- The first message to another member: finds or starts the DM in this portal, then sends. {thread_id, message_id}.
CREATE FUNCTION app.student_message_send_dm(p_sub_account_id uuid, p_me uuid, p_other uuid, p_body text, p_files jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_thread uuid; v_portal uuid := app.portal_or_first(p_sub_account_id); v_agency uuid;
BEGIN
  IF NOT app.member_can_chat(p_sub_account_id, p_me, p_other) THEN RAISE EXCEPTION 'you can''t message this member' USING ERRCODE = '42501'; END IF;
  SELECT t.id INTO v_thread FROM public.member_threads t
  WHERE t.portal_id = v_portal AND t.kind = 'dm' AND t.contact_a = least(p_me, p_other) AND t.contact_b = greatest(p_me, p_other) AND t.sub_account_id = p_sub_account_id;
  IF v_thread IS NULL THEN
    SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account_id;
    INSERT INTO public.member_threads (agency_id, sub_account_id, portal_id, kind, contact_a, contact_b)
    VALUES (v_agency, p_sub_account_id, v_portal, 'dm', least(p_me, p_other), greatest(p_me, p_other))
    ON CONFLICT (portal_id, contact_a, contact_b) WHERE kind = 'dm' DO NOTHING
    RETURNING id INTO v_thread;
    IF v_thread IS NULL THEN
      SELECT t.id INTO v_thread FROM public.member_threads t
      WHERE t.portal_id = v_portal AND t.kind = 'dm' AND t.contact_a = least(p_me, p_other) AND t.contact_b = greatest(p_me, p_other);
    END IF;
  END IF;
  -- Both are in it (again: a DM has no leaving, but rows copied from member chat or a race may be missing).
  INSERT INTO public.member_thread_members (agency_id, sub_account_id, thread_id, contact_id)
  SELECT t.agency_id, t.sub_account_id, t.id, x.c FROM public.member_threads t CROSS JOIN (VALUES (p_me), (p_other)) x(c) WHERE t.id = v_thread
  ON CONFLICT (thread_id, contact_id) DO UPDATE SET left_at = NULL;
  RETURN jsonb_build_object('thread_id', v_thread, 'message_id', app.student_message_send(p_sub_account_id, p_me, v_thread, p_body, NULL, p_files));
END; $$;
--> statement-breakpoint
-- Edits the member's own message within 15 minutes of sending it.
CREATE FUNCTION app.student_message_edit(p_sub_account_id uuid, p_me uuid, p_message_id uuid, p_body text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE m public.member_thread_messages; v_body text := nullif(btrim(coalesce(p_body, '')), '');
BEGIN
  SELECT * INTO m FROM public.member_thread_messages WHERE id = p_message_id AND sub_account_id = p_sub_account_id;
  IF m.id IS NULL OR m.sender_contact_id <> p_me OR m.kind = 'system' OR m.deleted_at IS NOT NULL
     OR (app.member_thread_of(p_sub_account_id, p_me, m.thread_id)).id IS NULL THEN
    RAISE EXCEPTION 'you can''t edit this message' USING ERRCODE = '42501';
  END IF;
  IF m.created_at < now() - interval '15 minutes' THEN RAISE EXCEPTION 'messages can be edited for 15 minutes after sending' USING ERRCODE = '22023'; END IF;
  IF v_body IS NULL AND m.kind = 'text' THEN RAISE EXCEPTION 'write a message first' USING ERRCODE = '22023'; END IF;
  IF char_length(v_body) > 2000 THEN RAISE EXCEPTION 'messages can be up to 2000 characters' USING ERRCODE = '22023'; END IF;
  IF v_body IS NOT DISTINCT FROM m.body THEN RETURN true; END IF;
  UPDATE public.member_thread_messages SET body = v_body, edited_at = now() WHERE id = m.id;
  RETURN true;
END; $$;
--> statement-breakpoint
-- Deletes the member's own message: its text goes, it shows as "Message deleted", and its attachments' rows go; the
-- storage keys come back so the server removes the files.
CREATE FUNCTION app.student_message_delete(p_sub_account_id uuid, p_me uuid, p_message_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE m public.member_thread_messages; v_keys jsonb;
BEGIN
  SELECT * INTO m FROM public.member_thread_messages WHERE id = p_message_id AND sub_account_id = p_sub_account_id;
  IF m.id IS NULL OR m.sender_contact_id <> p_me OR m.kind = 'system' OR (app.member_thread_of(p_sub_account_id, p_me, m.thread_id)).id IS NULL THEN
    RAISE EXCEPTION 'you can''t delete this message' USING ERRCODE = '42501';
  END IF;
  IF m.deleted_at IS NOT NULL THEN RETURN '[]'::jsonb; END IF;
  WITH gone AS (DELETE FROM public.member_message_attachments WHERE message_id = m.id RETURNING storage_key)
  SELECT coalesce(jsonb_agg(storage_key), '[]'::jsonb) INTO v_keys FROM gone;
  UPDATE public.member_thread_messages SET body = NULL, deleted_at = now() WHERE id = m.id;
  RETURN v_keys;
END; $$;
--> statement-breakpoint
-- Mute, pin or archive a conversation for the member.
CREATE FUNCTION app.student_message_flag(p_sub_account_id uuid, p_me uuid, p_thread_id uuid, p_what text, p_on boolean) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_what NOT IN ('muted', 'pinned', 'archived') OR (app.member_thread_of(p_sub_account_id, p_me, p_thread_id)).id IS NULL THEN RETURN false; END IF;
  UPDATE public.member_thread_members SET
    muted = CASE WHEN p_what = 'muted' THEN coalesce(p_on, false) ELSE muted END,
    pinned = CASE WHEN p_what = 'pinned' THEN coalesce(p_on, false) ELSE pinned END,
    archived = CASE WHEN p_what = 'archived' THEN coalesce(p_on, false) ELSE archived END
  WHERE thread_id = p_thread_id AND contact_id = p_me;
  RETURN true;
END; $$;
--> statement-breakpoint

-- ── Groups ────────────────────────────────────────────────────────────────────────────────────────────────────
-- Starts a group with a name and 2 to 49 other members of this portal (blocks either way are left out). Who may:
-- the main community's member_group_chat_mode. Counts towards 20 new conversations a day.
CREATE FUNCTION app.student_message_create_group(p_sub_account_id uuid, p_me uuid, p_title text, p_members uuid[], p_photo_key text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_mode text := app.member_group_mode(p_sub_account_id); v_title text := btrim(regexp_replace(coalesce(p_title, ''), '\s+', ' ', 'g'));
  v_people uuid[]; v_id uuid; v_agency uuid;
BEGIN
  IF v_mode IS NULL OR NOT app.student_has_access(p_sub_account_id, p_me) THEN RAISE EXCEPTION 'group chats aren''t on here' USING ERRCODE = '42501'; END IF;
  IF v_mode = 'off' OR (v_mode = 'team' AND NOT app.member_is_team(p_sub_account_id, p_me)) THEN
    RAISE EXCEPTION 'only the team can start group chats here' USING ERRCODE = '42501';
  END IF;
  IF char_length(v_title) NOT BETWEEN 1 AND 80 THEN RAISE EXCEPTION 'give the group a name (up to 80 characters)' USING ERRCODE = '22023'; END IF;
  IF p_photo_key IS NOT NULL AND left(p_photo_key, length(p_sub_account_id::text || '/' || p_me::text || '/')) <> p_sub_account_id::text || '/' || p_me::text || '/' THEN
    p_photo_key := NULL;
  END IF;
  SELECT array_agg(DISTINCT x) INTO v_people FROM unnest(coalesce(p_members, '{}'::uuid[])) x
  WHERE x <> p_me AND app.student_has_access(p_sub_account_id, x) AND NOT app.members_blocked(p_me, x);
  IF coalesce(array_length(v_people, 1), 0) < 2 THEN RAISE EXCEPTION 'pick at least 2 people for a group' USING ERRCODE = '22023'; END IF;
  IF array_length(v_people, 1) > 49 THEN RAISE EXCEPTION 'groups can have up to 50 people' USING ERRCODE = '22023'; END IF;
  IF (SELECT count(*) FROM public.member_threads x WHERE x.sub_account_id = p_sub_account_id AND x.created_at > now() - interval '1 day'
        AND (x.created_by_contact_id = p_me OR (x.kind = 'dm' AND (SELECT m.sender_contact_id FROM public.member_thread_messages m WHERE m.thread_id = x.id ORDER BY m.created_at, m.id LIMIT 1) = p_me))) >= 20 THEN
    RAISE EXCEPTION 'you''ve started a lot of new conversations today, please try again tomorrow' USING ERRCODE = '22023';
  END IF;
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account_id;
  INSERT INTO public.member_threads (agency_id, sub_account_id, portal_id, kind, title, photo_key, created_by_contact_id)
  VALUES (v_agency, p_sub_account_id, app.portal_or_first(p_sub_account_id), 'group', v_title, p_photo_key, p_me) RETURNING id INTO v_id;
  INSERT INTO public.member_thread_members (agency_id, sub_account_id, thread_id, contact_id, role, last_read_at)
  SELECT v_agency, p_sub_account_id, v_id, x, CASE WHEN x = p_me THEN 'owner' ELSE 'member' END, CASE WHEN x = p_me THEN now() END
  FROM unnest(v_people || p_me) x;
  PERFORM app.message_system(v_id, p_me, app.member_display_name(p_me) || ' started the group');
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- Changes a group: rename, new photo or no photo (owner and admins). Returns the old photo's key when it was replaced.
CREATE FUNCTION app.student_message_group_update(p_sub_account_id uuid, p_me uuid, p_thread_id uuid, p_title text, p_photo_key text, p_clear_photo boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE t public.member_threads; v_role text; v_title text := btrim(regexp_replace(coalesce(p_title, ''), '\s+', ' ', 'g')); v_old text;
BEGIN
  t := app.member_thread_of(p_sub_account_id, p_me, p_thread_id);
  SELECT role INTO v_role FROM public.member_thread_members WHERE thread_id = t.id AND contact_id = p_me;
  IF t.id IS NULL OR t.kind <> 'group' OR v_role NOT IN ('owner', 'admin') OR NOT app.student_has_access(p_sub_account_id, p_me) THEN
    RAISE EXCEPTION 'only the group''s admins can change it' USING ERRCODE = '42501';
  END IF;
  IF p_title IS NOT NULL AND char_length(v_title) NOT BETWEEN 1 AND 80 THEN RAISE EXCEPTION 'give the group a name (up to 80 characters)' USING ERRCODE = '22023'; END IF;
  IF p_photo_key IS NOT NULL AND left(p_photo_key, length(p_sub_account_id::text || '/' || p_me::text || '/')) <> p_sub_account_id::text || '/' || p_me::text || '/' THEN
    RAISE EXCEPTION 'that photo couldn''t be used, please try again' USING ERRCODE = '22023';
  END IF;
  IF p_title IS NOT NULL AND v_title <> t.title THEN
    UPDATE public.member_threads SET title = v_title WHERE id = t.id;
    PERFORM app.message_system(t.id, p_me, app.member_display_name(p_me) || ' renamed the group to "' || v_title || '"');
  END IF;
  IF p_photo_key IS NOT NULL OR coalesce(p_clear_photo, false) THEN
    v_old := t.photo_key;
    UPDATE public.member_threads SET photo_key = p_photo_key WHERE id = t.id;
    PERFORM app.message_ping_thread(t.id, true);
  END IF;
  RETURN jsonb_build_object('old_photo', v_old);
END; $$;
--> statement-breakpoint
-- Adds people to a group (owner and admins; up to 50 in it). Returns how many were added.
CREATE FUNCTION app.student_message_group_add(p_sub_account_id uuid, p_me uuid, p_thread_id uuid, p_members uuid[]) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE t public.member_threads; v_role text; v_people uuid[]; v_now int; n int;
BEGIN
  t := app.member_thread_of(p_sub_account_id, p_me, p_thread_id);
  SELECT role INTO v_role FROM public.member_thread_members WHERE thread_id = t.id AND contact_id = p_me;
  IF t.id IS NULL OR t.kind <> 'group' OR v_role NOT IN ('owner', 'admin') OR NOT app.student_has_access(p_sub_account_id, p_me) THEN
    RAISE EXCEPTION 'only the group''s admins can add people' USING ERRCODE = '42501';
  END IF;
  SELECT array_agg(DISTINCT x) INTO v_people FROM unnest(coalesce(p_members, '{}'::uuid[])) x
  WHERE x <> p_me AND app.student_has_access(p_sub_account_id, x) AND NOT app.members_blocked(p_me, x)
    AND NOT EXISTS (SELECT 1 FROM public.member_thread_members tm WHERE tm.thread_id = t.id AND tm.contact_id = x AND tm.left_at IS NULL);
  n := coalesce(array_length(v_people, 1), 0);
  IF n = 0 THEN RETURN 0; END IF;
  SELECT count(*) INTO v_now FROM public.member_thread_members WHERE thread_id = t.id AND left_at IS NULL;
  IF v_now + n > 50 THEN RAISE EXCEPTION 'groups can have up to 50 people' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.member_thread_members (agency_id, sub_account_id, thread_id, contact_id)
  SELECT t.agency_id, t.sub_account_id, t.id, x FROM unnest(v_people) x
  ON CONFLICT (thread_id, contact_id) DO UPDATE SET left_at = NULL, role = 'member', joined_at = now(), last_read_at = NULL, muted = false, pinned = false, archived = false;
  PERFORM app.message_system(t.id, p_me, app.member_display_name(p_me) || ' added ' ||
    (SELECT string_agg(app.member_display_name(x), ', ') FROM unnest(v_people) x));
  RETURN n;
END; $$;
--> statement-breakpoint
-- Someone leaves a group (themselves, or removed by the owner or an admin; the owner can't be removed). The thread's
-- topic changes, so they stop hearing it. When the owner leaves, the longest-standing admin (else member) takes over.
CREATE FUNCTION app.student_message_group_leave(p_sub_account_id uuid, p_me uuid, p_thread_id uuid, p_who uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE t public.member_threads; v_role text; v_their text; v_who uuid := coalesce(p_who, p_me);
BEGIN
  t := app.member_thread_of(p_sub_account_id, p_me, p_thread_id);
  IF t.id IS NULL OR t.kind <> 'group' THEN RAISE EXCEPTION 'you aren''t in this group' USING ERRCODE = '42501'; END IF;
  SELECT role INTO v_role FROM public.member_thread_members WHERE thread_id = t.id AND contact_id = p_me;
  SELECT role INTO v_their FROM public.member_thread_members WHERE thread_id = t.id AND contact_id = v_who AND left_at IS NULL;
  IF v_their IS NULL THEN RETURN false; END IF;
  IF v_who <> p_me AND (v_role NOT IN ('owner', 'admin') OR v_their = 'owner' OR (v_role = 'admin' AND v_their = 'admin')) THEN
    RAISE EXCEPTION 'you can''t remove this person' USING ERRCODE = '42501';
  END IF;
  UPDATE public.member_thread_members SET left_at = now(), pinned = false WHERE thread_id = t.id AND contact_id = v_who;
  IF v_their = 'owner' THEN
    UPDATE public.member_thread_members SET role = 'owner' WHERE thread_id = t.id AND contact_id = (
      SELECT contact_id FROM public.member_thread_members WHERE thread_id = t.id AND left_at IS NULL
      ORDER BY (role = 'admin') DESC, joined_at, contact_id LIMIT 1);
  END IF;
  PERFORM app.message_system(t.id, p_me, CASE WHEN v_who = p_me THEN app.member_display_name(p_me) || ' left the group'
    ELSE app.member_display_name(p_me) || ' removed ' || app.member_display_name(v_who) END);
  UPDATE public.member_threads SET realtime_topic = replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '') WHERE id = t.id;
  RETURN true;
END; $$;
--> statement-breakpoint
-- The owner makes a member an admin or back (p_role 'admin' or 'member').
CREATE FUNCTION app.student_message_group_role(p_sub_account_id uuid, p_me uuid, p_thread_id uuid, p_who uuid, p_role text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE t public.member_threads;
BEGIN
  t := app.member_thread_of(p_sub_account_id, p_me, p_thread_id);
  IF t.id IS NULL OR t.kind <> 'group' OR p_role NOT IN ('admin', 'member') OR p_who = p_me
     OR NOT EXISTS (SELECT 1 FROM public.member_thread_members WHERE thread_id = t.id AND contact_id = p_me AND role = 'owner') THEN
    RAISE EXCEPTION 'only the group''s owner can change admins' USING ERRCODE = '42501';
  END IF;
  UPDATE public.member_thread_members SET role = p_role WHERE thread_id = t.id AND contact_id = p_who AND left_at IS NULL AND role <> 'owner';
  RETURN FOUND;
END; $$;
--> statement-breakpoint

-- ── Files ─────────────────────────────────────────────────────────────────────────────────────────────────────
-- An attachment the member may open: they're in its thread now. {key, name, mime, kind}.
CREATE FUNCTION app.student_message_file(p_sub_account_id uuid, p_me uuid, p_attachment_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('key', a.storage_key, 'name', a.file_name, 'mime', a.mime, 'kind', a.kind)
  FROM public.member_message_attachments a JOIN public.member_thread_messages m ON m.id = a.message_id AND m.deleted_at IS NULL
  WHERE a.id = p_attachment_id AND a.sub_account_id = p_sub_account_id
    AND (app.member_thread_of(p_sub_account_id, p_me, a.thread_id)).id IS NOT NULL;
$$;
--> statement-breakpoint
-- A group's photo, for its members.
CREATE FUNCTION app.student_message_photo(p_sub_account_id uuid, p_me uuid, p_thread_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT (app.member_thread_of(p_sub_account_id, p_me, p_thread_id)).photo_key;
$$;
--> statement-breakpoint

-- ── Reports ───────────────────────────────────────────────────────────────────────────────────────────────────
-- A member reports a conversation or one message in it. The snapshot is that message's text, only when they chose to
-- share it. Up to 10 reports a day per member.
CREATE FUNCTION app.student_message_report(p_sub_account_id uuid, p_me uuid, p_thread_id uuid, p_message_id uuid, p_reason text, p_note text, p_share boolean) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE t public.member_threads; m public.member_thread_messages; v_who uuid; v_id uuid;
BEGIN
  t := app.member_thread_of(p_sub_account_id, p_me, p_thread_id);
  IF t.id IS NULL THEN RAISE EXCEPTION 'you can''t report this conversation' USING ERRCODE = '42501'; END IF;
  IF coalesce(p_reason, '') NOT IN ('spam', 'harassment', 'inappropriate', 'scam', 'other') THEN RAISE EXCEPTION 'pick a reason' USING ERRCODE = '22023'; END IF;
  IF (SELECT count(*) FROM public.member_message_reports WHERE reporter_contact_id = p_me AND created_at > now() - interval '1 day') >= 10 THEN
    RAISE EXCEPTION 'you''ve sent a lot of reports today, please try again tomorrow' USING ERRCODE = '22023';
  END IF;
  IF p_message_id IS NOT NULL THEN
    SELECT * INTO m FROM public.member_thread_messages WHERE id = p_message_id AND thread_id = t.id AND kind <> 'system';
    IF m.id IS NULL THEN RAISE EXCEPTION 'that message isn''t here any more' USING ERRCODE = '22023'; END IF;
    v_who := m.sender_contact_id;
  ELSIF t.kind = 'dm' THEN
    v_who := CASE WHEN t.contact_a = p_me THEN t.contact_b ELSE t.contact_a END;
  END IF;
  IF v_who = p_me THEN v_who := NULL; END IF;
  INSERT INTO public.member_message_reports (agency_id, sub_account_id, portal_id, reporter_contact_id, reported_contact_id, thread_id, message_id, reason, note, snapshot)
  VALUES (t.agency_id, t.sub_account_id, t.portal_id, p_me, v_who, t.id, m.id, p_reason, nullif(left(btrim(coalesce(p_note, '')), 1000), ''),
    CASE WHEN coalesce(p_share, false) AND m.deleted_at IS NULL THEN left(m.body, 2000) END)
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- The team's list of reports (community module): who, about whom, why, when, the snapshot if shared. Never messages.
CREATE FUNCTION app.member_chat_reports(p_sub_account_id uuid, p_status text, p_limit int) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.has_module(p_sub_account_id, 'community') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  RETURN (SELECT coalesce(jsonb_agg(x ORDER BY x.created_at DESC), '[]'::jsonb) FROM (
    SELECT r.id, r.portal_id, r.reason, r.note, r.snapshot, r.status, r.created_at, r.resolved_at, r.resolution_note, r.thread_id,
      r.message_id IS NOT NULL AS about_message, t.kind AS thread_kind,
      r.reporter_contact_id, app.member_display_name(r.reporter_contact_id) AS reporter_name,
      r.reported_contact_id, CASE WHEN r.reported_contact_id IS NOT NULL THEN app.member_display_name(r.reported_contact_id) END AS reported_name,
      (SELECT p.full_name FROM public.profiles p WHERE p.id = r.resolved_by) AS resolved_by_name
    FROM public.member_message_reports r JOIN public.member_threads t ON t.id = r.thread_id
    WHERE r.sub_account_id = p_sub_account_id AND (coalesce(p_status, 'all') = 'all' OR r.status = p_status)
    ORDER BY r.created_at DESC LIMIT least(greatest(coalesce(p_limit, 50), 1), 200)) x);
END; $$;
--> statement-breakpoint
-- The team resolves or dismisses a report ("Moderate the community", or account admins).
CREATE FUNCTION app.resolve_member_chat_report(p_report_id uuid, p_status text, p_note text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_sub uuid;
BEGIN
  SELECT sub_account_id INTO v_sub FROM public.member_message_reports WHERE id = p_report_id;
  IF v_sub IS NULL OR NOT (app.can(v_sub, 'community.moderate') OR app.can_manage_sub_account(v_sub)) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_status NOT IN ('open', 'resolved', 'dismissed') THEN RAISE EXCEPTION 'pick resolved, dismissed or open' USING ERRCODE = '22023'; END IF;
  UPDATE public.member_message_reports SET status = p_status,
    resolved_at = CASE WHEN p_status = 'open' THEN NULL ELSE now() END,
    resolved_by = CASE WHEN p_status = 'open' THEN NULL ELSE (SELECT auth.uid()) END,
    resolution_note = nullif(left(btrim(coalesce(p_note, '')), 1000), '')
  WHERE id = p_report_id;
  RETURN true;
END; $$;
--> statement-breakpoint
-- Counts for the team (community module), never content: conversations, groups, messages in the last 7 and 30 days,
-- members who sent one in the last 7 days, open reports. p_portal: one portal, or the whole account.
CREATE FUNCTION app.member_chat_stats(p_sub_account_id uuid, p_portal uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.has_module(p_sub_account_id, 'community') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  RETURN (SELECT jsonb_build_object(
    'conversations', (SELECT count(*) FROM public.member_threads t WHERE t.sub_account_id = p_sub_account_id AND (p_portal IS NULL OR t.portal_id = p_portal)
                        AND EXISTS (SELECT 1 FROM public.member_thread_messages m WHERE m.thread_id = t.id)),
    'groups', (SELECT count(*) FROM public.member_threads t WHERE t.sub_account_id = p_sub_account_id AND t.kind = 'group' AND (p_portal IS NULL OR t.portal_id = p_portal)),
    'messages_7d', (SELECT count(*) FROM public.member_thread_messages m JOIN public.member_threads t ON t.id = m.thread_id
                     WHERE m.sub_account_id = p_sub_account_id AND m.kind <> 'system' AND m.created_at > now() - interval '7 days' AND (p_portal IS NULL OR t.portal_id = p_portal)),
    'messages_30d', (SELECT count(*) FROM public.member_thread_messages m JOIN public.member_threads t ON t.id = m.thread_id
                      WHERE m.sub_account_id = p_sub_account_id AND m.kind <> 'system' AND m.created_at > now() - interval '30 days' AND (p_portal IS NULL OR t.portal_id = p_portal)),
    'active_members_7d', (SELECT count(DISTINCT m.sender_contact_id) FROM public.member_thread_messages m JOIN public.member_threads t ON t.id = m.thread_id
                           WHERE m.sub_account_id = p_sub_account_id AND m.kind <> 'system' AND m.created_at > now() - interval '7 days' AND (p_portal IS NULL OR t.portal_id = p_portal)),
    'open_reports', (SELECT count(*) FROM public.member_message_reports r WHERE r.sub_account_id = p_sub_account_id AND r.status = 'open' AND (p_portal IS NULL OR r.portal_id = p_portal))));
END; $$;
--> statement-breakpoint

-- ── Notices ───────────────────────────────────────────────────────────────────────────────────────────────────
-- After a message: who to email about it, as member chat did. Not the sender, not people who left or muted it, not
-- while they're reading (read in the last 10 minutes), at most once per conversation every 6 hours, only members with
-- an email who haven't unsubscribed or turned reply emails off, with portal access. The email never carries the
-- message (it's recorded in the team's conversation with the contact), only who wrote and a link.
CREATE FUNCTION app.member_message_notices(p_message_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE m public.member_thread_messages; t public.member_threads; v jsonb := '[]'::jsonb; r record;
BEGIN
  SELECT * INTO m FROM public.member_thread_messages WHERE id = p_message_id;
  IF m.id IS NULL OR m.kind = 'system' OR m.deleted_at IS NOT NULL THEN RETURN v; END IF;
  SELECT * INTO t FROM public.member_threads WHERE id = m.thread_id FOR UPDATE;
  FOR r IN SELECT tm.contact_id, k.email FROM public.member_thread_members tm JOIN public.contacts k ON k.id = tm.contact_id
           WHERE tm.thread_id = t.id AND tm.contact_id <> m.sender_contact_id AND tm.left_at IS NULL AND NOT tm.muted
             AND (tm.last_read_at IS NULL OR tm.last_read_at <= now() - interval '10 minutes')
             AND (tm.emailed_at IS NULL OR tm.emailed_at <= now() - interval '6 hours')
             AND k.email IS NOT NULL AND k.unsubscribed_at IS NULL
             AND NOT EXISTS (SELECT 1 FROM public.member_profiles mp WHERE mp.contact_id = tm.contact_id AND NOT mp.notify_replies)
           LIMIT 50 LOOP
    IF NOT app.portal_has_access(t.sub_account_id, r.contact_id, t.portal_id) THEN CONTINUE; END IF;
    UPDATE public.member_thread_members SET emailed_at = now() WHERE thread_id = t.id AND contact_id = r.contact_id;
    v := v || jsonb_build_array(jsonb_build_object('sub_account_id', t.sub_account_id, 'portal_id', t.portal_id, 'contact_id', r.contact_id,
      'email', r.email, 'from_contact_id', m.sender_contact_id, 'by', app.member_display_name(m.sender_contact_id),
      'business', (SELECT name FROM public.sub_accounts WHERE id = t.sub_account_id), 'thread_id', t.id,
      'group', CASE WHEN t.kind = 'group' THEN t.title END));
  END LOOP;
  RETURN v;
END; $$;
--> statement-breakpoint

-- ── Member chat's own functions, on the new tables (same signatures) ──────────────────────────────────────────
-- Unread messages for the Messages badge (muted conversations left out); null when chat is off.
CREATE OR REPLACE FUNCTION app.student_chat_unread(p_sub_account_id uuid, p_me uuid) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN NOT app.member_chat_on(p_sub_account_id) OR NOT app.student_has_access(p_sub_account_id, p_me) THEN NULL ELSE (
    SELECT count(*)::int FROM public.member_thread_members me JOIN public.member_threads t ON t.id = me.thread_id
    JOIN public.member_thread_messages m ON m.thread_id = t.id
    WHERE me.contact_id = p_me AND me.left_at IS NULL AND NOT me.muted AND t.sub_account_id = p_sub_account_id
      AND t.portal_id = app.portal_or_first(p_sub_account_id)
      AND m.sender_contact_id <> p_me AND m.kind <> 'system' AND m.deleted_at IS NULL
      AND m.created_at > coalesce(me.last_read_at, '-infinity') AND m.created_at >= me.joined_at) END;
$$;
--> statement-breakpoint
-- The member's one-to-one conversations, in member chat's shape.
CREATE OR REPLACE FUNCTION app.student_chats(p_sub_account_id uuid, p_me uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v jsonb;
BEGIN
  v := app.student_message_inbox(p_sub_account_id, p_me);
  IF v IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('enabled', v->'enabled', 'chats', coalesce((
    SELECT jsonb_agg(jsonb_build_object('id', x->'id', 'contact_id', x->'contact_id', 'name', x->'title', 'last_at', x->'last_at',
      'last_body', coalesce(x->'last_body', to_jsonb(CASE WHEN (x->>'last_deleted')::boolean THEN 'Message deleted' ELSE 'Attachment' END)),
      'last_from_me', x->'last_from_me', 'active', x->'active', 'unread', x->'unread') ORDER BY x->>'last_at' DESC)
    FROM jsonb_array_elements(v->'threads') x WHERE x->>'kind' = 'dm'), '[]'::jsonb));
END; $$;
--> statement-breakpoint
-- One conversation with another member, in member chat's shape (opening it marks it read).
CREATE OR REPLACE FUNCTION app.student_chat(p_sub_account_id uuid, p_me uuid, p_other uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_thread uuid; v jsonb;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_me) OR NOT app.member_chat_on(p_sub_account_id) OR p_me = p_other THEN RETURN NULL; END IF;
  v_thread := app.student_message_dm(p_sub_account_id, p_me, p_other);
  IF v_thread IS NULL AND NOT app.student_has_access(p_sub_account_id, p_other) THEN RETURN NULL; END IF;
  IF v_thread IS NOT NULL THEN
    PERFORM app.student_message_read(p_sub_account_id, p_me, v_thread);
    v := app.student_message_thread(p_sub_account_id, p_me, v_thread, NULL, NULL);
  END IF;
  RETURN jsonb_build_object(
    'other', jsonb_build_object('contact_id', p_other, 'name', app.member_display_name(p_other)),
    'can_send', app.member_can_chat(p_sub_account_id, p_me, p_other),
    'blocked_by_me', EXISTS (SELECT 1 FROM public.member_blocks WHERE contact_id = p_me AND blocked_contact_id = p_other),
    'blocked_me', EXISTS (SELECT 1 FROM public.member_blocks WHERE contact_id = p_other AND blocked_contact_id = p_me),
    'messages', coalesce((SELECT jsonb_agg(jsonb_build_object('id', x->'id', 'body', coalesce(x->>'body', CASE WHEN (x->>'deleted')::boolean THEN 'Message deleted' ELSE 'Attachment' END),
      'at', x->'at', 'mine', x->'mine') ORDER BY x->>'at') FROM jsonb_array_elements(v->'messages') x WHERE x->>'kind' <> 'system'), '[]'::jsonb));
END; $$;
--> statement-breakpoint
-- Sends a message to another member (starting the conversation if needed). Returns the message id.
CREATE OR REPLACE FUNCTION app.student_send_chat(p_sub_account_id uuid, p_me uuid, p_other uuid, p_body text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF nullif(btrim(coalesce(p_body, '')), '') IS NULL THEN RAISE EXCEPTION 'write a message first' USING ERRCODE = '22023'; END IF;
  RETURN (app.student_message_send_dm(p_sub_account_id, p_me, p_other, p_body, '[]'::jsonb)->>'message_id')::uuid;
END; $$;
--> statement-breakpoint
-- The first email to send for a message (member chat's shape: one-to-one conversations).
CREATE OR REPLACE FUNCTION app.member_chat_notice(p_message_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v jsonb := app.member_message_notices(p_message_id);
BEGIN
  IF jsonb_array_length(v) = 0 THEN RETURN NULL; END IF;
  RETURN v->0;
END; $$;
--> statement-breakpoint

-- ── Grants ────────────────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION app.student_message_inbox(uuid, uuid), app.student_message_thread(uuid, uuid, uuid, timestamptz, timestamptz),
  app.student_message_read(uuid, uuid, uuid), app.student_message_dm(uuid, uuid, uuid), app.student_message_person(uuid, uuid, uuid),
  app.student_message_people(uuid, uuid, text), app.student_message_send(uuid, uuid, uuid, text, uuid, jsonb),
  app.student_message_send_dm(uuid, uuid, uuid, text, jsonb), app.student_message_edit(uuid, uuid, uuid, text),
  app.student_message_delete(uuid, uuid, uuid), app.student_message_flag(uuid, uuid, uuid, text, boolean),
  app.student_message_create_group(uuid, uuid, text, uuid[], text), app.student_message_group_update(uuid, uuid, uuid, text, text, boolean),
  app.student_message_group_add(uuid, uuid, uuid, uuid[]), app.student_message_group_leave(uuid, uuid, uuid, uuid),
  app.student_message_group_role(uuid, uuid, uuid, uuid, text), app.student_message_file(uuid, uuid, uuid), app.student_message_photo(uuid, uuid, uuid),
  app.student_message_report(uuid, uuid, uuid, uuid, text, text, boolean), app.member_message_notices(uuid),
  app.member_chat_reports(uuid, text, int), app.resolve_member_chat_report(uuid, text, text), app.member_chat_stats(uuid, uuid)
  FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_message_inbox(uuid, uuid), app.student_message_thread(uuid, uuid, uuid, timestamptz, timestamptz),
  app.student_message_read(uuid, uuid, uuid), app.student_message_dm(uuid, uuid, uuid), app.student_message_person(uuid, uuid, uuid),
  app.student_message_people(uuid, uuid, text), app.student_message_send(uuid, uuid, uuid, text, uuid, jsonb),
  app.student_message_send_dm(uuid, uuid, uuid, text, jsonb), app.student_message_edit(uuid, uuid, uuid, text),
  app.student_message_delete(uuid, uuid, uuid), app.student_message_flag(uuid, uuid, uuid, text, boolean),
  app.student_message_create_group(uuid, uuid, text, uuid[], text), app.student_message_group_update(uuid, uuid, uuid, text, text, boolean),
  app.student_message_group_add(uuid, uuid, uuid, uuid[]), app.student_message_group_leave(uuid, uuid, uuid, uuid),
  app.student_message_group_role(uuid, uuid, uuid, uuid, text), app.student_message_file(uuid, uuid, uuid), app.student_message_photo(uuid, uuid, uuid),
  app.student_message_report(uuid, uuid, uuid, uuid, text, text, boolean), app.member_message_notices(uuid)
  TO app_service;
--> statement-breakpoint
-- The team's own reads (checked inside: the community module; resolving: moderators and account admins).
GRANT EXECUTE ON FUNCTION app.member_chat_reports(uuid, text, int), app.resolve_member_chat_report(uuid, text, text), app.member_chat_stats(uuid, uuid)
  TO authenticated;
