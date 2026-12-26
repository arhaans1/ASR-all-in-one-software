-- Team Chat with the agency is for client accounts the agency manages (docs/COMM-HUB.md "Self-managed accounts").
-- A self-managed client account (sub_accounts.management = 'self') has no shared chat, no direct messages and no calls with
-- the agency, for either side; it asks for help with Support tickets. Its people keep My team, their own private chats.
-- Nothing is deleted: chats from when the agency managed the account are kept, closed to everyone, and are back if the
-- agency manages it again. The agency's own internal workspaces aren't client accounts, whatever their management says.
CREATE FUNCTION app.comm_agency_chat_off(p_sub_account uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = p_sub_account AND s.kind = 'client' AND s.management = 'self');
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.comm_agency_chat_off(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.comm_agency_chat_off(uuid) TO authenticated;
--> statement-breakpoint

-- Every function below is as before (1454-1524), plus this check. CREATE OR REPLACE keeps their rights.
-- Reading and posting: RLS on topics, messages, files, callbacks, meetings and voice notes goes through this one, and so do
-- posting, uploads, moves and topics.
CREATE OR REPLACE FUNCTION app.comm_can_read_conversation(p_conversation uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  c record;
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR p_conversation IS NULL THEN RETURN false; END IF;
  SELECT x.kind, x.agency_id, x.sub_account_id, x.dm_user_a, x.dm_user_b INTO c FROM public.comm_conversations x WHERE x.id = p_conversation;
  IF NOT FOUND THEN RETURN false; END IF;
  RETURN CASE c.kind
    WHEN 'client' THEN app.can_access_sub_account(c.sub_account_id) AND NOT app.comm_agency_chat_off(c.sub_account_id) AND NOT app.client_hidden_from(c.sub_account_id, v_uid)
    WHEN 'internal_team' THEN app.is_agency_member(c.agency_id)
    WHEN 'internal_group' THEN app.is_agency_member(c.agency_id) AND EXISTS (
      SELECT 1 FROM public.comm_conversation_members m WHERE m.conversation_id = p_conversation AND m.user_id = v_uid AND m.role <> 'setting')
    WHEN 'dm' THEN v_uid IN (c.dm_user_a, c.dm_user_b) AND app.is_agency_member(c.agency_id)
    -- Only its two people, while both still belong: the teammate on the agency, the client's person on the account.
    WHEN 'client_dm' THEN v_uid IN (c.dm_user_a, c.dm_user_b) AND app.can_access_sub_account(c.sub_account_id) AND NOT app.comm_agency_chat_off(c.sub_account_id) AND NOT app.client_hidden_from(c.sub_account_id, v_uid)
    WHEN 'account_group' THEN app.comm_my_team_on(c.sub_account_id) AND EXISTS (
      SELECT 1 FROM public.comm_conversation_members m WHERE m.conversation_id = p_conversation AND m.user_id = v_uid AND m.role <> 'setting')
    WHEN 'account_dm' THEN v_uid IN (c.dm_user_a, c.dm_user_b) AND app.comm_my_team_on(c.sub_account_id)
      AND app.comm_account_member(c.sub_account_id, CASE WHEN v_uid = c.dm_user_a THEN c.dm_user_b ELSE c.dm_user_a END)
    ELSE false
  END;
END; $$;
--> statement-breakpoint
-- Nobody is in those chats while they're closed: no pushes, and no personal webhooks, for a message still queued.
CREATE OR REPLACE FUNCTION app.comm_participant_ids(p_conversation uuid)
 RETURNS TABLE(user_id uuid, side text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  SELECT DISTINCT ON (x.user_id) x.user_id, x.side FROM (
    SELECT m.user_id, 'agency'::text AS side, 1 AS o
    FROM public.comm_conversations c
    JOIN public.memberships m ON m.agency_id = c.agency_id AND m.sub_account_id IS NULL AND m.status = 'active'
    WHERE c.id = p_conversation AND (c.kind = 'internal_team' OR (c.kind = 'client' AND NOT app.comm_workspace(c.sub_account_id)))
    UNION ALL
    SELECT m.user_id, CASE WHEN app.comm_workspace(c.sub_account_id) THEN 'account' WHEN r.level = 'agency' THEN 'agency' ELSE 'client' END::text, CASE WHEN r.level = 'agency' THEN 1 ELSE 2 END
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
    SELECT u.u, CASE WHEN app.comm_workspace(c.sub_account_id) THEN 'account' WHEN app.comm_team_member_on(c.sub_account_id, u.u) THEN 'agency' ELSE 'client' END::text,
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
  WHERE NOT EXISTS (SELECT 1 FROM public.comm_conversations k WHERE k.id = p_conversation AND k.kind IN ('client', 'client_dm') AND app.comm_agency_chat_off(k.sub_account_id))
  ORDER BY x.user_id, x.o;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_webhook_sees(p_agency uuid, p_owner uuid, p_conversation uuid, p_type text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM public.comm_conversations c WHERE c.id = p_conversation AND c.kind IN ('client', 'client_dm') AND app.comm_agency_chat_off(c.sub_account_id)) THEN false
    WHEN p_owner IS NOT NULL AND EXISTS (SELECT 1 FROM public.comm_conversations c WHERE c.id = p_conversation AND c.kind IN ('client', 'client_dm')
      AND app.client_hidden_from(c.sub_account_id, p_owner)) THEN false
    WHEN p_owner IS NOT NULL AND p_conversation IS NULL THEN EXISTS (
      SELECT 1 FROM public.memberships m WHERE m.agency_id = p_agency AND m.user_id = p_owner AND m.sub_account_id IS NULL AND m.status = 'active')
    WHEN p_owner IS NOT NULL THEN EXISTS (SELECT 1 FROM app.comm_participant_ids(p_conversation) p WHERE p.user_id = p_owner AND p.side = 'agency')
      -- An internal workspace's chats: the agency's team still gets its own webhooks there, listed on its team or not.
      OR EXISTS (SELECT 1 FROM public.comm_conversations c WHERE c.id = p_conversation AND c.kind IN ('client', 'client_dm') AND app.comm_workspace(c.sub_account_id)
        AND app.comm_team_member_on(c.sub_account_id, p_owner) AND (c.kind = 'client' OR p_owner IN (c.dm_user_a, c.dm_user_b)))
    WHEN p_type IN ('client', 'internal_team') THEN true
    WHEN p_type = 'group' THEN EXISTS (
      SELECT 1 FROM app.comm_participant_ids(p_conversation) p
      JOIN public.memberships m ON m.agency_id = p_agency AND m.user_id = p.user_id AND m.sub_account_id IS NULL AND m.status = 'active'
      WHERE app.membership_grants(m.id, 'billing.manage'))
    ELSE false END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_ensure_client_conversation(p_sub_account uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT app.can_access_sub_account(p_sub_account) OR app.client_hidden_from(p_sub_account, auth.uid()) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF app.comm_agency_chat_off(p_sub_account) THEN RAISE EXCEPTION 'this account is self-managed, so it has no chat with the agency. Use Support tickets instead' USING ERRCODE = '42501'; END IF;
  RETURN app.comm_client_conversation(p_sub_account);
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_open_client_dm(p_sub_account uuid, p_other_user uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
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
  IF v_agency IS NULL OR NOT app.can_access_sub_account(p_sub_account) OR app.client_hidden_from(p_sub_account, v_uid) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF app.comm_agency_chat_off(p_sub_account) THEN RAISE EXCEPTION 'this account is self-managed, so it has no chat with the agency. Use Support tickets instead' USING ERRCODE = '42501'; END IF;
  IF app.comm_workspace(p_sub_account) THEN
    -- An internal workspace: with anyone on its team (and whoever you already have messages with).
    IF NOT app.comm_workspace_on(p_sub_account) OR NOT (app.comm_workspace_member(p_sub_account, p_other_user) OR EXISTS (
        SELECT 1 FROM public.comm_conversations d WHERE d.kind = 'client_dm' AND d.sub_account_id = p_sub_account AND d.last_message_at IS NOT NULL
          AND d.dm_user_a = least(v_uid, p_other_user) AND d.dm_user_b = greatest(v_uid, p_other_user))) THEN
      RAISE EXCEPTION 'you can only message people on this workspace''s team' USING ERRCODE = '42501';
    END IF;
  ELSE
  v_me_team := app.comm_team_member_on(p_sub_account, v_uid);
  v_other_team := app.comm_team_member_on(p_sub_account, p_other_user);
  -- One of each side: the teammate, and a client's person who is active on this account and not on the agency's team.
  IF v_me_team = v_other_team
    OR NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.sub_account_id = p_sub_account AND m.status = 'active'
      AND m.user_id = CASE WHEN v_me_team THEN p_other_user ELSE v_uid END) THEN
    RAISE EXCEPTION 'direct messages here are between the agency''s team and the client''s people' USING ERRCODE = '22023';
  END IF;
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
CREATE OR REPLACE FUNCTION app.comm_client_dms(p_sub_account uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_agency uuid;
  v_manager uuid;
BEGIN
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account AND deleted_at IS NULL;
  IF app.comm_workspace(p_sub_account) THEN
    -- An internal workspace: everyone on its team, and whoever else you already have messages with.
    IF NOT app.comm_workspace_on(p_sub_account) THEN RETURN '[]'::jsonb; END IF;
    RETURN coalesce((
      SELECT jsonb_agg(jsonb_build_object('user_id', u.user_id, 'name', app.comm_person_name(u.user_id), 'manager', false, 'role', app.comm_workspace_role(p_sub_account, u.user_id),
          'conversation_id', d.id, 'last_message_at', d.last_message_at,
          'online', coalesce((SELECT pz.last_seen_at > now() - interval '90 seconds' FROM public.comm_presence pz WHERE pz.user_id = u.user_id), false))
          || CASE WHEN d.id IS NULL THEN jsonb_build_object('last', NULL, 'unread', 0) ELSE app.comm_summary(d.id, v_uid) END
          ORDER BY d.last_message_at DESC NULLS LAST, lower(app.comm_person_name(u.user_id)))
      FROM (SELECT m.user_id FROM public.memberships m WHERE m.sub_account_id = p_sub_account AND m.status = 'active' AND m.user_id <> v_uid
        UNION
        SELECT CASE WHEN x.dm_user_a = v_uid THEN x.dm_user_b ELSE x.dm_user_a END FROM public.comm_conversations x
        WHERE x.kind = 'client_dm' AND x.sub_account_id = p_sub_account AND x.last_message_at IS NOT NULL AND v_uid IN (x.dm_user_a, x.dm_user_b)) u
      LEFT JOIN public.comm_conversations d ON d.kind = 'client_dm' AND d.sub_account_id = p_sub_account
        AND d.dm_user_a = least(v_uid, u.user_id) AND d.dm_user_b = greatest(v_uid, u.user_id)), '[]'::jsonb);
  END IF;
  IF v_uid IS NULL OR v_agency IS NULL OR NOT app.can_access_sub_account(p_sub_account)
    OR app.comm_team_member_on(p_sub_account, v_uid) THEN
    RETURN '[]'::jsonb;
  END IF;
  IF app.comm_agency_chat_off(p_sub_account) THEN RETURN '[]'::jsonb; END IF;
  v_manager := app.comm_account_manager(p_sub_account);
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object('user_id', u.user_id, 'name', app.comm_person_name(u.user_id), 'manager', u.user_id = v_manager,
        'conversation_id', d.id, 'last_message_at', d.last_message_at,
        'online', coalesce((SELECT pz.last_seen_at > now() - interval '90 seconds' FROM public.comm_presence pz WHERE pz.user_id = u.user_id), false))
        || CASE WHEN d.id IS NULL THEN jsonb_build_object('last', NULL, 'unread', 0) ELSE app.comm_summary(d.id, v_uid) END
        ORDER BY d.last_message_at DESC NULLS LAST, u.user_id = v_manager DESC, lower(app.comm_person_name(u.user_id)))
    FROM (SELECT DISTINCT m.user_id FROM public.memberships m JOIN public.roles r ON r.id = m.role_id
      WHERE m.agency_id = v_agency AND m.status = 'active' AND (m.sub_account_id IS NULL OR (m.sub_account_id = p_sub_account AND r.level = 'agency'))) u
    LEFT JOIN public.comm_conversations d ON d.kind = 'client_dm' AND d.sub_account_id = p_sub_account
      AND d.dm_user_a = least(v_uid, u.user_id) AND d.dm_user_b = greatest(v_uid, u.user_id)), '[]'::jsonb);
END; $$;
--> statement-breakpoint
-- The Client Hub still lists the client, for its projects, Library and tickets, marked self_managed and without a chat.
CREATE OR REPLACE FUNCTION app.comm_hub_rail(p_agency uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_team uuid;
  v_wide boolean;
  v_owner boolean;
  v_clients jsonb;
BEGIN
  IF v_uid IS NULL OR NOT app.comm_hub_member(p_agency) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  -- Agency members get Internal Team, groups and teammates too; the team assigned to some clients only those clients.
  v_wide := app.is_agency_member(p_agency);
  v_team := CASE WHEN v_wide THEN app.comm_team_conversation(p_agency) END;
  -- Archived clients are apart, for the agency's owners only: never in the list, its counts or the unread sums.
  v_owner := app.can_archive_projects(p_agency);
  SELECT coalesce(jsonb_agg(jsonb_build_object('sub_account_id', s.id, 'name', s.name, 'conversation_id', c.id, 'last_message_at', c.last_message_at, 'archived', s.archived, 'self_managed', s.self_managed,
      'mine', EXISTS (SELECT 1 FROM public.projects pr WHERE pr.sub_account_id = s.id AND pr.operator_id = v_uid AND pr.status <> 'archived'))
      || CASE WHEN c.id IS NULL THEN jsonb_build_object('last', NULL, 'unread', 0) ELSE app.comm_summary(c.id, v_uid) END
      ORDER BY c.last_message_at DESC NULLS LAST, lower(s.name)), '[]'::jsonb) INTO v_clients
  FROM (SELECT a.id, a.name, app.client_archived(a.id) AS archived, app.comm_agency_chat_off(a.id) AS self_managed FROM public.sub_accounts a
    WHERE a.agency_id = p_agency AND a.deleted_at IS NULL AND (v_wide OR app.comm_team_on(a.id))) s
  LEFT JOIN public.comm_conversations c ON c.kind = 'client' AND c.sub_account_id = s.id AND NOT s.self_managed
  WHERE v_owner OR NOT s.archived;
  RETURN jsonb_build_object(
    'me', v_uid,
    'agency_wide', v_wide,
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
      WHERE v_wide AND c.agency_id = p_agency AND c.kind = 'internal_group' AND c.archived_at IS NULL
        AND EXISTS (SELECT 1 FROM public.comm_conversation_members g WHERE g.conversation_id = c.id AND g.user_id = v_uid AND g.role <> 'setting')), '[]'::jsonb),
    'teammates', coalesce((
      SELECT jsonb_agg(jsonb_build_object('user_id', u.user_id, 'name', app.comm_person_name(u.user_id), 'conversation_id', d.id,
          'last_message_at', d.last_message_at,
          'online', coalesce((SELECT pz.last_seen_at > now() - interval '90 seconds' FROM public.comm_presence pz WHERE pz.user_id = u.user_id), false))
          || CASE WHEN d.id IS NULL THEN jsonb_build_object('last', NULL, 'unread', 0) ELSE app.comm_summary(d.id, v_uid) END
          ORDER BY d.last_message_at DESC NULLS LAST, lower(app.comm_person_name(u.user_id)))
      FROM (SELECT DISTINCT m.user_id FROM public.memberships m WHERE v_wide AND m.agency_id = p_agency AND m.sub_account_id IS NULL AND m.status = 'active' AND m.user_id <> v_uid) u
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
        AND app.can_access_sub_account(d.sub_account_id) AND NOT app.client_archived(d.sub_account_id) AND NOT app.comm_agency_chat_off(d.sub_account_id)), '[]'::jsonb),
    'clients', coalesce((SELECT jsonb_agg(x.c - 'archived' ORDER BY x.o) FROM jsonb_array_elements(v_clients) WITH ORDINALITY x(c, o) WHERE NOT (x.c ->> 'archived')::boolean), '[]'::jsonb),
    'can_archive', v_owner,
    'archived_clients', coalesce((SELECT jsonb_agg(x.c - 'archived' ORDER BY x.o) FROM jsonb_array_elements(v_clients) WITH ORDINALITY x(c, o) WHERE (x.c ->> 'archived')::boolean), '[]'::jsonb));
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_search(p_agency uuid, p_query text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_q tsquery;
  v_words text;
BEGIN
  IF v_uid IS NULL OR NOT app.comm_hub_member(p_agency) THEN RETURN '[]'::jsonb; END IF;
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
        AND ((c.kind = 'client' AND app.comm_team_on(c.sub_account_id) AND NOT app.comm_agency_chat_off(c.sub_account_id) AND NOT app.client_archived(c.sub_account_id))
          OR (c.kind = 'internal_team' AND app.is_agency_member(p_agency))
          OR (c.kind = 'internal_group' AND app.is_agency_member(p_agency) AND EXISTS (SELECT 1 FROM public.comm_conversation_members g WHERE g.conversation_id = c.id AND g.user_id = v_uid AND g.role <> 'setting'))
          OR (c.kind = 'dm' AND v_uid IN (c.dm_user_a, c.dm_user_b) AND app.is_agency_member(p_agency))
          OR (c.kind = 'client_dm' AND v_uid IN (c.dm_user_a, c.dm_user_b) AND app.can_access_sub_account(c.sub_account_id) AND NOT app.comm_agency_chat_off(c.sub_account_id) AND NOT app.client_archived(c.sub_account_id)))
      ORDER BY m.created_at DESC
      LIMIT 20) q), '[]'::jsonb);
