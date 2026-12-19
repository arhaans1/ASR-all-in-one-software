-- Direct messages with clients (docs/COMM-HUB.md "Direct messages with clients"): one person on the agency's team and
-- one of the client's people, private to the two of them (no one else on either side reads them, owners included).
ALTER TABLE "comm_conversations" DROP CONSTRAINT "comm_conversations_kind_check";--> statement-breakpoint
ALTER TABLE "comm_conversations" DROP CONSTRAINT "comm_conversations_client_check";--> statement-breakpoint
ALTER TABLE "comm_conversations" DROP CONSTRAINT "comm_conversations_dm_check";--> statement-breakpoint
CREATE UNIQUE INDEX "comm_conversations_client_dm_key" ON "comm_conversations" USING btree ("sub_account_id","dm_user_a","dm_user_b") WHERE "comm_conversations"."kind" = 'client_dm';--> statement-breakpoint
ALTER TABLE "comm_conversations" ADD CONSTRAINT "comm_conversations_kind_check" CHECK ("comm_conversations"."kind" in ('client', 'internal_team', 'internal_group', 'dm', 'client_dm'));--> statement-breakpoint
ALTER TABLE "comm_conversations" ADD CONSTRAINT "comm_conversations_client_check" CHECK (("comm_conversations"."kind" in ('client', 'client_dm')) = ("comm_conversations"."sub_account_id" is not null));--> statement-breakpoint
ALTER TABLE "comm_conversations" ADD CONSTRAINT "comm_conversations_dm_check" CHECK (("comm_conversations"."kind" in ('dm', 'client_dm')) = ("comm_conversations"."dm_user_a" is not null and "comm_conversations"."dm_user_b" is not null) and ("comm_conversations"."dm_user_a" is null or "comm_conversations"."dm_user_a" < "comm_conversations"."dm_user_b"));
--> statement-breakpoint

-- Who may read: a client DM only its two people (docs/COMM-HUB.md "Direct messages with clients").
CREATE OR REPLACE FUNCTION app.comm_can_read_conversation(p_conversation uuid) RETURNS boolean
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
    -- Only its two people, while both still belong: the teammate on the agency, the client's person on the account.
    WHEN 'client_dm' THEN v_uid IN (c.dm_user_a, c.dm_user_b) AND app.can_access_sub_account(c.sub_account_id)
    ELSE false
  END;
