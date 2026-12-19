-- Client Hub access for the agency's team (docs/COMM-HUB.md "Who sees which clients"): anyone on the agency's team who
-- can open a client account works with that client in the Client Hub (its chat, projects, calls and everything else
-- there), not only agency-wide members. "The agency's team" on a client account: an agency-wide membership, or a
-- membership on that account with an agency-level role (app.assign_staff: Agency manager, Agency staff, custom agency
-- roles). The client account's own people (account-level roles) stay the client. Internal Team, groups and DMs between
-- teammates stay with agency-wide members.

-- Whether p_user is on the agency's team for this client account.
CREATE FUNCTION app.comm_team_member_on(p_sub_account uuid, p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p_user IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.sub_accounts s
    JOIN public.memberships m ON m.agency_id = s.agency_id AND m.user_id = p_user AND m.status = 'active'
    JOIN public.roles r ON r.id = m.role_id
    WHERE s.id = p_sub_account AND (m.sub_account_id IS NULL OR (m.sub_account_id = s.id AND r.level = 'agency')));
$$;
--> statement-breakpoint
-- The signed-in person works with this client as the agency's team (platform staff on a support grant too).
CREATE FUNCTION app.comm_team_on(p_sub_account uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT auth.uid() IS NOT NULL AND (app.comm_team_member_on(p_sub_account, auth.uid()) OR app.platform_sub_access(p_sub_account));
$$;
--> statement-breakpoint
-- Who may open the agency's Client Hub: agency members, and the agency's team assigned to some of its clients.
CREATE FUNCTION app.comm_hub_member(p_agency uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT auth.uid() IS NOT NULL AND (app.is_agency_member(p_agency) OR EXISTS (
    SELECT 1 FROM public.memberships m
    JOIN public.roles r ON r.id = m.role_id
    JOIN public.sub_accounts s ON s.id = m.sub_account_id AND s.deleted_at IS NULL
    WHERE m.agency_id = p_agency AND m.user_id = auth.uid() AND m.status = 'active' AND r.level = 'agency'));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.comm_team_member_on(uuid, uuid), app.comm_team_on(uuid), app.comm_hub_member(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.comm_team_on(uuid), app.comm_hub_member(uuid) TO authenticated;
--> statement-breakpoint

-- Operators of a client's chat: the agency's team on that client (move messages, topics, tickets, call back).
CREATE OR REPLACE FUNCTION app.comm_is_operator(p_conversation uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((SELECT CASE c.kind WHEN 'client' THEN app.comm_team_on(c.sub_account_id)
                                      WHEN 'client_dm' THEN false
                                      ELSE app.is_agency_member(c.agency_id) END
    FROM public.comm_conversations c WHERE c.id = p_conversation), false);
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
  ) x
  ORDER BY x.user_id, x.o;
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
CREATE OR REPLACE FUNCTION app.comm_hub_rail(p_agency uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_team uuid;
  v_wide boolean;
BEGIN
  IF v_uid IS NULL OR NOT app.comm_hub_member(p_agency) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  -- Agency members get Internal Team, groups and teammates too; the team assigned to some clients only those clients.
  v_wide := app.is_agency_member(p_agency);
  v_team := CASE WHEN v_wide THEN app.comm_team_conversation(p_agency) END;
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
        AND app.can_access_sub_account(d.sub_account_id)), '[]'::jsonb),
    'clients', coalesce((
      SELECT jsonb_agg(jsonb_build_object('sub_account_id', s.id, 'name', s.name, 'conversation_id', c.id, 'last_message_at', c.last_message_at,
          'mine', EXISTS (SELECT 1 FROM public.projects pr WHERE pr.sub_account_id = s.id AND pr.operator_id = v_uid AND pr.status <> 'archived'))
          || CASE WHEN c.id IS NULL THEN jsonb_build_object('last', NULL, 'unread', 0) ELSE app.comm_summary(c.id, v_uid) END
          ORDER BY c.last_message_at DESC NULLS LAST, lower(s.name))
      FROM public.sub_accounts s
      LEFT JOIN public.comm_conversations c ON c.kind = 'client' AND c.sub_account_id = s.id
      WHERE s.agency_id = p_agency AND s.deleted_at IS NULL AND (v_wide OR app.comm_team_on(s.id))), '[]'::jsonb));
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_search(p_agency uuid, p_query text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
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
        AND ((c.kind = 'client' AND app.comm_team_on(c.sub_account_id))
          OR (c.kind = 'internal_team' AND app.is_agency_member(p_agency))
          OR (c.kind = 'internal_group' AND app.is_agency_member(p_agency) AND EXISTS (SELECT 1 FROM public.comm_conversation_members g WHERE g.conversation_id = c.id AND g.user_id = v_uid AND g.role <> 'setting'))
          OR (c.kind = 'dm' AND v_uid IN (c.dm_user_a, c.dm_user_b) AND app.is_agency_member(p_agency))
          OR (c.kind = 'client_dm' AND v_uid IN (c.dm_user_a, c.dm_user_b) AND app.can_access_sub_account(c.sub_account_id)))
      ORDER BY m.created_at DESC
      LIMIT 20) q), '[]'::jsonb);
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_open_client_dm(p_sub_account uuid, p_other_user uuid) RETURNS uuid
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
  v_me_team := app.comm_team_member_on(p_sub_account, v_uid);
  v_other_team := app.comm_team_member_on(p_sub_account, p_other_user);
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
CREATE OR REPLACE FUNCTION app.comm_client_dms(p_sub_account uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_agency uuid;
  v_manager uuid;
BEGIN
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account AND deleted_at IS NULL;
  IF v_uid IS NULL OR v_agency IS NULL OR NOT app.can_access_sub_account(p_sub_account)
    OR app.comm_team_member_on(p_sub_account, v_uid) THEN
    RETURN '[]'::jsonb;
  END IF;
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

-- Projects: the agency's team on a client account works on its project (docs/ONBOARDING-REVAMP.md §2).
CREATE OR REPLACE FUNCTION app.project_team_side(p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((
    SELECT s.kind <> 'client' OR app.comm_team_on(s.id)
    FROM public.sub_accounts s WHERE s.id = p_sub_account_id), false);
$$;
--> statement-breakpoint

-- Calls: the agency's team on a client account calls its people and sees all its calls; only the client's people call
-- their Account Manager and ask for callbacks.
CREATE OR REPLACE FUNCTION app.comm_call_availability(p_sub_account uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_agency uuid;
  v_am uuid;
  v_state text;
  s record;
BEGIN
  IF v_uid IS NULL OR p_sub_account IS NULL OR NOT app.can_access_sub_account(p_sub_account) THEN RETURN NULL; END IF;
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account;
  v_am := app.comm_account_manager(p_sub_account);
  IF v_am IS NULL THEN
    RETURN jsonb_build_object('enabled', false, 'manager', NULL, 'state', 'disabled', 'can_call', false);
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
    'hours', CASE WHEN s.days IS NULL THEN NULL ELSE jsonb_build_object('days', to_jsonb(s.days), 'from', s.from_time, 'to', s.to_time, 'timezone', s.timezone) END);
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_call_start(p_sub_account uuid, p_offer text) RETURNS uuid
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
  v_am := app.comm_account_manager(p_sub_account);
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
    RAISE EXCEPTION 'your Account Manager isn''t available right now' USING ERRCODE = 'P0001', HINT = 'unavailable';
  END IF;
  v_conv := app.comm_client_conversation(p_sub_account);
  INSERT INTO public.comm_calls (agency_id, sub_account_id, conversation_id, caller_user_id, callee_user_id, direction)
  VALUES (v_agency, p_sub_account, v_conv, v_uid, v_am, 'to_agency') RETURNING id INTO v_id;
  INSERT INTO public.comm_call_signals (call_id, agency_id, sub_account_id, offer_sdp) VALUES (v_id, v_agency, p_sub_account, p_offer);
  PERFORM app.comm_call_ping(v_id);
  RETURN v_id;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_request_callback(p_sub_account uuid, p_preferred_at timestamptz, p_note text DEFAULT '') RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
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
CREATE OR REPLACE FUNCTION app.comm_voice_note_record(p_message uuid, p_duration_ms int) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  m record;
  v_att uuid;
  v_id uuid;
BEGIN
  SELECT x.*, c.kind AS ckind INTO m FROM public.comm_messages x JOIN public.comm_conversations c ON c.id = x.conversation_id WHERE x.id = p_message;
  IF NOT FOUND OR v_uid IS NULL OR m.author_user_id IS DISTINCT FROM v_uid OR m.kind <> 'user' OR m.ckind <> 'client'
    OR m.deleted_at IS NOT NULL OR m.created_at < now() - interval '10 minutes' THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT a.id INTO v_att FROM public.comm_attachments a WHERE a.message_id = p_message AND a.mime LIKE 'audio/%';
  IF v_att IS NULL OR (SELECT count(*) FROM public.comm_attachments a WHERE a.message_id = p_message) <> 1 THEN
    RAISE EXCEPTION 'a voice note is one recording' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.comm_voice_notes (agency_id, sub_account_id, conversation_id, message_id, attachment_id, created_by, for_user_id, duration_ms)
  VALUES (m.agency_id, m.sub_account_id, m.conversation_id, p_message, v_att, v_uid,
    CASE WHEN app.comm_team_on(m.sub_account_id) THEN NULL ELSE app.comm_account_manager(m.sub_account_id) END,
    greatest(0, least(coalesce(p_duration_ms, 0), 600000)))
  ON CONFLICT (message_id) DO NOTHING
  RETURNING id INTO v_id;
  PERFORM app.comm_ping(m.conversation_id, m.topic_id);
  RETURN v_id;
END; $$;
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
  IF EXISTS (SELECT 1 FROM public.comm_calls c WHERE (c.callee_user_id = p_callee OR c.caller_user_id = p_callee)
      AND (c.status = 'accepted' OR (c.status = 'ringing' AND c.created_at > now() - interval '60 seconds'))) THEN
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
CREATE OR REPLACE FUNCTION app.comm_call_log(p_sub_account uuid, p_limit int DEFAULT 50) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_agency uuid;
  v_team boolean;
BEGIN
  IF v_uid IS NULL OR p_sub_account IS NULL OR NOT app.can_access_sub_account(p_sub_account) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account;
  v_team := app.comm_team_on(p_sub_account) AND app.comm_can_read_conversation(app.comm_client_conversation(p_sub_account));
  PERFORM app.comm_call_expire(v_uid);
  RETURN coalesce((
    SELECT jsonb_agg(x ORDER BY x->>'created_at' DESC)
    FROM (
      SELECT jsonb_build_object(
        'id', c.id, 'direction', c.direction, 'status', c.status, 'end_reason', c.end_reason,
        'caller', jsonb_build_object('id', c.caller_user_id, 'name', app.comm_person_name(c.caller_user_id)),
        'callee', jsonb_build_object('id', c.callee_user_id, 'name', app.comm_person_name(c.callee_user_id)),
        'created_at', c.created_at, 'answered_at', c.answered_at, 'ended_at', c.ended_at,
        'duration_s', CASE WHEN c.answered_at IS NOT NULL AND c.ended_at IS NOT NULL
          THEN greatest(0, floor(extract(epoch FROM c.ended_at - c.answered_at)))::int END) AS x
      FROM public.comm_calls c
      WHERE c.sub_account_id = p_sub_account AND (v_team OR c.caller_user_id = v_uid OR c.callee_user_id = v_uid)
      ORDER BY c.created_at DESC
      LIMIT least(greatest(coalesce(p_limit, 50), 1), 200)
    ) s), '[]'::jsonb);
END; $$;
