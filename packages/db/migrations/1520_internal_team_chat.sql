ALTER TABLE "comm_call_rooms" DROP CONSTRAINT "comm_call_rooms_kind_check";--> statement-breakpoint
ALTER TABLE "comm_call_rooms" DROP CONSTRAINT "comm_call_rooms_client_check";--> statement-breakpoint
ALTER TABLE "comm_call_rooms" ADD CONSTRAINT "comm_call_rooms_kind_check" CHECK ("comm_call_rooms"."kind" in ('direct', 'huddle', 'conference', 'group'));--> statement-breakpoint
ALTER TABLE "comm_call_rooms" ADD CONSTRAINT "comm_call_rooms_client_check" CHECK (("comm_call_rooms"."kind" not in ('conference', 'group') or "comm_call_rooms"."sub_account_id" is not null) and ("comm_call_rooms"."kind" = 'conference') = ("comm_call_rooms"."call_id" is not null));
--> statement-breakpoint
-- Internal workspaces' Team Chat (docs/COMM-HUB.md "Internal workspaces"): the agency's own accounts
-- (sub_accounts.kind 'internal'). Their team is the people added to that account itself, whatever their role: the
-- agency-wide team is no longer listed, mentioned, notified or called there. Client accounts are untouched.
CREATE FUNCTION app.comm_workspace(p_sub_account uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = p_sub_account AND s.kind = 'internal' AND s.deleted_at IS NULL);
$$;
--> statement-breakpoint
-- On the workspace's own team: added to it, not just able to open it as agency-wide team.
CREATE FUNCTION app.comm_workspace_member(p_sub_account uuid, p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p_user IS NOT NULL AND app.comm_workspace(p_sub_account) AND EXISTS (
    SELECT 1 FROM public.memberships m WHERE m.sub_account_id = p_sub_account AND m.user_id = p_user AND m.status = 'active');
$$;
--> statement-breakpoint
-- Who can message and call the workspace's team: its own people, and the agency's team who can open it (not a support visit).
CREATE FUNCTION app.comm_workspace_on(p_sub_account uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT auth.uid() IS NOT NULL AND app.comm_workspace(p_sub_account) AND app.can_access_sub_account(p_sub_account)
    AND (app.comm_workspace_member(p_sub_account, auth.uid()) OR app.comm_team_member_on(p_sub_account, auth.uid()));
$$;
--> statement-breakpoint
-- A person's role on the workspace, null when they aren't on its team.
CREATE FUNCTION app.comm_workspace_role(p_sub_account uuid, p_user uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT r.name FROM public.memberships m JOIN public.roles r ON r.id = m.role_id
  WHERE app.comm_workspace(p_sub_account) AND m.sub_account_id = p_sub_account AND m.user_id = p_user AND m.status = 'active' LIMIT 1;
$$;
--> statement-breakpoint
-- The "My Team" list: the workspace's own people. `on` is false for someone who can only look (a support visit).
CREATE FUNCTION app.comm_workspace_team(p_sub_account uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT app.comm_workspace(p_sub_account) OR NOT app.can_access_sub_account(p_sub_account) THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('on', app.comm_workspace_on(p_sub_account), 'people', coalesce((
    SELECT jsonb_agg(jsonb_build_object('id', m.user_id, 'name', app.comm_person_name(m.user_id), 'role', r.name, 'busy', app.comm_person_on_call(m.user_id),
        'online', coalesce((SELECT pz.last_seen_at > now() - interval '90 seconds' FROM public.comm_presence pz WHERE pz.user_id = m.user_id), false))
      ORDER BY lower(app.comm_person_name(m.user_id)))
    FROM public.memberships m JOIN public.roles r ON r.id = m.role_id
    WHERE m.sub_account_id = p_sub_account AND m.status = 'active'), '[]'::jsonb));
END; $$;
--> statement-breakpoint
-- Calls people on the workspace's team: one person is a 1:1 call (its line goes in the two's direct messages), several a
-- group call. Returns the room and the rings to push. Someone already on a call is left as missed on a group call.
CREATE FUNCTION app.comm_workspace_call(p_sub_account uuid, p_users uuid[], p_session uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_users uuid[];
  v_user uuid;
  v_agency uuid;
  v_conv uuid;
  v_room uuid;
  v_id uuid;
  v_invites uuid[] := '{}';
BEGIN
  IF NOT app.comm_workspace_on(p_sub_account) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  SELECT coalesce(array_agg(DISTINCT u), '{}') INTO v_users FROM unnest(coalesce(p_users, '{}')) u WHERE u IS NOT NULL AND u <> v_uid;
  IF cardinality(v_users) = 0 THEN RAISE EXCEPTION 'pick someone to call' USING ERRCODE = '22023'; END IF;
  IF cardinality(v_users) > 5 THEN RAISE EXCEPTION 'a call can have up to 6 people' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM unnest(v_users) u WHERE NOT app.comm_workspace_member(p_sub_account, u)) THEN
    RAISE EXCEPTION 'you can only call people on this workspace''s team' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.comm_call_rooms r WHERE r.started_by = v_uid AND r.kind IN ('direct', 'group') AND r.created_at > now() - interval '3 seconds') THEN
    RAISE EXCEPTION 'one moment, a call is already starting' USING ERRCODE = '22023';
  END IF;
  FOREACH v_user IN ARRAY v_users LOOP PERFORM app.comm_call_expire(v_user); END LOOP;
  IF NOT EXISTS (SELECT 1 FROM unnest(v_users) u WHERE NOT app.comm_person_on_call(u)) THEN
    RAISE EXCEPTION '%', CASE WHEN cardinality(v_users) = 1 THEN 'they''re on another call right now' ELSE 'they''re all on other calls right now' END USING ERRCODE = 'P0001', HINT = 'unavailable';
  END IF;
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account;
  v_conv := CASE WHEN cardinality(v_users) = 1 THEN app.comm_open_client_dm(p_sub_account, v_users[1]) ELSE app.comm_client_conversation(p_sub_account) END;
  INSERT INTO public.comm_call_rooms (agency_id, sub_account_id, conversation_id, kind, started_by)
  VALUES (v_agency, p_sub_account, v_conv, CASE WHEN cardinality(v_users) = 1 THEN 'direct' ELSE 'group' END, v_uid) RETURNING id INTO v_room;
  FOREACH v_user IN ARRAY v_users LOOP
    IF app.comm_person_on_call(v_user) THEN
      INSERT INTO public.comm_call_room_members (room_id, agency_id, sub_account_id, user_id, side, state, invited_by, invited_at, left_at)
      VALUES (v_room, v_agency, p_sub_account, v_user, 'account', 'missed', v_uid, now(), now());
    ELSE
      INSERT INTO public.comm_call_room_members (room_id, agency_id, sub_account_id, user_id, side, state, invited_by, invited_at)
      VALUES (v_room, v_agency, p_sub_account, v_user, 'account', 'ringing', v_uid, now()) RETURNING id INTO v_id;
      v_invites := v_invites || v_id;
    END IF;
  END LOOP;
  PERFORM app.comm_room_enter(v_room, v_uid, 'account', p_session);
  RETURN jsonb_build_object('room', v_room, 'invites', to_jsonb(v_invites));
END; $$;
--> statement-breakpoint
-- The Calls tab: the calls and huddles this person was on or was rung for, newest first (and client-style calls from
-- before the workspace had its own, which only two people were on).
CREATE FUNCTION app.comm_workspace_calls(p_sub_account uuid, p_limit integer DEFAULT 50) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_room uuid;
BEGIN
  IF NOT app.comm_workspace(p_sub_account) OR NOT app.can_access_sub_account(p_sub_account) OR v_uid IS NULL THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  FOR v_room IN SELECT m.room_id FROM public.comm_call_room_members m JOIN public.comm_call_rooms r ON r.id = m.room_id AND r.ended_at IS NULL
    WHERE m.user_id = v_uid AND r.sub_account_id = p_sub_account LOOP
    PERFORM app.comm_room_expire(v_room);
  END LOOP;
  RETURN coalesce((
    SELECT jsonb_agg(x.v ORDER BY x.at DESC) FROM (
      SELECT q.at, q.v FROM (
        SELECT r.created_at AS at, jsonb_build_object('id', r.id, 'kind', r.kind, 'started_by', r.started_by, 'created_at', r.created_at, 'ended_at', r.ended_at,
          'mine', me.state,
          -- Talking time: from the second person joining to the end.
          'duration_s', CASE WHEN r.ended_at IS NOT NULL THEN (SELECT greatest(0, floor(extract(epoch FROM r.ended_at - m.joined_at)))::int
            FROM public.comm_call_room_members m WHERE m.room_id = r.id AND m.joined_at IS NOT NULL ORDER BY m.joined_at OFFSET 1 LIMIT 1) END,
          'people', (SELECT jsonb_agg(jsonb_build_object('id', m.user_id, 'name', app.comm_person_name(m.user_id), 'state', m.state, 'joined', m.joined_at IS NOT NULL)
            ORDER BY m.user_id IS DISTINCT FROM r.started_by, m.joined_at NULLS LAST, m.invited_at, m.user_id)
            FROM public.comm_call_room_members m WHERE m.room_id = r.id)) AS v
        FROM public.comm_call_rooms r JOIN public.comm_call_room_members me ON me.room_id = r.id AND me.user_id = v_uid
        WHERE r.sub_account_id = p_sub_account AND r.kind IN ('direct', 'huddle', 'group') AND NOT app.comm_is_my_team(r.conversation_id)
        UNION ALL
        SELECT c.created_at, jsonb_build_object('id', c.id, 'kind', 'direct', 'started_by', c.caller_user_id, 'created_at', c.created_at, 'ended_at', c.ended_at,
          'mine', CASE WHEN c.answered_at IS NOT NULL OR c.caller_user_id = v_uid THEN 'left' WHEN c.status = 'declined' THEN 'declined' ELSE 'missed' END,
          'duration_s', CASE WHEN c.answered_at IS NOT NULL AND c.ended_at IS NOT NULL THEN greatest(0, floor(extract(epoch FROM c.ended_at - c.answered_at)))::int END,
          'people', (SELECT jsonb_agg(jsonb_build_object('id', p.u, 'name', app.comm_person_name(p.u),
              'state', CASE WHEN p.n = 1 OR c.answered_at IS NOT NULL THEN 'left' WHEN c.status = 'declined' THEN 'declined' ELSE 'missed' END,
              'joined', p.n = 1 OR c.answered_at IS NOT NULL) ORDER BY p.n)
            FROM (VALUES (c.caller_user_id, 1), (c.callee_user_id, 2)) AS p(u, n)))
        FROM public.comm_calls c WHERE c.sub_account_id = p_sub_account AND v_uid IN (c.caller_user_id, c.callee_user_id) AND c.ended_at IS NOT NULL
      ) q ORDER BY q.at DESC LIMIT least(greatest(coalesce(p_limit, 50), 1), 200)
    ) x), '[]'::jsonb);
END; $$;
--> statement-breakpoint
-- The functions below are as they were, plus the internal workspace. CREATE OR REPLACE keeps their rights.
CREATE OR REPLACE FUNCTION app.comm_participant_ids(p_conversation uuid)
 RETURNS TABLE(user_id uuid, side text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  ORDER BY x.user_id, x.o;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_people(p_conversation uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
END; $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_open_client_dm(p_sub_account uuid, p_other_user uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
END; $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_client_dms(p_sub_account uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
END; $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_push_rows(p_ids uuid[])
 RETURNS TABLE(kind text, user_id uuid, title text, body text, link text, tag text, topic_id uuid, subs jsonb)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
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
END; $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_webhook_sees(p_agency uuid, p_owner uuid, p_conversation uuid, p_type text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT CASE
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
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_create_meeting(p_topic uuid, p_title text, p_starts_at timestamp with time zone, p_minutes integer, p_agency_guests uuid[], p_client_guests uuid[], p_want_meet boolean, p_notes text, p_time_zone text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  t record;
  v_title text := app.comm_clean_name(p_title, 200);
  v_tz text := coalesce(nullif(btrim(p_time_zone), ''), 'Asia/Kolkata');
  v_agency uuid[];
  v_client uuid[];
  v_message uuid;
  v_id uuid;
BEGIN
  SELECT tp.id, tp.conversation_id, tp.archived_at, c.kind, c.agency_id, c.sub_account_id INTO t
  FROM public.comm_topics tp JOIN public.comm_conversations c ON c.id = tp.conversation_id WHERE tp.id = p_topic;
  IF NOT FOUND OR v_uid IS NULL OR NOT app.comm_can_post(t.conversation_id) OR NOT app.comm_is_operator(t.conversation_id) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF t.archived_at IS NOT NULL THEN RAISE EXCEPTION 'this topic is archived' USING ERRCODE = '22023'; END IF;
  IF v_title IS NULL OR v_title = '' THEN RAISE EXCEPTION 'give the meeting a title' USING ERRCODE = '22023'; END IF;
  IF p_starts_at IS NULL OR p_starts_at < now() - interval '1 hour' THEN RAISE EXCEPTION 'pick a time that hasn''t passed' USING ERRCODE = '22023'; END IF;
  IF p_minutes IS NULL OR p_minutes < 5 OR p_minutes > 720 THEN RAISE EXCEPTION 'meetings are 5 minutes to 12 hours' USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names z WHERE z.name = v_tz) THEN RAISE EXCEPTION 'unknown time zone' USING ERRCODE = '22023'; END IF;
  IF length(coalesce(p_notes, '')) > 2000 THEN RAISE EXCEPTION 'notes can be up to 2000 characters' USING ERRCODE = '22023'; END IF;

  SELECT coalesce(array_agg(DISTINCT g), '{}') INTO v_agency FROM unnest(coalesce(p_agency_guests, '{}')) g;
  SELECT coalesce(array_agg(DISTINCT g), '{}') INTO v_client FROM unnest(coalesce(p_client_guests, '{}')) g;
  IF t.kind <> 'client' AND cardinality(v_client) > 0 THEN RAISE EXCEPTION 'client guests are for client chats' USING ERRCODE = '22023'; END IF;
  IF cardinality(v_agency) + cardinality(v_client) = 0 THEN RAISE EXCEPTION 'invite at least one person' USING ERRCODE = '22023'; END IF;
  IF cardinality(v_agency) + cardinality(v_client) > 50 THEN RAISE EXCEPTION 'up to 50 guests' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM unnest(v_agency) g WHERE g NOT IN (SELECT p.user_id FROM app.comm_participant_ids(t.conversation_id) p WHERE p.side IN ('agency', 'account')))
    OR EXISTS (SELECT 1 FROM unnest(v_client) g WHERE g NOT IN (SELECT p.user_id FROM app.comm_participant_ids(t.conversation_id) p WHERE p.side = 'client')) THEN
    RAISE EXCEPTION 'guests must be people in this chat' USING ERRCODE = '22023';
  END IF;

  v_message := app.comm_post_message(p_topic,
    '📅 ' || v_title || ' · ' || to_char(p_starts_at AT TIME ZONE v_tz, 'Dy DD Mon YYYY, FMHH12:MI AM') || ' (' || v_tz || ')',
    NULL, false, v_agency || v_client, '[]'::jsonb);
  INSERT INTO public.comm_meetings (conversation_id, topic_id, agency_id, sub_account_id, message_id, title, notes, starts_at, ends_at, time_zone,
    agency_guest_ids, client_guest_ids, want_meet, created_by)
  VALUES (t.conversation_id, p_topic, t.agency_id, t.sub_account_id, v_message, v_title, btrim(coalesce(p_notes, '')), p_starts_at,
    p_starts_at + make_interval(mins => p_minutes), v_tz, v_agency, v_client, coalesce(p_want_meet, true), v_uid)
  RETURNING id INTO v_id;
  RETURN v_id;
END; $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_call_people(p_sub_account uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', x.user_id, 'name', x.name, 'manager', x.manager, 'state', x.state,
    'hours', jsonb_build_object('days', to_jsonb(x.days), 'from', x.from_time, 'to', x.to_time, 'timezone', x.timezone)) ORDER BY x.manager DESC, lower(x.name)), '[]'::jsonb)
  FROM (
    SELECT cs.*, app.comm_person_name(cs.user_id) AS name, cs.user_id IS NOT DISTINCT FROM app.comm_account_manager(p_sub_account) AS manager, app.comm_call_state(cs.agency_id, cs.user_id) AS state
    FROM public.sub_accounts s JOIN public.comm_call_settings cs ON cs.agency_id = s.agency_id AND cs.enabled
    WHERE s.id = p_sub_account AND s.kind <> 'internal' AND app.comm_team_member_on(p_sub_account, cs.user_id)) x;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_call_availability(p_sub_account uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  IF app.comm_workspace(p_sub_account) THEN RETURN NULL; END IF;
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
END; $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_call_start(p_sub_account uuid, p_offer text, p_callee uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_agency uuid;
  v_am uuid;
  v_conv uuid;
  v_id uuid;
BEGIN
  IF v_uid IS NULL OR p_sub_account IS NULL OR NOT app.can_access_sub_account(p_sub_account) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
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
END; $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_call_client(p_sub_account uuid, p_callee uuid, p_offer text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_agency uuid;
  v_conv uuid;
  v_id uuid;
BEGIN
  IF v_uid IS NULL OR p_sub_account IS NULL OR p_callee IS NULL OR NOT app.can_access_sub_account(p_sub_account) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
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
END; $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_request_callback(p_sub_account uuid, p_preferred_at timestamp with time zone, p_note text DEFAULT ''::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
END; $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_room_can_read(p_room uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.comm_call_rooms r WHERE r.id = p_room AND CASE
      WHEN r.kind = 'conference' THEN app.can_access_sub_account(r.sub_account_id) AND EXISTS (
        SELECT 1 FROM public.comm_call_room_members m WHERE m.room_id = r.id AND m.user_id = auth.uid() AND m.state IN ('ringing', 'joined'))
      -- An internal workspace's calls: a huddle for everyone in its chat, other calls for the people on them.
      WHEN r.sub_account_id IS NOT NULL AND NOT app.comm_is_my_team(r.conversation_id) THEN app.comm_workspace_on(r.sub_account_id) AND (r.kind = 'huddle' OR EXISTS (
        SELECT 1 FROM public.comm_call_room_members m WHERE m.room_id = r.id AND m.user_id = auth.uid()))
      WHEN r.sub_account_id IS NOT NULL THEN app.comm_is_my_team(r.conversation_id) AND app.comm_can_read_conversation(r.conversation_id)
      ELSE app.is_agency_member(r.agency_id) AND app.comm_can_read_conversation(r.conversation_id) END);
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_room_ping(p_room uuid, p_users uuid[] DEFAULT NULL::uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user uuid;
  v_private boolean := (SELECT r.kind <> 'conference' AND r.sub_account_id IS NOT NULL AND app.comm_is_my_team(r.conversation_id) FROM public.comm_call_rooms r WHERE r.id = p_room);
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
END; $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_room_huddle_join(p_conversation uuid, p_session uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  c record;
  v_room uuid;
BEGIN
  SELECT * INTO c FROM public.comm_conversations WHERE id = p_conversation;
  IF NOT FOUND OR v_uid IS NULL OR (c.kind NOT IN ('internal_team', 'internal_group', 'account_group') AND NOT (c.kind = 'client' AND app.comm_workspace_on(c.sub_account_id)))
    OR (c.kind NOT IN ('account_group', 'client') AND NOT app.is_agency_member(c.agency_id))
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
  PERFORM app.comm_room_enter(v_room, v_uid, CASE WHEN c.kind IN ('account_group', 'client') THEN 'account' ELSE 'agency' END, p_session);
  RETURN v_room;
END; $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_room_settle(p_room uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
      WHEN 'group' THEN v_joined = 0 OR (v_joined < 2 AND v_ringing = 0)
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
END; $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_room_sync(p_room uuid, p_session uuid, p_muted boolean, p_ack bigint[] DEFAULT '{}'::bigint[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    -- On an internal workspace's calls anyone on the call can add people, once a 1:1 call was answered.
    'can_add', (r.kind = 'conference' AND me.side = 'agency') OR (r.kind <> 'conference' AND app.comm_workspace_on(r.sub_account_id) AND NOT app.comm_is_my_team(r.conversation_id)
      AND (r.kind <> 'direct' OR (SELECT count(*) FROM public.comm_call_room_members m WHERE m.room_id = p_room AND m.state = 'joined') > 1)),
    'title', CASE r.kind WHEN 'huddle' THEN (SELECT CASE c.kind WHEN 'internal_team' THEN 'Internal Team' WHEN 'client' THEN 'Team Chat' ELSE coalesce(c.name, 'Group') END FROM public.comm_conversations c WHERE c.id = r.conversation_id)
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
END; $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_room_ring_text(p_invite uuid, OUT title text, OUT body text, OUT link text, OUT tag text, OUT missed_title text, OUT missed_body text, OUT missed_link text)
 RETURNS record
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT left(x.who || CASE x.kind WHEN 'direct' THEN ' is calling' WHEN 'group' THEN ' is inviting you to a group call' WHEN 'huddle' THEN ' is inviting you to a huddle' ELSE ' is adding you to a call with ' || x.other END, 200),
    CASE WHEN x.kind = 'direct' THEN 'Tap to answer' ELSE 'Tap to join' END,
    x.href || CASE WHEN x.href LIKE '%?%' THEN '&' ELSE '?' END || 'call=' || p_invite, 'call-' || p_invite,
    left('Missed call from ' || x.who, 200), left(CASE x.kind WHEN 'direct' THEN 'Tap to open the chat' WHEN 'group' THEN 'Group call · Tap to open the chat' WHEN 'huddle' THEN 'Huddle · Tap to open the chat' ELSE 'On a call with ' || x.other || ' · Tap to open the chat' END, 300), x.href
  FROM (
    SELECT r.kind, app.comm_person_name(m.invited_by) AS who,
      CASE WHEN r.kind = 'conference' THEN coalesce(CASE WHEN m.side = 'agency' THEN (SELECT s.name FROM public.sub_accounts s WHERE s.id = r.sub_account_id)
        ELSE (SELECT app.comm_person_name(CASE WHEN c.direction = 'to_agency' THEN c.caller_user_id ELSE c.callee_user_id END) FROM public.comm_calls c WHERE c.id = r.call_id) END, 'a client') END AS other,
      CASE WHEN r.kind = 'direct' AND r.sub_account_id IS NOT NULL AND NOT app.comm_is_my_team(r.conversation_id) THEN '/s/' || r.sub_account_id || '/team-chat?dm=' || m.invited_by
        WHEN r.kind = 'direct' AND r.sub_account_id IS NOT NULL THEN '/s/' || r.sub_account_id || '/team-chat?tab=team&with=' || m.invited_by
        WHEN r.kind = 'direct' THEN '/agency/' || r.agency_id || '/chat?team=dm:' || m.invited_by
        WHEN m.side = 'agency' THEN '/agency/' || r.agency_id || '/chat?c=' || r.sub_account_id
        ELSE '/s/' || r.sub_account_id || '/team-chat' END AS href
    FROM public.comm_call_room_members m JOIN public.comm_call_rooms r ON r.id = m.room_id WHERE m.id = p_invite) x;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_room_host(p_call uuid, p_room uuid, OUT call_id uuid, OUT room_id uuid, OUT agency_id uuid, OUT sub_account_id uuid)
 RETURNS record
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
#variable_conflict use_column
DECLARE
  v_uid uuid := auth.uid();
  c record;
  r record;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p_call IS NOT NULL THEN
    SELECT x.* INTO c FROM public.comm_calls x WHERE x.id = p_call
      AND ((x.direction = 'to_agency' AND x.callee_user_id = v_uid) OR (x.direction = 'to_client' AND x.caller_user_id = v_uid)) FOR NO KEY UPDATE;
    IF NOT FOUND OR NOT app.comm_team_on(c.sub_account_id) THEN RAISE EXCEPTION 'only the agency''s team can add people to a call' USING ERRCODE = '42501'; END IF;
    IF c.status <> 'accepted' THEN RAISE EXCEPTION 'people can be added once the call is on' USING ERRCODE = '22023'; END IF;
    call_id := c.id; agency_id := c.agency_id; sub_account_id := c.sub_account_id;
    SELECT x.id INTO room_id FROM public.comm_call_rooms x WHERE x.call_id = c.id AND x.ended_at IS NULL;
  ELSE
    -- An internal workspace's call: anyone on it can add people from the workspace's team.
    SELECT x.* INTO r FROM public.comm_call_rooms x JOIN public.comm_call_room_members m ON m.room_id = x.id
      WHERE x.id = p_room AND x.kind IN ('direct', 'group', 'huddle') AND x.ended_at IS NULL AND m.user_id = v_uid AND m.state = 'joined'
        AND app.comm_workspace_on(x.sub_account_id) AND NOT app.comm_is_my_team(x.conversation_id);
    IF FOUND THEN
      IF r.kind = 'direct' AND (SELECT count(*) FROM public.comm_call_room_members m WHERE m.room_id = r.id AND m.state = 'joined') < 2 THEN
        RAISE EXCEPTION 'people can be added once the call is on' USING ERRCODE = '22023';
      END IF;
      room_id := r.id; agency_id := r.agency_id; sub_account_id := r.sub_account_id;
      RETURN;
    END IF;
    SELECT x.* INTO r FROM public.comm_call_rooms x JOIN public.comm_call_room_members m ON m.room_id = x.id
      WHERE x.id = p_room AND x.kind = 'conference' AND x.ended_at IS NULL AND m.user_id = v_uid AND m.state = 'joined' AND m.side = 'agency';
    IF NOT FOUND OR NOT app.comm_team_on(r.sub_account_id) THEN RAISE EXCEPTION 'only the agency''s team can add people to a call' USING ERRCODE = '42501'; END IF;
    call_id := r.call_id; room_id := r.id; agency_id := r.agency_id; sub_account_id := r.sub_account_id;
  END IF;
END; $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_room_invite(p_call uuid, p_room uuid, p_user uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  h record;
  v_room uuid;
  v_side text;
  v_have record;
  v_invite uuid := gen_random_uuid();
BEGIN
  SELECT * INTO h FROM app.comm_room_host(p_call, p_room);
  v_side := CASE WHEN app.comm_workspace(h.sub_account_id) THEN CASE WHEN app.comm_workspace_member(h.sub_account_id, p_user) THEN 'account' END
    WHEN app.comm_team_member_on(h.sub_account_id, p_user) THEN 'agency'
    WHEN EXISTS (SELECT 1 FROM public.memberships m WHERE m.sub_account_id = h.sub_account_id AND m.user_id = p_user AND m.status = 'active') THEN 'client' END;
  IF v_side IS NULL OR p_user = v_uid THEN RAISE EXCEPTION 'that person can''t be added to this call' USING ERRCODE = '22023'; END IF;
  v_room := h.room_id;
  IF v_room IS NULL THEN
    INSERT INTO public.comm_call_rooms (agency_id, sub_account_id, conversation_id, kind, call_id, started_by, joins)
    SELECT c.agency_id, c.sub_account_id, c.conversation_id, 'conference', c.id, v_uid, 2 FROM public.comm_calls c WHERE c.id = h.call_id RETURNING id INTO v_room;
    INSERT INTO public.comm_call_room_members (room_id, agency_id, sub_account_id, user_id, side, state, joined_at, join_seq)
    SELECT v_room, c.agency_id, c.sub_account_id, x.u, x.side, 'joined', now(), x.n FROM public.comm_calls c
    CROSS JOIN LATERAL (VALUES (c.caller_user_id, CASE WHEN c.direction = 'to_client' THEN 'agency' ELSE 'client' END, 1),
      (c.callee_user_id, CASE WHEN c.direction = 'to_client' THEN 'client' ELSE 'agency' END, 2)) AS x(u, side, n) WHERE c.id = h.call_id;
  ELSE
    PERFORM app.comm_room_expire(v_room);
  END IF;
  PERFORM 1 FROM public.comm_call_rooms r WHERE r.id = v_room AND r.ended_at IS NULL FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'this call has ended' USING ERRCODE = '22023'; END IF;
  SELECT m.id, m.state INTO v_have FROM public.comm_call_room_members m WHERE m.room_id = v_room AND m.user_id = p_user;
  IF v_have.state = 'joined' THEN RAISE EXCEPTION 'they''re already on this call' USING ERRCODE = '22023'; END IF;
  IF v_have.state = 'ringing' THEN RETURN jsonb_build_object('room', v_room, 'invite', v_have.id); END IF;
  IF (SELECT count(*) FROM public.comm_call_room_members m WHERE m.room_id = v_room AND m.state IN ('joined', 'ringing')) >= 6 THEN
    RAISE EXCEPTION 'a call can have up to 6 people' USING ERRCODE = '22023';
  END IF;
  PERFORM app.comm_call_expire(p_user);
  IF app.comm_person_on_call(p_user) THEN RAISE EXCEPTION 'they''re on another call right now' USING ERRCODE = 'P0001', HINT = 'unavailable'; END IF;
  -- A 1:1 call on an internal workspace becomes a group call (and leaves the two's direct messages).
  UPDATE public.comm_call_rooms r SET kind = 'group', conversation_id = app.comm_client_conversation(h.sub_account_id) WHERE r.id = v_room AND r.kind = 'direct';
  -- A new id for each ring: an old notification can't answer or decline a later one.
  INSERT INTO public.comm_call_room_members (id, room_id, agency_id, sub_account_id, user_id, side, state, invited_by, invited_at)
  VALUES (v_invite, v_room, h.agency_id, h.sub_account_id, p_user, v_side, 'ringing', v_uid, now())
  ON CONFLICT (room_id, user_id) DO UPDATE SET id = EXCLUDED.id, state = 'ringing', side = EXCLUDED.side, invited_by = EXCLUDED.invited_by, invited_at = now(),
    alerted_at = NULL, joined_at = NULL, left_at = NULL, session = NULL, last_seen_at = NULL;
  PERFORM app.comm_room_ping(v_room);
  RETURN jsonb_build_object('room', v_room, 'invite', v_invite);
END; $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_room_invitees(p_call uuid, p_room uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  h record;
BEGIN
  SELECT * INTO h FROM app.comm_room_host(p_call, p_room);
  IF app.comm_workspace(h.sub_account_id) AND h.call_id IS NULL THEN
    RETURN coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', p.user_id, 'name', app.comm_person_name(p.user_id), 'side', 'account', 'busy', app.comm_person_on_call(p.user_id),
        'online', coalesce((SELECT pz.last_seen_at > now() - interval '90 seconds' FROM public.comm_presence pz WHERE pz.user_id = p.user_id), false))
        ORDER BY lower(app.comm_person_name(p.user_id)))
      FROM public.memberships p WHERE p.sub_account_id = h.sub_account_id AND p.status = 'active' AND p.user_id <> auth.uid()
        AND NOT EXISTS (SELECT 1 FROM public.comm_call_room_members m WHERE m.room_id = h.room_id AND m.user_id = p.user_id AND m.state = 'joined')), '[]'::jsonb);
  END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object('id', x.user_id, 'name', app.comm_person_name(x.user_id), 'side', x.side, 'busy', app.comm_person_on_call(x.user_id),
      'online', coalesce((SELECT pz.last_seen_at > now() - interval '90 seconds' FROM public.comm_presence pz WHERE pz.user_id = x.user_id), false))
      ORDER BY x.side, lower(app.comm_person_name(x.user_id)))
    FROM (
      SELECT p.user_id, CASE WHEN app.comm_team_member_on(h.sub_account_id, p.user_id) THEN 'agency' ELSE 'client' END AS side
      FROM (SELECT DISTINCT m.user_id FROM public.memberships m WHERE m.agency_id = h.agency_id AND m.status = 'active' AND (m.sub_account_id IS NULL OR m.sub_account_id = h.sub_account_id)) p
      WHERE p.user_id <> auth.uid()
        AND NOT EXISTS (SELECT 1 FROM public.comm_calls c WHERE c.id = h.call_id AND c.status = 'accepted' AND p.user_id IN (c.caller_user_id, c.callee_user_id))
        AND NOT EXISTS (SELECT 1 FROM public.comm_call_room_members m WHERE m.room_id = h.room_id AND m.user_id = p.user_id AND m.state = 'joined')) x), '[]'::jsonb);
END; $function$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.comm_workspace(uuid), app.comm_workspace_member(uuid, uuid), app.comm_workspace_on(uuid), app.comm_workspace_role(uuid, uuid),
  app.comm_workspace_team(uuid), app.comm_workspace_call(uuid, uuid[], uuid), app.comm_workspace_calls(uuid, integer) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.comm_workspace(uuid), app.comm_workspace_on(uuid), app.comm_workspace_team(uuid),
  app.comm_workspace_call(uuid, uuid[], uuid), app.comm_workspace_calls(uuid, integer) TO authenticated;