END; $$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.comm_is_operator(p_conversation uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((SELECT c.kind <> 'client_dm' AND app.is_agency_member(c.agency_id) FROM public.comm_conversations c WHERE c.id = p_conversation), false);
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.comm_participant_ids(p_conversation uuid) RETURNS TABLE (user_id uuid, side text)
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
    UNION ALL
    SELECT u.u, 'agency'::text, 1
    FROM public.comm_conversations c
    CROSS JOIN LATERAL unnest(ARRAY[c.dm_user_a, c.dm_user_b]) AS u(u)
    JOIN public.memberships m ON m.agency_id = c.agency_id AND m.user_id = u.u AND m.sub_account_id IS NULL AND m.status = 'active'
    WHERE c.id = p_conversation AND c.kind = 'client_dm'
    UNION ALL
    SELECT u.u, 'client'::text, 2
    FROM public.comm_conversations c
    CROSS JOIN LATERAL unnest(ARRAY[c.dm_user_a, c.dm_user_b]) AS u(u)
    JOIN public.memberships m ON m.sub_account_id = c.sub_account_id AND m.user_id = u.u AND m.status = 'active'
    WHERE c.id = p_conversation AND c.kind = 'client_dm'
  ) x
  ORDER BY x.user_id, x.o;
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.comm_can_manage_topics(p_conversation uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((
    SELECT CASE c.kind WHEN 'client' THEN app.comm_is_operator(c.id) AND app.comm_can_post(c.id)
                       WHEN 'dm' THEN false
                       WHEN 'client_dm' THEN false
                       ELSE app.comm_can_post(c.id) END
    FROM public.comm_conversations c WHERE c.id = p_conversation), false);
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.comm_people(p_conversation uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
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

CREATE OR REPLACE FUNCTION app.comm_ping(p_conversation uuid, p_topic uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_agency uuid;
  v_kind text;
  v_a uuid;
  v_b uuid;
BEGIN
  IF to_regprocedure('realtime.send(jsonb, text, text, boolean)') IS NULL THEN RETURN; END IF;
  SELECT agency_id, kind, dm_user_a, dm_user_b INTO v_agency, v_kind, v_a, v_b FROM public.comm_conversations WHERE id = p_conversation;
  IF v_agency IS NULL THEN RETURN; END IF;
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

CREATE OR REPLACE FUNCTION app.comm_hub_rail(p_agency uuid) RETURNS jsonb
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
    'client_dms', coalesce((
      SELECT jsonb_agg(jsonb_build_object('conversation_id', d.id, 'sub_account_id', d.sub_account_id, 'client_name', s.name,
          'user_id', o.u, 'name', app.comm_person_name(o.u), 'last_message_at', d.last_message_at,
          'online', coalesce((SELECT pz.last_seen_at > now() - interval '90 seconds' FROM public.comm_presence pz WHERE pz.user_id = o.u), false))
          || app.comm_summary(d.id, v_uid) ORDER BY d.last_message_at DESC NULLS LAST)
      FROM public.comm_conversations d
      JOIN public.sub_accounts s ON s.id = d.sub_account_id AND s.deleted_at IS NULL
      CROSS JOIN LATERAL (SELECT CASE WHEN d.dm_user_a = v_uid THEN d.dm_user_b ELSE d.dm_user_a END AS u) o
      WHERE d.agency_id = p_agency AND d.kind = 'client_dm' AND v_uid IN (d.dm_user_a, d.dm_user_b)
        AND app.can_access_sub_account(d.sub_account_id)), '[]'::jsonb),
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

CREATE OR REPLACE FUNCTION app.comm_search(p_agency uuid, p_query text) RETURNS jsonb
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
                            WHEN 'client_dm' THEN app.comm_person_name(CASE WHEN c.dm_user_a = v_uid THEN c.dm_user_b ELSE c.dm_user_a END)
                              || ' · ' || (SELECT s.name FROM public.sub_accounts s WHERE s.id = c.sub_account_id)
                            ELSE app.comm_person_name(CASE WHEN c.dm_user_a = v_uid THEN c.dm_user_b ELSE c.dm_user_a END) END,
        'other_user', CASE WHEN c.kind IN ('dm', 'client_dm') THEN CASE WHEN c.dm_user_a = v_uid THEN c.dm_user_b ELSE c.dm_user_a END END,
        'topic_id', m.topic_id, 'topic', t.name, 'thread', m.parent_id,
        'snippet', left(regexp_replace(m.body, '\s+', ' ', 'g'), 160), 'author', app.comm_person_name(m.author_user_id), 'at', m.created_at) AS r
      FROM public.comm_messages m
      JOIN public.comm_conversations c ON c.id = m.conversation_id
      JOIN public.comm_topics t ON t.id = m.topic_id
      WHERE c.agency_id = p_agency AND m.kind = 'user' AND m.deleted_at IS NULL
        AND to_tsvector('simple', m.body) @@ v_q
        AND (c.kind IN ('client', 'internal_team')
          OR (c.kind = 'internal_group' AND EXISTS (SELECT 1 FROM public.comm_conversation_members g WHERE g.conversation_id = c.id AND g.user_id = v_uid AND g.role <> 'setting'))
          OR (c.kind = 'dm' AND v_uid IN (c.dm_user_a, c.dm_user_b))
          OR (c.kind = 'client_dm' AND v_uid IN (c.dm_user_a, c.dm_user_b) AND app.can_access_sub_account(c.sub_account_id)))
      ORDER BY m.created_at DESC
      LIMIT 20) q), '[]'::jsonb);
END; $$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.comm_push_due(p_limit int) RETURNS TABLE (kind text, user_id uuid, title text, body text, link text, tag text, subs jsonb)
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
    (SELECT jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)) FROM public.push_subscriptions s WHERE s.user_id = r.uid)
  FROM rcpt r JOIN msgs m ON m.id = r.mid;
END; $$;
--> statement-breakpoint

