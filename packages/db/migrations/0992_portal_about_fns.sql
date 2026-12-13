-- The portal's public About page (docs/COURSES.md "About page"; Courses & Community Phase 6a). With Branding → About page
-- on, a signed-out visitor to the portal sees the account's cover, logo, About text, member count and what's inside
-- (published courses with their prices, published groups, upcoming events), and can join the main community by its
-- "Who can join": closed (sign in only), open (name and email: they become a member and get a sign-in link) or request
-- (they answer up to 3 questions; the team approves on the main community's Members tab, as for groups). Every function
-- here is for the server (app_service), called before the signed student session; nothing is granted to anon.
-- Additive: a new table (0991) with its policy and audit trigger, and new functions.

ALTER TABLE public.portal_about_stats ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.portal_about_stats FROM anon, authenticated;--> statement-breakpoint
CREATE POLICY portal_about_stats_select ON public.portal_about_stats FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'courses') OR app.has_module(sub_account_id, 'community'));--> statement-breakpoint
-- Counters change on every visit: only new and removed rows are audited (like portal_visits).
CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.portal_about_stats FOR EACH ROW EXECUTE FUNCTION app.audit_row();--> statement-breakpoint

-- Adds to today's row (the account's clock) for the About page: 'visit', 'join' or 'request'.
CREATE FUNCTION app.portal_about_count(p_sub_account_id uuid, p_kind text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid; v_tz text; v_day date;
BEGIN
  SELECT s.agency_id, s.timezone INTO v_agency, v_tz FROM public.sub_accounts s WHERE s.id = p_sub_account_id AND s.deleted_at IS NULL;
  IF v_agency IS NULL OR p_kind NOT IN ('visit', 'join', 'request') THEN
    RETURN;
  END IF;
  BEGIN
    v_day := (now() AT TIME ZONE coalesce(v_tz, 'UTC'))::date;
  EXCEPTION WHEN invalid_parameter_value THEN
    v_day := (now() AT TIME ZONE 'UTC')::date;
  END;
  INSERT INTO public.portal_about_stats AS a (agency_id, sub_account_id, day, visits, joins, requests)
  VALUES (v_agency, p_sub_account_id, v_day, (p_kind = 'visit')::int, (p_kind = 'join')::int, (p_kind = 'request')::int)
  ON CONFLICT (sub_account_id, day) DO UPDATE
    SET visits = a.visits + (p_kind = 'visit')::int, joins = a.joins + (p_kind = 'join')::int, requests = a.requests + (p_kind = 'request')::int;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.portal_about_count(uuid, text) FROM public, anon, authenticated;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.portal_about_count(uuid, text) TO app_service;--> statement-breakpoint

-- What the About page shows, or NULL when it's off. Only published things, and only what a visitor may see: no event
-- links or places, no member names. The member count leaves out the team (app.portal_members has no team access).
CREATE FUNCTION app.portal_about(p_sub_account_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE ps public.portal_settings; g public.communities;
BEGIN
  SELECT * INTO ps FROM public.portal_settings WHERE sub_account_id = p_sub_account_id;
  IF NOT FOUND OR NOT ps.about_page OR NOT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = p_sub_account_id AND s.deleted_at IS NULL) THEN
    RETURN NULL;
  END IF;
  SELECT * INTO g FROM public.communities WHERE sub_account_id = p_sub_account_id AND kind = 'general';
  RETURN jsonb_build_object(
    'text', nullif(btrim(ps.about_text), ''),
    'members', (SELECT count(*) FROM app.portal_members(p_sub_account_id) pm
                JOIN public.contacts c ON c.id = pm.contact_id AND c.team_user_id IS NULL),
    'join_mode', CASE WHEN g.status = 'published' THEN g.join_mode ELSE 'closed' END,
    'questions', CASE WHEN g.status = 'published' AND g.join_mode = 'request' THEN to_jsonb(g.join_questions) ELSE '[]'::jsonb END,
    'courses', coalesce((SELECT jsonb_agg(jsonb_build_object('id', co.id, 'title', co.title, 'description', left(co.description, 300),
        'cover_url', co.cover_image_url, 'lessons', (SELECT count(*) FROM public.course_lessons l WHERE l.course_id = co.id),
        'offers', app.access_offers(p_sub_account_id, co.id, NULL)) ORDER BY co.created_at)
      FROM public.courses co WHERE co.sub_account_id = p_sub_account_id AND co.status = 'published'), '[]'::jsonb),
    'groups', coalesce((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'description', left(x.description, 300),
        'icon_url', x.icon_url, 'cover_url', x.cover_image_url) ORDER BY x.position, x.created_at)
      FROM public.communities x WHERE x.sub_account_id = p_sub_account_id AND x.kind = 'group' AND x.status = 'published'
        AND (x.course_id IS NULL OR EXISTS (SELECT 1 FROM public.courses gc WHERE gc.id = x.course_id AND gc.status = 'published'))), '[]'::jsonb),
    'events', coalesce((SELECT jsonb_agg(jsonb_build_object('title', e.title, 'starts_at', e.starts_at, 'duration_minutes', e.duration_minutes) ORDER BY e.starts_at)
      FROM (SELECT e.* FROM public.community_events e JOIN public.communities x ON x.id = e.community_id AND x.status = 'published'
            WHERE e.sub_account_id = p_sub_account_id AND e.starts_at > now() ORDER BY e.starts_at LIMIT 5) e), '[]'::jsonb));
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.portal_about(uuid) FROM public, anon, authenticated;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.portal_about(uuid) TO app_service;--> statement-breakpoint

