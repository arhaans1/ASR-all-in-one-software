CREATE INDEX "projects_sub_account_idx" ON "projects" USING btree ("sub_account_id","status");
--> statement-breakpoint
-- Archived clients in the Client Hub (docs/COMM-HUB.md "Archived clients"): a client whose projects are all archived is
-- off the Client Hub for everyone but the agency's owners, who find it under the Archived filter. Only they archive a
-- project or bring it back. Everything below is worked out from projects.status, so projects archived before this
-- migration follow it at once.

-- The signed-in person holds the Agency owner role itself. Not app.is_agency_owner(), which is also true for custom
-- roles with billing.manage and for support grants.
CREATE FUNCTION app.is_agency_owner_role(p_agency uuid, p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p_user IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.memberships m JOIN public.roles r ON r.id = m.role_id
    WHERE m.agency_id = p_agency AND m.user_id = p_user AND m.sub_account_id IS NULL AND m.status = 'active' AND r.key = 'agency_owner');
$$;
--> statement-breakpoint
CREATE FUNCTION app.can_archive_projects(p_agency uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.is_agency_owner_role(p_agency, auth.uid());
$$;
--> statement-breakpoint
-- A client (not the agency's own internal workspace) with projects, all of them archived.
CREATE FUNCTION app.client_archived(p_sub_account uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.projects p WHERE p.sub_account_id = p_sub_account AND p.status = 'archived')
    AND NOT EXISTS (SELECT 1 FROM public.projects p WHERE p.sub_account_id = p_sub_account AND p.status <> 'archived')
    AND EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = p_sub_account AND s.kind = 'client');
$$;
--> statement-breakpoint
-- An archived client is closed to this person: on the agency's team there, without being an agency owner. The client's own
-- people keep their Team Chat.
CREATE FUNCTION app.client_hidden_from(p_sub_account uuid, p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.client_archived(p_sub_account)
    AND (app.comm_team_member_on(p_sub_account, p_user) OR (coalesce(p_user = auth.uid(), false) AND app.platform_sub_access(p_sub_account)))
    AND NOT app.is_agency_owner_role((SELECT s.agency_id FROM public.sub_accounts s WHERE s.id = p_sub_account), p_user);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.is_agency_owner_role(uuid, uuid), app.can_archive_projects(uuid), app.client_archived(uuid), app.client_hidden_from(uuid, uuid)
  FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.can_archive_projects(uuid) TO authenticated;
--> statement-breakpoint

-- ── Projects: only an agency owner archives, or touches an archived project ─────────────────────────────────────────
-- (app.project_team_side goes through app.comm_team_on below, so nobody else starts a project on an archived client either.)
DROP POLICY projects_insert ON public.projects;
--> statement-breakpoint
CREATE POLICY projects_insert ON public.projects FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'projects') AND app.project_team_side(sub_account_id) AND (status <> 'archived' OR app.can_archive_projects(agency_id)));
--> statement-breakpoint
DROP POLICY projects_update ON public.projects;
--> statement-breakpoint
CREATE POLICY projects_update ON public.projects FOR UPDATE TO authenticated
  USING (app.has_module(sub_account_id, 'projects') AND app.project_team_side(sub_account_id) AND (status <> 'archived' OR app.can_archive_projects(agency_id)))
  WITH CHECK (app.has_module(sub_account_id, 'projects') AND app.project_team_side(sub_account_id) AND (status <> 'archived' OR app.can_archive_projects(agency_id)));
--> statement-breakpoint
DROP POLICY projects_delete ON public.projects;
--> statement-breakpoint
CREATE POLICY projects_delete ON public.projects FOR DELETE TO authenticated
  USING (app.has_module(sub_account_id, 'projects') AND app.project_team_side(sub_account_id) AND (status <> 'archived' OR app.can_archive_projects(agency_id)));
--> statement-breakpoint

