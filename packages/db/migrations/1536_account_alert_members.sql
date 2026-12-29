-- A client account's alerts go only to the people on that account (docs/PUSH.md "Who gets an account's alerts"). Before,
-- agency-wide access was enough for many of them, so the agency's owners and admins heard about every client.
-- On the account: an active membership on that very account (its own team, or agency staff assigned to it). Contacts'
-- messages are narrower: the account's own team only (sub_account_members).
-- Someone named by a person still hears: an @mention, a form's or an automation's picked people, whoever a booking is assigned to.
-- The agency's own alerts are unchanged: Client Hub, tickets, onboarding forms, domains, AI budgets.
-- Every function is as it was apart from who it picks.

-- Contacts' messages (1531): also not the lead's owner or assignee when they aren't on the team (someone who adds a
-- contact owns it). The trigger and app.conversation_push_claim both ask this function.
CREATE OR REPLACE FUNCTION app.conversation_alert_recipients(p_conversation uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT DISTINCT m.user_id
  FROM public.conversations cv
  JOIN public.sub_accounts s ON s.id = cv.sub_account_id AND s.status = 'active' AND s.deleted_at IS NULL
  JOIN public.agencies ag ON ag.id = s.agency_id AND ag.deleted_at IS NULL AND (ag.billing_paused_at IS NULL OR ag.billing_paused_at > now())
  CROSS JOIN LATERAL (SELECT array_append(coalesce(app.contact_users(cv.contact_id), '{}'::uuid[]), cv.assigned_user_id) AS ids) assigned
  JOIN public.memberships m ON m.agency_id = s.agency_id AND m.status = 'active' AND (m.sub_account_id IS NULL OR m.sub_account_id = s.id)
  JOIN public.roles r ON r.id = m.role_id
  WHERE cv.id = p_conversation
    AND (m.user_id = ANY (assigned.ids) OR (m.sub_account_id = s.id AND r.key = 'sub_owner' AND m.data_scope = 'all'))
    -- On this very account's team: agency-wide access, or an agency role here, isn't enough.
    AND EXISTS (SELECT 1 FROM public.sub_account_members sm WHERE sm.sub_account_id = s.id AND sm.user_id = m.user_id)
    -- The client's own people: not while the account is paused, or locked for onboarding.
    AND (m.sub_account_id IS NULL OR (coalesce(s.billing_paused_at > now(), true)
      AND NOT (s.onboarding_lock = 'locked' AND s.kind = 'client' AND s.management = 'managed')))
    AND app.key_features_enabled(s.id, 'conversations.view', 'conversations')
    AND app.membership_grants(m.id, 'conversations.view')
    AND NOT app.client_hidden_from(s.id, m.user_id);
$$;
--> statement-breakpoint

-- A WhatsApp (QR) number that stopped working: its owner and the people who can fix it, on the account.
CREATE OR REPLACE FUNCTION app.notify_whatsapp_qr(p_sub_account_id uuid, p_owner uuid, p_address text, p_reason text) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  s record;
  v_owner_name text;
  v_what text;
  v_n int;
BEGIN
  SELECT x.id, x.agency_id, x.name INTO s FROM public.sub_accounts x WHERE x.id = p_sub_account_id AND x.status = 'active';
  IF NOT FOUND THEN RETURN 0; END IF;
  SELECT coalesce(nullif(p.full_name, ''), p.email) INTO v_owner_name FROM public.profiles p WHERE p.id = p_owner;
  v_what := CASE WHEN v_owner_name IS NULL THEN 'The shared WhatsApp (QR) number ' ELSE v_owner_name || '''s WhatsApp (QR) number ' END
    || coalesce(nullif(p_address, ''), '') || ' in ' || s.name
    || CASE p_reason WHEN 'removed' THEN ' was unlinked and removed from the app'
                     WHEN 'logged_out' THEN ' was unlinked from the phone'
                     ELSE ' has been disconnected for a while' END;
  INSERT INTO public.team_notifications (agency_id, sub_account_id, user_id, kind, title, body, link)
  SELECT s.agency_id, s.id, u.id, 'whatsapp_qr_unlinked',
    left('WhatsApp number ' || CASE WHEN p_reason = 'down' THEN 'disconnected' ELSE 'unlinked' END
      || CASE WHEN coalesce(p_address, '') ~ '\d' THEN ': ' || p_address ELSE '' END, 200),
    left(v_what || '. Until it''s linked again, its messages go from the account''s default number (when that one is linked). '
      || 'Open Conversations → Channels and scan the QR code to reconnect it.', 2000),
    '/s/' || s.id || '/conversations/channels'
  FROM (
    SELECT m.user_id AS id FROM public.memberships m WHERE m.user_id = p_owner AND m.sub_account_id = s.id AND m.status = 'active'
    UNION
    SELECT m.user_id FROM public.memberships m
    WHERE m.agency_id = s.agency_id AND m.status = 'active' AND m.sub_account_id = s.id
      AND app.membership_grants(m.id, 'settings.edit')
  ) u
  WHERE u.id IS DISTINCT FROM auth.uid();
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END; $$;
--> statement-breakpoint

-- Social posts: approvals, decisions and failures. No fallback to the agency's approvers; a post made by someone who isn't
-- on the account tells the account's own publishers.
CREATE OR REPLACE FUNCTION app.notify_social(p_post_id uuid, p_kind text, p_title text, p_body text) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  p public.social_posts;
  v_users uuid[];
  v_n int;
BEGIN
  SELECT * INTO p FROM public.social_posts WHERE id = p_post_id;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = p.sub_account_id AND s.status = 'active') THEN RETURN 0; END IF;
  IF p_kind = 'social_approval_requested' THEN
    SELECT array_agg(DISTINCT m.user_id) INTO v_users FROM public.memberships m
    WHERE m.agency_id = p.agency_id AND m.status = 'active' AND m.sub_account_id = p.sub_account_id AND app.membership_grants(m.id, 'social.approve');
  ELSIF EXISTS (SELECT 1 FROM public.memberships m WHERE m.user_id = p.created_by AND m.sub_account_id = p.sub_account_id AND m.status = 'active') THEN
    v_users := ARRAY[p.created_by];
  ELSE
    SELECT array_agg(DISTINCT m.user_id) INTO v_users FROM public.memberships m
    WHERE m.agency_id = p.agency_id AND m.status = 'active' AND m.sub_account_id = p.sub_account_id
      AND app.membership_grants(m.id, 'social.publish');
  END IF;
  INSERT INTO public.team_notifications (agency_id, sub_account_id, user_id, kind, title, body, link)
  SELECT p.agency_id, p.sub_account_id, u, p_kind, left(p_title, 200), left(p_body, 2000), '/s/' || p.sub_account_id || '/social/' || p.id
  FROM unnest(coalesce(v_users, '{}'::uuid[])) u
  WHERE u IS DISTINCT FROM auth.uid();
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END; $$;
--> statement-breakpoint

-- Assignments handed in: the account's reviewers, no fallback to the agency's.
CREATE OR REPLACE FUNCTION app.assignment_activity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_contact uuid;
  v_course uuid;
  v_course_title text;
  v_lesson_title text;
  v_name text;
  v_type text;
  v_result text;
  v_users uuid[];
  v_link text;
  r record;
BEGIN
  IF NEW.status = 'submitted' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'submitted') THEN
    v_type := 'assignment_submitted';
  ELSIF TG_OP = 'UPDATE' AND NEW.status IN ('approved', 'changes') AND OLD.status = 'submitted' THEN
    v_type := 'assignment_reviewed';
    v_result := NEW.status;
  ELSE
    RETURN NULL;
  END IF;

  SELECT e.contact_id, e.course_id, co.title, nullif(trim(concat_ws(' ', c.first_name, c.last_name)), '')
  INTO v_contact, v_course, v_course_title, v_name
  FROM public.course_enrollments e
  JOIN public.contacts c ON c.id = e.contact_id
  JOIN public.courses co ON co.id = e.course_id
  WHERE e.id = NEW.enrollment_id AND e.source <> 'team' AND c.team_user_id IS NULL;
  IF v_contact IS NULL THEN
    RETURN NULL;
  END IF;

  IF v_type = 'assignment_submitted' AND EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = NEW.sub_account_id AND s.status = 'active') THEN
    SELECT l.title INTO v_lesson_title FROM public.course_lessons l WHERE l.id = NEW.lesson_id;
    v_link := '/s/' || NEW.sub_account_id || '/learning/courses/' || v_course || '?tab=assignments';
    SELECT array_agg(DISTINCT m.user_id) INTO v_users FROM public.memberships m
    WHERE m.agency_id = NEW.agency_id AND m.status = 'active' AND m.sub_account_id = NEW.sub_account_id
      AND app.membership_grants(m.id, 'courses.edit');
    INSERT INTO public.team_notifications (agency_id, sub_account_id, user_id, kind, title, body, link)
    SELECT NEW.agency_id, NEW.sub_account_id, u, 'assignment_submitted',
      left(coalesce(v_name, 'A student') || ' handed in an assignment', 200),
      left('"' || coalesce(v_lesson_title, 'A lesson') || '" in ' || coalesce(v_course_title, 'a course') || ' is waiting for review.', 2000),
      v_link
    FROM unnest(coalesce(v_users, '{}'::uuid[])) u
    WHERE NOT EXISTS (
      SELECT 1 FROM public.team_notifications n
      WHERE n.user_id = u AND n.sub_account_id = NEW.sub_account_id AND n.kind = 'assignment_submitted' AND n.link = v_link AND n.read_at IS NULL);
  END IF;

  FOR r IN
    SELECT wf.id, wf.agency_id FROM public.workflows wf
    WHERE wf.sub_account_id = NEW.sub_account_id AND wf.status = 'active' AND wf.trigger ->> 'type' = v_type
      AND coalesce(wf.trigger ->> 'courseId', '') IN ('', v_course::text)
      AND (v_type = 'assignment_submitted' OR coalesce(wf.trigger ->> 'result', '') IN ('', v_result))
  LOOP
    WITH ins AS (
      INSERT INTO public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id, context)
      VALUES (r.agency_id, NEW.sub_account_id, r.id, v_contact,
        jsonb_build_object('submissionId', NEW.id, 'lessonId', NEW.lesson_id, 'courseId', v_course))
      ON CONFLICT (workflow_id, contact_id) WHERE status = 'active' DO NOTHING
      RETURNING id
    )
    INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, kind, detail)
    SELECT r.agency_id, NEW.sub_account_id, r.id, ins.id, v_contact, 'enrolled', v_type FROM ins;
  END LOOP;
  RETURN NULL;
END;
$$;
--> statement-breakpoint

-- Community rewards that tell the team.
CREATE OR REPLACE FUNCTION app.member_reward_effects() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; v_name text;
BEGIN
  SELECT * INTO r FROM public.community_point_rewards x WHERE x.id = NEW.reward_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF r.reward_type = 'badge' AND r.badge_id IS NOT NULL THEN
    INSERT INTO public.community_member_badges (agency_id, sub_account_id, badge_id, contact_id, portal_id, automatic, awarded_by)
    VALUES (r.agency_id, r.sub_account_id, r.badge_id, NEW.contact_id, r.portal_id, NEW.grant_source <> 'manual', NEW.granted_by)
    ON CONFLICT DO NOTHING;
  ELSIF r.reward_type = 'notify_team' AND NEW.grant_source = 'auto' THEN
    SELECT coalesce(nullif(trim(concat_ws(' ', c.first_name, c.last_name)), ''), c.email, 'A member') INTO v_name
    FROM public.contacts c WHERE c.id = NEW.contact_id;
    INSERT INTO public.team_notifications (agency_id, sub_account_id, user_id, kind, title, body, link)
    SELECT DISTINCT ON (m.user_id) r.agency_id, r.sub_account_id, m.user_id, 'community_reward',
      left(coalesce(v_name, 'A member') || ' reached ' || r.name, 200),
      left(coalesce(nullif(trim(r.team_message), ''), 'They reached ' || r.min_points || ' points in the community.'), 1000),
      '/s/' || r.sub_account_id || '/learning/rewards?tab=earned'
    FROM public.memberships m
    WHERE m.agency_id = r.agency_id AND m.status = 'active' AND m.sub_account_id = r.sub_account_id
      AND app.membership_grants(m.id, 'community.moderate');
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint

-- Comments on your doc or sheet, and replies in a thread you're in. An @mention still reaches whoever was named.
CREATE OR REPLACE FUNCTION app.notify_doc_comment(p_comment_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  c public.doc_comments;
  r public.doc_comments;
  d public.docs;
  v_by text;
  v_link text;
  v_text text;
  v_n int := 0;
  v_m int;
BEGIN
  SELECT * INTO c FROM public.doc_comments WHERE id = p_comment_id;
  IF NOT FOUND OR c.created_by IS NULL OR c.created_by IS DISTINCT FROM auth.uid()
     OR c.updated_at < now() - interval '10 minutes' OR NOT (app.can(c.sub_account_id, 'docs.view') OR app.platform_sub_access(c.sub_account_id)) THEN
    RETURN 0;
  END IF;
  SELECT * INTO d FROM public.docs WHERE id = c.doc_id;
  IF c.parent_id IS NULL THEN r := c; ELSE SELECT * INTO r FROM public.doc_comments WHERE id = c.parent_id; END IF;
  v_link := '/s/' || c.sub_account_id || '/docs/' || c.doc_id || '?comment=' || r.id || '#comment-' || c.id;
  SELECT coalesce(nullif(p.full_name, ''), p.email, 'A teammate') INTO v_by FROM public.profiles p WHERE p.id = auth.uid();
  v_by := coalesce(v_by, 'A teammate');
  v_text := left('On "' || left(d.title, 120) || '": "' || left(c.body, 300) || CASE WHEN char_length(c.body) > 300 THEN '…' ELSE '' END || '"', 2000);

  INSERT INTO public.team_notifications (agency_id, sub_account_id, user_id, kind, title, body, link)
  SELECT c.agency_id, c.sub_account_id, x.u, 'doc_mention', left(v_by || ' mentioned you in a comment', 200), v_text, v_link
  FROM (SELECT DISTINCT u FROM unnest(c.mentions) WITH ORDINALITY t(u, i) WHERE i <= 20 AND u IS NOT NULL) x
  WHERE x.u IS DISTINCT FROM auth.uid()
    AND NOT EXISTS (SELECT 1 FROM public.team_notifications n WHERE n.user_id = x.u AND n.sub_account_id = c.sub_account_id AND n.kind = 'doc_mention' AND n.link = v_link)
    AND EXISTS (
      SELECT 1 FROM public.memberships mm
      WHERE mm.user_id = x.u AND mm.agency_id = c.agency_id AND mm.status = 'active'
        AND (mm.sub_account_id IS NULL OR mm.sub_account_id = c.sub_account_id)
        AND app.membership_grants(mm.id, 'docs.view'));
  GET DIAGNOSTICS v_m = ROW_COUNT;
  v_n := v_m;

  IF c.edited_at IS NULL THEN
    INSERT INTO public.team_notifications (agency_id, sub_account_id, user_id, kind, title, body, link)
    SELECT c.agency_id, c.sub_account_id, x.u, 'doc_comment',
      left(v_by || CASE WHEN c.parent_id IS NULL THEN ' commented on "' ELSE ' replied to a comment on "' END || left(d.title, 120) || '"', 200), v_text, v_link
    FROM (
      SELECT d.created_by AS u WHERE c.parent_id IS NULL
      UNION SELECT r.created_by WHERE c.parent_id IS NOT NULL
      UNION SELECT o.created_by FROM public.doc_comments o WHERE c.parent_id IS NOT NULL AND o.parent_id = r.id
    ) x
    WHERE x.u IS NOT NULL AND x.u IS DISTINCT FROM auth.uid() AND NOT (x.u = ANY (c.mentions))
      AND NOT EXISTS (SELECT 1 FROM public.team_notifications n WHERE n.user_id = x.u AND n.sub_account_id = c.sub_account_id AND n.kind = 'doc_comment' AND n.link = v_link)
      AND EXISTS (
        SELECT 1 FROM public.memberships mm
        WHERE mm.user_id = x.u AND mm.agency_id = c.agency_id AND mm.status = 'active'
          AND mm.sub_account_id = c.sub_account_id
          AND app.membership_grants(mm.id, 'docs.view'));
    GET DIAGNOSTICS v_m = ROW_COUNT;
    v_n := v_n + v_m;
  END IF;
  RETURN v_n;
END $function$;
--> statement-breakpoint

-- The same for sheets. An @mention still reaches whoever was named.
CREATE OR REPLACE FUNCTION app.notify_sheet_comment(p_comment_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  c public.sheet_comments;
  r public.sheet_comments;
  s public.sheets;
  v_by text;
  v_link text;
  v_text text;
  v_n int := 0;
  v_m int;
BEGIN
  SELECT * INTO c FROM public.sheet_comments WHERE id = p_comment_id;
  IF NOT FOUND OR c.created_by IS NULL OR c.created_by IS DISTINCT FROM auth.uid()
     OR c.updated_at < now() - interval '10 minutes' OR NOT (app.can(c.sub_account_id, 'docs.view') OR app.platform_sub_access(c.sub_account_id)) THEN
    RETURN 0;
  END IF;
  SELECT * INTO s FROM public.sheets WHERE id = c.sheet_id;
  IF c.parent_id IS NULL THEN r := c; ELSE SELECT * INTO r FROM public.sheet_comments WHERE id = c.parent_id; END IF;
  v_link := '/s/' || c.sub_account_id || '/sheets/' || c.sheet_id || '?comment=' || r.id || '#comment-' || c.id;
  SELECT coalesce(nullif(p.full_name, ''), p.email, 'A teammate') INTO v_by FROM public.profiles p WHERE p.id = auth.uid();
  v_by := coalesce(v_by, 'A teammate');
  v_text := left('On "' || left(s.title, 120) || '" (' || coalesce(r.cell, '') || '): "' || left(c.body, 300) || CASE WHEN char_length(c.body) > 300 THEN '…' ELSE '' END || '"', 2000);

  INSERT INTO public.team_notifications (agency_id, sub_account_id, user_id, kind, title, body, link)
  SELECT c.agency_id, c.sub_account_id, x.u, 'doc_mention', left(v_by || ' mentioned you in a comment', 200), v_text, v_link
  FROM (SELECT DISTINCT u FROM unnest(c.mentions) WITH ORDINALITY t(u, i) WHERE i <= 20 AND u IS NOT NULL) x
  WHERE x.u IS DISTINCT FROM auth.uid()
    AND NOT EXISTS (SELECT 1 FROM public.team_notifications n WHERE n.user_id = x.u AND n.sub_account_id = c.sub_account_id AND n.kind = 'doc_mention' AND n.link = v_link)
    AND EXISTS (
      SELECT 1 FROM public.memberships mm
      WHERE mm.user_id = x.u AND mm.agency_id = c.agency_id AND mm.status = 'active'
        AND (mm.sub_account_id IS NULL OR mm.sub_account_id = c.sub_account_id)
        AND app.membership_grants(mm.id, 'docs.view'));
  GET DIAGNOSTICS v_m = ROW_COUNT;
  v_n := v_m;

  IF c.edited_at IS NULL THEN
    INSERT INTO public.team_notifications (agency_id, sub_account_id, user_id, kind, title, body, link)
    SELECT c.agency_id, c.sub_account_id, x.u, 'doc_comment',
      left(v_by || CASE WHEN c.parent_id IS NULL THEN ' commented on "' ELSE ' replied to a comment on "' END || left(s.title, 120) || '"', 200), v_text, v_link
    FROM (
      SELECT s.created_by AS u WHERE c.parent_id IS NULL
      UNION SELECT r.created_by WHERE c.parent_id IS NOT NULL
      UNION SELECT o.created_by FROM public.sheet_comments o WHERE c.parent_id IS NOT NULL AND o.parent_id = r.id
    ) x
    WHERE x.u IS NOT NULL AND x.u IS DISTINCT FROM auth.uid() AND NOT (x.u = ANY (c.mentions))
      AND NOT EXISTS (SELECT 1 FROM public.team_notifications n WHERE n.user_id = x.u AND n.sub_account_id = c.sub_account_id AND n.kind = 'doc_comment' AND n.link = v_link)
      AND EXISTS (
        SELECT 1 FROM public.memberships mm
        WHERE mm.user_id = x.u AND mm.agency_id = c.agency_id AND mm.status = 'active'
          AND mm.sub_account_id = c.sub_account_id
          AND app.membership_grants(mm.id, 'docs.view'));
    GET DIAGNOSTICS v_m = ROW_COUNT;
    v_n := v_n + v_m;
  END IF;
  RETURN v_n;
END $function$;
--> statement-breakpoint

-- Automations' "Notify team" (email and WhatsApp): "The account's admins" no longer adds the agency's owners, and "The
-- contact's owner" and a calendar's host only when they're on the account. People picked by name, and whoever a booking
-- is assigned to, are as before.
CREATE OR REPLACE FUNCTION app.workflow_notify_people(p_id uuid, p_kinds text[], p_user_ids uuid[])
RETURNS TABLE (user_id uuid, email text, name text, reason text, phone text, time_zone text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e record;
  v_host uuid;
BEGIN
  SELECT en.contact_id, en.sub_account_id, en.agency_id INTO e FROM public.workflow_enrollments en WHERE en.id = p_id;
  IF NOT FOUND THEN RETURN; END IF;
  IF 'host' = ANY (p_kinds) THEN v_host := app.workflow_closer(p_id); END IF;
  -- A calendar's host is whoever made it unless someone changes it, so off the account only a booking given to them counts.
  IF v_host IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.memberships mh WHERE mh.user_id = v_host AND mh.sub_account_id = e.sub_account_id AND mh.status = 'active')
     AND NOT EXISTS (SELECT 1 FROM public.appointments a WHERE a.sub_account_id = e.sub_account_id AND a.contact_id = e.contact_id AND a.assigned_user_id = v_host) THEN
    v_host := NULL;
  END IF;
  RETURN QUERY
  WITH picked AS (
    SELECT x.uid, x.why, x.ord FROM (
      SELECT m.user_id AS uid, 'admin'::text AS why, 1 AS ord FROM public.sub_account_members m
      WHERE 'admins' = ANY (p_kinds) AND m.sub_account_id = e.sub_account_id AND m.role = 'admin'
      UNION ALL
      SELECT v_host, 'host', 2 WHERE v_host IS NOT NULL
      UNION ALL
      SELECT c.owner_user_id, 'owner', 3 FROM public.contacts c
      WHERE 'owner' = ANY (p_kinds) AND c.id = e.contact_id 
        AND EXISTS (SELECT 1 FROM public.memberships mo WHERE mo.user_id = c.owner_user_id AND mo.sub_account_id = e.sub_account_id AND mo.status = 'active')
      UNION ALL
      SELECT u, 'member', 4 FROM unnest(coalesce(p_user_ids, '{}'::uuid[])) u
      WHERE 'members' = ANY (p_kinds) AND EXISTS (
        SELECT 1 FROM public.memberships ms WHERE ms.user_id = u AND ms.agency_id = e.agency_id AND ms.status = 'active'
          AND (ms.sub_account_id = e.sub_account_id OR ms.sub_account_id IS NULL))
    ) x),
  one AS (SELECT DISTINCT ON (p.uid) p.uid, p.why, p.ord FROM picked p ORDER BY p.uid, p.ord)
  SELECT o.uid, nullif(btrim(pr.email), ''), coalesce(nullif(btrim(pr.full_name), ''), pr.email, 'Team member'), o.why,
    nullif(btrim(up.prefs ->> 'phone'), ''), nullif(btrim(up.prefs ->> 'timeZone'), '')
  FROM one o JOIN public.profiles pr ON pr.id = o.uid
  LEFT JOIN public.user_preferences up ON up.user_id = o.uid
  ORDER BY o.ord, 3
  LIMIT 30;
END; $$;
--> statement-breakpoint

-- Its older form.
CREATE OR REPLACE FUNCTION app.workflow_team_emails(p_id uuid) RETURNS TABLE (email text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT DISTINCT p.email FROM public.workflow_enrollments e
  JOIN public.profiles p ON p.id IN (
    SELECT m.user_id FROM public.sub_account_members m WHERE m.sub_account_id = e.sub_account_id AND m.role = 'admin')
  WHERE e.id = p_id AND p.email IS NOT NULL
  LIMIT 20;
$$;