-- Opens (makes if missing) the DM between the caller and one person on the other side of a client account: a teammate
-- on the agency's team and one of the client's people. Private to the two of them.
CREATE FUNCTION app.comm_open_client_dm(p_sub_account uuid, p_other_user uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_agency uuid;
  v_me_team boolean;
  v_other_team boolean;
  v_a uuid;
  v_b uuid;
  v_id uuid;
BEGIN
  IF v_uid IS NULL OR p_sub_account IS NULL OR p_other_user IS NULL OR p_other_user = v_uid THEN RAISE EXCEPTION 'pick someone to message' USING ERRCODE = '22023'; END IF;
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account AND deleted_at IS NULL;
  IF v_agency IS NULL OR NOT app.can_access_sub_account(p_sub_account) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  v_me_team := EXISTS (SELECT 1 FROM public.memberships m WHERE m.agency_id = v_agency AND m.user_id = v_uid AND m.sub_account_id IS NULL AND m.status = 'active');
  v_other_team := EXISTS (SELECT 1 FROM public.memberships m WHERE m.agency_id = v_agency AND m.user_id = p_other_user AND m.sub_account_id IS NULL AND m.status = 'active');
  -- One of each side: the teammate, and a client's person who is active on this account and not on the agency's team.
  IF v_me_team = v_other_team
    OR NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.sub_account_id = p_sub_account AND m.status = 'active'
      AND m.user_id = CASE WHEN v_me_team THEN p_other_user ELSE v_uid END) THEN
    RAISE EXCEPTION 'direct messages here are between the agency''s team and the client''s people' USING ERRCODE = '22023';
  END IF;
  v_a := least(v_uid, p_other_user);
  v_b := greatest(v_uid, p_other_user);
  SELECT id INTO v_id FROM public.comm_conversations WHERE kind = 'client_dm' AND sub_account_id = p_sub_account AND dm_user_a = v_a AND dm_user_b = v_b;
  IF v_id IS NULL THEN
    INSERT INTO public.comm_conversations (agency_id, kind, sub_account_id, dm_user_a, dm_user_b, created_by)
    VALUES (v_agency, 'client_dm', p_sub_account, v_a, v_b, v_uid)
    ON CONFLICT DO NOTHING RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      SELECT id INTO v_id FROM public.comm_conversations WHERE kind = 'client_dm' AND sub_account_id = p_sub_account AND dm_user_a = v_a AND dm_user_b = v_b;
    END IF;
  END IF;
  PERFORM app.comm_add_default_topic(v_id);
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- A client account's people on the agency's team, for the client's own "Messages" list: everyone they can message,
-- with the DM (if there is one yet), its newest message and their unread count. The client's people only.
CREATE FUNCTION app.comm_client_dms(p_sub_account uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_agency uuid;
  v_manager uuid;
BEGIN
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account AND deleted_at IS NULL;
  IF v_uid IS NULL OR v_agency IS NULL OR NOT app.can_access_sub_account(p_sub_account)
    OR EXISTS (SELECT 1 FROM public.memberships m WHERE m.agency_id = v_agency AND m.user_id = v_uid AND m.sub_account_id IS NULL AND m.status = 'active') THEN
    RETURN '[]'::jsonb;
  END IF;
  v_manager := app.comm_account_manager(p_sub_account);
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object('user_id', u.user_id, 'name', app.comm_person_name(u.user_id), 'manager', u.user_id = v_manager,
        'conversation_id', d.id, 'last_message_at', d.last_message_at,
        'online', coalesce((SELECT pz.last_seen_at > now() - interval '90 seconds' FROM public.comm_presence pz WHERE pz.user_id = u.user_id), false))
        || CASE WHEN d.id IS NULL THEN jsonb_build_object('last', NULL, 'unread', 0) ELSE app.comm_summary(d.id, v_uid) END
        ORDER BY d.last_message_at DESC NULLS LAST, u.user_id = v_manager DESC, lower(app.comm_person_name(u.user_id)))
    FROM (SELECT DISTINCT m.user_id FROM public.memberships m WHERE m.agency_id = v_agency AND m.sub_account_id IS NULL AND m.status = 'active') u
    LEFT JOIN public.comm_conversations d ON d.kind = 'client_dm' AND d.sub_account_id = p_sub_account
      AND d.dm_user_a = least(v_uid, u.user_id) AND d.dm_user_b = greatest(v_uid, u.user_id)), '[]'::jsonb);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.comm_open_client_dm(uuid, uuid), app.comm_client_dms(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.comm_open_client_dm(uuid, uuid), app.comm_client_dms(uuid) TO authenticated;