-- ── The Client Hub ──────────────────────────────────────────────────────────────────────────────────────────────────
-- Not the team's while it's hidden from them: calls, recordings, tickets, topics.
CREATE OR REPLACE FUNCTION app.comm_team_on(p_sub_account uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  SELECT auth.uid() IS NOT NULL AND (app.comm_team_member_on(p_sub_account, auth.uid()) OR app.platform_sub_access(p_sub_account))
    AND NOT app.client_hidden_from(p_sub_account, auth.uid());
$$;
--> statement-breakpoint
-- Reading and posting, by link or by id too.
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
    WHEN 'client' THEN app.can_access_sub_account(c.sub_account_id) AND NOT app.client_hidden_from(c.sub_account_id, v_uid)
    WHEN 'internal_team' THEN app.is_agency_member(c.agency_id)
    WHEN 'internal_group' THEN app.is_agency_member(c.agency_id) AND EXISTS (
      SELECT 1 FROM public.comm_conversation_members m WHERE m.conversation_id = p_conversation AND m.user_id = v_uid AND m.role <> 'setting')
    WHEN 'dm' THEN v_uid IN (c.dm_user_a, c.dm_user_b) AND app.is_agency_member(c.agency_id)
    -- Only its two people, while both still belong: the teammate on the agency, the client's person on the account.
    WHEN 'client_dm' THEN v_uid IN (c.dm_user_a, c.dm_user_b) AND app.can_access_sub_account(c.sub_account_id) AND NOT app.client_hidden_from(c.sub_account_id, v_uid)
    WHEN 'account_group' THEN app.comm_my_team_on(c.sub_account_id) AND EXISTS (
      SELECT 1 FROM public.comm_conversation_members m WHERE m.conversation_id = p_conversation AND m.user_id = v_uid AND m.role <> 'setting')
    WHEN 'account_dm' THEN v_uid IN (c.dm_user_a, c.dm_user_b) AND app.comm_my_team_on(c.sub_account_id)
      AND app.comm_account_member(c.sub_account_id, CASE WHEN v_uid = c.dm_user_a THEN c.dm_user_b ELSE c.dm_user_a END)
    ELSE false
  END;
END; $$;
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
  SELECT coalesce(jsonb_agg(jsonb_build_object('sub_account_id', s.id, 'name', s.name, 'conversation_id', c.id, 'last_message_at', c.last_message_at, 'archived', s.archived,
      'mine', EXISTS (SELECT 1 FROM public.projects pr WHERE pr.sub_account_id = s.id AND pr.operator_id = v_uid AND pr.status <> 'archived'))
      || CASE WHEN c.id IS NULL THEN jsonb_build_object('last', NULL, 'unread', 0) ELSE app.comm_summary(c.id, v_uid) END
      ORDER BY c.last_message_at DESC NULLS LAST, lower(s.name)), '[]'::jsonb) INTO v_clients
  FROM (SELECT a.id, a.name, app.client_archived(a.id) AS archived FROM public.sub_accounts a
    WHERE a.agency_id = p_agency AND a.deleted_at IS NULL AND (v_wide OR app.comm_team_on(a.id))) s
  LEFT JOIN public.comm_conversations c ON c.kind = 'client' AND c.sub_account_id = s.id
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
        AND app.can_access_sub_account(d.sub_account_id) AND NOT app.client_archived(d.sub_account_id)), '[]'::jsonb),
    'clients', coalesce((SELECT jsonb_agg(x.c - 'archived' ORDER BY x.o) FROM jsonb_array_elements(v_clients) WITH ORDINALITY x(c, o) WHERE NOT (x.c ->> 'archived')::boolean), '[]'::jsonb),
    'can_archive', v_owner,
    'archived_clients', coalesce((SELECT jsonb_agg(x.c - 'archived' ORDER BY x.o) FROM jsonb_array_elements(v_clients) WITH ORDINALITY x(c, o) WHERE (x.c ->> 'archived')::boolean), '[]'::jsonb));
END; $$;
--> statement-breakpoint
-- Search leaves archived clients out for everyone (an owner finds them by name under Archived).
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
        AND ((c.kind = 'client' AND app.comm_team_on(c.sub_account_id) AND NOT app.client_archived(c.sub_account_id))
          OR (c.kind = 'internal_team' AND app.is_agency_member(p_agency))
          OR (c.kind = 'internal_group' AND app.is_agency_member(p_agency) AND EXISTS (SELECT 1 FROM public.comm_conversation_members g WHERE g.conversation_id = c.id AND g.user_id = v_uid AND g.role <> 'setting'))
          OR (c.kind = 'dm' AND v_uid IN (c.dm_user_a, c.dm_user_b) AND app.is_agency_member(p_agency))
          OR (c.kind = 'client_dm' AND v_uid IN (c.dm_user_a, c.dm_user_b) AND app.can_access_sub_account(c.sub_account_id) AND NOT app.client_archived(c.sub_account_id)))
      ORDER BY m.created_at DESC
      LIMIT 20) q), '[]'::jsonb);
END; $$;
--> statement-breakpoint
-- No pushes or personal webhooks about a client the person can't open.
CREATE OR REPLACE FUNCTION app.comm_push_rows(p_ids uuid[])
 RETURNS TABLE(kind text, user_id uuid, title text, body text, link text, tag text, topic_id uuid, subs jsonb)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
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
      AND NOT (m.ckind IN ('client', 'client_dm') AND app.client_hidden_from(m.csub, p.user_id))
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
      WHEN r.side IN ('client', 'account') AND m.ckind = 'client_dm' THEN '/s/' || m.csub || '/team-chat?dm=' || m.author_user_id
      WHEN r.side IN ('client', 'account') THEN '/s/' || m.csub || '/team-chat?topic=' || m.topic_id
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
CREATE OR REPLACE FUNCTION app.comm_webhook_sees(p_agency uuid, p_owner uuid, p_conversation uuid, p_type text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  SELECT CASE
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