END; $$;
--> statement-breakpoint
-- Calls and callbacks between the client and the agency go with the chat.
CREATE OR REPLACE FUNCTION app.comm_call_availability(p_sub_account uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_agency uuid;
  v_am uuid;
  v_state text;
  s record;
  v_people jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL OR p_sub_account IS NULL OR NOT app.can_access_sub_account(p_sub_account) THEN RETURN NULL; END IF;
  -- An internal workspace has no Account Manager to call: its team calls each other (app.comm_workspace_call).
  IF app.comm_workspace(p_sub_account) OR app.comm_agency_chat_off(p_sub_account) THEN RETURN NULL; END IF;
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
CREATE OR REPLACE FUNCTION app.comm_call_start(p_sub_account uuid, p_offer text, p_callee uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_agency uuid;
  v_am uuid;
  v_conv uuid;
  v_id uuid;
BEGIN
  IF v_uid IS NULL OR p_sub_account IS NULL OR NOT app.can_access_sub_account(p_sub_account) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF app.comm_agency_chat_off(p_sub_account) THEN RAISE EXCEPTION 'this account is self-managed, so it has no chat with the agency. Use Support tickets instead' USING ERRCODE = '42501'; END IF;
  IF app.comm_workspace(p_sub_account) THEN RAISE EXCEPTION 'call people on your team from My Team' USING ERRCODE = '42501'; END IF;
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
CREATE OR REPLACE FUNCTION app.comm_call_client(p_sub_account uuid, p_callee uuid, p_offer text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_agency uuid;
  v_conv uuid;
  v_id uuid;
BEGIN
  IF v_uid IS NULL OR p_sub_account IS NULL OR p_callee IS NULL OR NOT app.can_access_sub_account(p_sub_account) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF app.comm_agency_chat_off(p_sub_account) THEN RAISE EXCEPTION 'this account is self-managed, so it has no chat with the agency. Use Support tickets instead' USING ERRCODE = '42501'; END IF;
  IF app.comm_workspace(p_sub_account) THEN RAISE EXCEPTION 'call people on your team from My Team' USING ERRCODE = '42501'; END IF;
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
CREATE OR REPLACE FUNCTION app.comm_request_callback(p_sub_account uuid, p_preferred_at timestamp with time zone, p_note text DEFAULT ''::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_agency uuid;
  v_tz text;
  v_conv uuid;
  v_topic uuid;
  v_note text := btrim(regexp_replace(coalesce(p_note, ''), '[\u0001-\u0008\u000b-\u001f\u007f]', '', 'g'));
  v_local timestamp;
  v_when text;
  v_msg uuid;
  v_id uuid;
BEGIN
  IF v_uid IS NULL OR p_sub_account IS NULL OR NOT app.can_access_sub_account(p_sub_account) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF app.comm_agency_chat_off(p_sub_account) THEN RAISE EXCEPTION 'this account is self-managed, so it has no chat with the agency. Use Support tickets instead' USING ERRCODE = '42501'; END IF;
  IF app.comm_workspace(p_sub_account) THEN RAISE EXCEPTION 'callbacks are for client accounts' USING ERRCODE = '42501'; END IF;
  SELECT agency_id, timezone INTO v_agency, v_tz FROM public.sub_accounts WHERE id = p_sub_account;
  IF app.comm_team_on(p_sub_account) THEN RAISE EXCEPTION 'callbacks are for the client''s people' USING ERRCODE = '42501'; END IF;
  IF p_preferred_at IS NULL OR p_preferred_at < now() - interval '10 minutes' OR p_preferred_at > now() + interval '60 days' THEN
    RAISE EXCEPTION 'pick a time in the next 60 days' USING ERRCODE = '22023';
  END IF;
  IF length(v_note) > 500 THEN RAISE EXCEPTION 'keep the note under 500 characters' USING ERRCODE = '22023'; END IF;
  IF (SELECT count(*) FROM public.comm_callbacks cb WHERE cb.requested_by = v_uid AND cb.created_at > now() - interval '1 day') >= 10 THEN
    RAISE EXCEPTION 'you''ve asked for a lot of callbacks today; your team will be in touch' USING ERRCODE = '22023';
  END IF;
  v_conv := app.comm_client_conversation(p_sub_account);
  SELECT id INTO v_topic FROM public.comm_topics WHERE conversation_id = v_conv AND is_default;
  BEGIN
    v_local := p_preferred_at AT TIME ZONE v_tz;
  EXCEPTION WHEN OTHERS THEN
    v_tz := 'Asia/Kolkata';
    v_local := p_preferred_at AT TIME ZONE v_tz;
  END;
  v_when := to_char(v_local, 'Dy DD Mon, FMHH12:MI ') || lower(to_char(v_local, 'AM'));
  v_msg := app.comm_post_message(v_topic, 'Requested a callback for ' || v_when || CASE WHEN v_note <> '' THEN E'\n' || v_note ELSE '' END);
  INSERT INTO public.comm_callbacks (agency_id, sub_account_id, conversation_id, message_id, requested_by, assignee_user_id, preferred_at, note)
  VALUES (v_agency, p_sub_account, v_conv, v_msg, v_uid, app.comm_account_manager(p_sub_account), p_preferred_at, v_note)
  RETURNING id INTO v_id;
  PERFORM app.comm_ping(v_conv, v_topic);
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- Tickets the agency made from the chat before stay the agency team's work: they still see them in the Client Hub's Tickets
-- tab and change their status (never the client, and never a client that's archived for this person: app.comm_team_on).
DROP POLICY comm_tickets_select ON public.comm_tickets;
--> statement-breakpoint
CREATE POLICY comm_tickets_select ON public.comm_tickets FOR SELECT TO authenticated
  USING ((app.comm_can_read_conversation(conversation_id) AND (show_to_client OR app.comm_is_operator(conversation_id)))
    OR (app.comm_agency_chat_off(sub_account_id) AND app.comm_team_on(sub_account_id)));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_set_ticket_status(p_ticket uuid, p_status text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  k record;
  v_card text := CASE p_status WHEN 'in_progress' THEN 'doing' WHEN 'done' THEN 'done' ELSE 'todo' END;
BEGIN
  SELECT * INTO k FROM public.comm_tickets WHERE id = p_ticket;
  IF NOT FOUND OR auth.uid() IS NULL OR NOT (app.comm_can_read_conversation(k.conversation_id) OR app.comm_agency_chat_off(k.sub_account_id)) OR NOT app.comm_is_operator(k.conversation_id) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF coalesce(p_status, '') NOT IN ('open', 'in_progress', 'done') THEN RAISE EXCEPTION 'pick a status' USING ERRCODE = '22023'; END IF;
  IF k.project_task_id IS NOT NULL THEN
    IF NOT (EXISTS (SELECT 1 FROM public.project_tasks t WHERE t.id = k.project_task_id AND t.assignee_id = auth.uid())
      OR (app.has_module(k.sub_account_id, 'projects') AND app.project_team_side(k.sub_account_id))) THEN
      RAISE EXCEPTION 'not allowed to change this project task' USING ERRCODE = '42501';
    END IF;
    UPDATE public.project_tasks SET done = (p_status = 'done') WHERE id = k.project_task_id AND done IS DISTINCT FROM (p_status = 'done');
    UPDATE public.team_tasks SET status = v_card, completed_at = CASE WHEN v_card = 'done' THEN coalesce(completed_at, now()) END
    WHERE project_task_id = k.project_task_id AND status IS DISTINCT FROM v_card;
  ELSIF k.team_task_id IS NOT NULL THEN
    UPDATE public.team_tasks SET status = v_card, completed_at = CASE WHEN v_card = 'done' THEN coalesce(completed_at, now()) END
    WHERE id = k.team_task_id AND status IS DISTINCT FROM v_card;
  END IF;
  UPDATE public.comm_tickets SET status = p_status, closed_at = CASE WHEN p_status = 'done' THEN coalesce(closed_at, now()) END
  WHERE id = p_ticket AND status IS DISTINCT FROM p_status;
END; $$;