-- A visitor joins the main community from the About page. Returns
--   'joined'    (open: they're a member now; the server emails a sign-in link),
--   'member'    (they already have access: the server emails a sign-in link),
--   'requested' (request: their answers wait for the team), 'pending' (they already asked),
--   'closed'    (joining is closed, the About page is off, or they were blocked: the visitor sees the same message).
-- The contact is found by email, or added (source "Community: About page"); an existing contact's details are never
-- changed by a visitor.
CREATE FUNCTION app.portal_join(p_sub_account_id uuid, p_first_name text, p_last_name text, p_email text, p_answers text[]) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  g public.communities;
  v_email text := nullif(lower(btrim(p_email)), '');
  v_contact uuid;
  v_status text;
  v_answers text[] := '{}';
  i int;
BEGIN
  IF v_email IS NULL OR v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' OR length(v_email) > 254 THEN
    RAISE EXCEPTION 'enter a valid email' USING ERRCODE = '22023';
  END IF;
  SELECT cm.* INTO g FROM public.communities cm JOIN public.portal_settings ps ON ps.sub_account_id = cm.sub_account_id AND ps.about_page
  WHERE cm.sub_account_id = p_sub_account_id AND cm.kind = 'general' AND cm.status = 'published' AND cm.join_mode <> 'closed';
  IF NOT FOUND THEN
    RETURN 'closed';
  END IF;
  IF g.join_mode = 'request' THEN
    FOR i IN 1 .. cardinality(g.join_questions) LOOP
      IF coalesce(cardinality(p_answers), 0) < i OR length(btrim(coalesce(p_answers[i], ''))) = 0 OR length(p_answers[i]) > 1000 THEN
        RAISE EXCEPTION 'answer every question' USING ERRCODE = '22023';
      END IF;
      v_answers := v_answers || btrim(p_answers[i]);
    END LOOP;
  END IF;

  v_contact := app.match_contact(p_sub_account_id, v_email, NULL);
  IF v_contact IS NULL THEN
    INSERT INTO public.contacts (agency_id, sub_account_id, first_name, last_name, email, source)
    VALUES (g.agency_id, p_sub_account_id, left(nullif(btrim(p_first_name), ''), 100), left(nullif(btrim(p_last_name), ''), 100), v_email, 'Community: About page')
    RETURNING id INTO v_contact;
  END IF;
  IF EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = v_contact AND (c.portal_blocked_at IS NOT NULL OR c.team_user_id IS NOT NULL)) THEN
    RETURN 'closed';
  END IF;
  IF app.student_has_access(p_sub_account_id, v_contact) THEN
    RETURN 'member';
  END IF;
  SELECT status INTO v_status FROM public.community_members WHERE community_id = g.id AND contact_id = v_contact;
  IF v_status = 'removed' THEN
    RETURN 'closed';
  END IF;

  IF g.join_mode = 'open' THEN
    INSERT INTO public.community_members (agency_id, sub_account_id, community_id, contact_id, source)
    VALUES (g.agency_id, p_sub_account_id, g.id, v_contact, 'join')
    ON CONFLICT (community_id, contact_id) DO UPDATE SET status = 'active' WHERE public.community_members.status <> 'removed';
    PERFORM app.portal_about_count(p_sub_account_id, 'join');
    RETURN 'joined';
  END IF;
  IF EXISTS (SELECT 1 FROM public.community_join_requests WHERE community_id = g.id AND contact_id = v_contact) THEN
    RETURN 'pending';
  END IF;
  INSERT INTO public.community_join_requests (agency_id, sub_account_id, community_id, contact_id, questions, answers)
  VALUES (g.agency_id, p_sub_account_id, g.id, v_contact, g.join_questions, v_answers)
  ON CONFLICT (community_id, contact_id) DO NOTHING;
  PERFORM app.portal_about_count(p_sub_account_id, 'request');
  RETURN 'requested';
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.portal_join(uuid, text, text, text, text[]) FROM public, anon, authenticated;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.portal_join(uuid, text, text, text, text[]) TO app_service;
