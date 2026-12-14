-- The portal's Members tab as a directory, like Skool and GoKollab (docs/COMMUNITY.md "Members tab"): chips for everyone,
-- the team and who is online, search, sort (recently active, newest, A-Z), pages, each person's role, @handle, location,
-- joined date and when they were last active, and a profile page per person. The team reads the same list through
-- app.team_member_directory (the MCP tool list_portal_members).
--
-- Last active: app.student_portal_visit now also stamps member_profiles.last_active_at (at most once a minute) for
-- everyone who opens the portal, the team included; portal_visits stays members-only, as before. "Online" is a page load
-- in the last 5 minutes. Everything reads app.portal_people (1157), so the Members chip equals the About card's count.
--
-- Additive: new functions, a new audit trigger, and app.student_portal_visit / app.student_profile replaced (same
-- signatures and grants).

-- A changed location is audited like the rest of the profile (last_active_at is not: it changes all day).
CREATE TRIGGER audit_location AFTER UPDATE OF location ON public.member_profiles FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

-- A page load in the member portal (docs/COURSES.md "Portal visits"): one row per member and day on the account's clock
-- (members only, not the team's own portal identity), and the "last active" time on the person's profile (everyone).
CREATE OR REPLACE FUNCTION app.student_portal_visit(p_sub_account_id uuid, p_contact_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_agency uuid;
  v_tz text;
  v_team boolean;
  v_day date;
BEGIN
  SELECT s.agency_id, s.timezone, c.team_user_id IS NOT NULL INTO v_agency, v_tz, v_team
  FROM public.sub_accounts s
  JOIN public.contacts c ON c.id = p_contact_id AND c.sub_account_id = s.id
  WHERE s.id = p_sub_account_id;
  IF v_agency IS NULL THEN
    RETURN;
  END IF;
  INSERT INTO public.member_profiles AS mp (agency_id, sub_account_id, contact_id, last_active_at)
  VALUES (v_agency, p_sub_account_id, p_contact_id, now())
  ON CONFLICT (contact_id) DO UPDATE SET last_active_at = now()
  WHERE mp.last_active_at IS NULL OR mp.last_active_at < now() - interval '1 minute';
  IF v_team THEN
    RETURN;
  END IF;
  BEGIN
    v_day := (now() AT TIME ZONE coalesce(v_tz, 'UTC'))::date;
  EXCEPTION WHEN invalid_parameter_value THEN
    v_day := (now() AT TIME ZONE 'UTC')::date;
  END;
  INSERT INTO public.portal_visits (agency_id, sub_account_id, contact_id, day)
  VALUES (v_agency, p_sub_account_id, p_contact_id, v_day)
  ON CONFLICT (contact_id, day) DO UPDATE SET last_at = now(), page_views = public.portal_visits.page_views + 1;
END;
$$;
--> statement-breakpoint

-- Everyone on the Members tab (app.portal_people) with what their card shows. role: 'owner', 'admin', 'moderator' or
-- 'team' (app.community_role in the main community; 'team' for the team's portal access without one), else null.
-- handle: the shown name in lower case with dashes, then 4 characters of the contact id (stable, and never more of the
-- last name than members already see). Internal: no grants.
CREATE FUNCTION app.portal_directory(p_sub_account_id uuid)
RETURNS TABLE(contact_id uuid, team boolean, role text, name text, handle text, points integer, bio text, link text,
  location text, joined_at timestamptz, last_active timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH g AS (
    SELECT c.id FROM public.communities c WHERE c.sub_account_id = p_sub_account_id AND c.kind = 'general' ORDER BY c.created_at LIMIT 1
  ), pts AS (
    SELECT p.contact_id, p.points FROM app.community_points(p_sub_account_id, '-infinity') p
  ), d AS (
    SELECT pp.contact_id, pp.team, app.member_display_name(pp.contact_id) AS name,
      (SELECT app.community_role(g.id, pp.contact_id) FROM g) AS role
    FROM app.portal_people(p_sub_account_id) pp
  )
  SELECT d.contact_id, d.team,
    coalesce(d.role, CASE WHEN d.team THEN 'team' END),
    d.name,
    coalesce(nullif(trim(BOTH '-' FROM regexp_replace(lower(d.name), '[^a-z0-9]+', '-', 'g')), ''), 'member')
      || '-' || left(replace(d.contact_id::text, '-', ''), 4),
    coalesce(pts.points, 0)::int, mp.bio, mp.link, mp.location,
    least((SELECT min(e.enrolled_at) FROM public.course_enrollments e WHERE e.contact_id = d.contact_id AND e.status = 'active'),
          (SELECT min(cm.joined_at) FROM public.community_members cm WHERE cm.contact_id = d.contact_id AND cm.status = 'active')),
    greatest(mp.last_active_at, (SELECT max(v.last_at) FROM public.portal_visits v WHERE v.contact_id = d.contact_id))
  FROM d
  LEFT JOIN pts ON pts.contact_id = d.contact_id
  LEFT JOIN public.member_profiles mp ON mp.contact_id = d.contact_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.portal_directory(uuid) FROM public, anon, authenticated;
--> statement-breakpoint

-- The directory as JSON: counts for the chips (everyone, the team: owners, admins, moderators and the team's portal
-- access, and who is online), the total after the filter and search, and one page of cards. p_filter: 'all', 'team' or
-- 'online'; p_sort: 'recent' (last active, the default), 'newest' (joined) or 'name'; p_only: just that person (the
-- profile page). Search matches the name, @handle or location. community: the main community's name, description and
-- cover for the page's About card. Internal: no grants (callers check access).
CREATE FUNCTION app.member_directory(p_sub_account_id uuid, p_viewer uuid, p_q text, p_filter text, p_sort text,
  p_limit integer, p_offset integer, p_only uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_q text := lower(left(nullif(trim(coalesce(p_q, '')), ''), 60));
  v_filter text := CASE WHEN p_filter IN ('team', 'online') THEN p_filter ELSE 'all' END;
  v_sort text := CASE WHEN p_sort IN ('newest', 'name') THEN p_sort ELSE 'recent' END;
  v_limit int := least(greatest(coalesce(p_limit, 30), 1), 100);
  v_offset int := greatest(coalesce(p_offset, 0), 0);
  v_online timestamptz := now() - interval '5 minutes';
  v jsonb;
BEGIN
  WITH d AS (
    SELECT x.*, (x.team OR x.role IN ('owner', 'admin', 'moderator')) AS staff, coalesce(x.last_active > v_online, false) AS online
    FROM app.portal_directory(p_sub_account_id) x
    WHERE p_only IS NULL OR x.contact_id = p_only
  ), f AS (
    SELECT d.*, row_number() OVER (ORDER BY
        CASE WHEN v_sort = 'name' THEN lower(d.name) END,
        CASE WHEN v_sort = 'newest' THEN d.joined_at END DESC NULLS LAST,
        CASE WHEN v_sort = 'recent' THEN d.last_active END DESC NULLS LAST,
        d.joined_at DESC NULLS LAST, lower(d.name), d.contact_id) AS rn
    FROM d
    WHERE (v_filter <> 'team' OR d.staff) AND (v_filter <> 'online' OR d.online)
      AND (v_q IS NULL OR position(v_q IN lower(d.name)) > 0 OR position(v_q IN d.handle) > 0
        OR position(v_q IN lower(coalesce(d.location, ''))) > 0)
  )
  SELECT jsonb_build_object(
    'filter', v_filter, 'sort', v_sort, 'offset', v_offset, 'limit', v_limit,
    'community', (SELECT jsonb_build_object('id', c.id, 'name', c.name, 'description', c.description, 'cover_image_url', c.cover_image_url)
      FROM public.communities c WHERE c.sub_account_id = p_sub_account_id AND c.kind = 'general' ORDER BY c.created_at LIMIT 1),
    'counts', (SELECT jsonb_build_object('members', count(*), 'team', count(*) FILTER (WHERE d.staff), 'online', count(*) FILTER (WHERE d.online)) FROM d),
    'total', (SELECT count(*) FROM f),
    'members', coalesce((SELECT jsonb_agg(jsonb_build_object('contact_id', f.contact_id, 'name', f.name, 'handle', f.handle,
        'role', f.role, 'team', f.team, 'points', f.points, 'level', app.community_level(f.points), 'bio', f.bio, 'link', f.link,
        'location', f.location, 'joined_at', f.joined_at, 'last_active', f.last_active, 'online', f.online,
        'me', p_viewer IS NOT NULL AND f.contact_id = p_viewer) ORDER BY f.rn)
      FROM f WHERE f.rn > v_offset AND f.rn <= v_offset + v_limit), '[]'::jsonb)
  ) INTO v;
  RETURN v;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.member_directory(uuid, uuid, text, text, text, integer, integer, uuid) FROM public, anon, authenticated;
--> statement-breakpoint

-- The portal's Members tab (after the signed student session).
CREATE FUNCTION app.student_member_directory(p_sub_account_id uuid, p_contact_id uuid, p_q text, p_filter text, p_sort text,
  p_limit integer, p_offset integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN NULL; END IF;
  RETURN app.member_directory(p_sub_account_id, p_contact_id, p_q, p_filter, p_sort, p_limit, p_offset, NULL);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_member_directory(uuid, uuid, text, text, text, integer, integer) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_member_directory(uuid, uuid, text, text, text, integer, integer) TO app_service;
--> statement-breakpoint

-- One person's profile page in the portal: their card, or null when they aren't on the Members tab.
CREATE FUNCTION app.student_member(p_sub_account_id uuid, p_contact_id uuid, p_member_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_member_id IS NULL OR NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN NULL; END IF;
  RETURN app.member_directory(p_sub_account_id, p_contact_id, NULL, 'all', 'recent', 1, 0, p_member_id) -> 'members' -> 0;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_member(uuid, uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_member(uuid, uuid, uuid) TO app_service;
--> statement-breakpoint

-- The same directory for the team (MCP list_portal_members): people with Courses or Community in the account.
CREATE FUNCTION app.team_member_directory(p_sub_account_id uuid, p_q text, p_filter text, p_sort text, p_limit integer, p_offset integer)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT (app.can(p_sub_account_id, 'courses.view') OR app.can(p_sub_account_id, 'community.view')) THEN
    RAISE EXCEPTION 'You need Courses or Community in this account to see its members.' USING ERRCODE = '42501';
  END IF;
  RETURN app.member_directory(p_sub_account_id, NULL, p_q, p_filter, p_sort, p_limit, p_offset, NULL);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.team_member_directory(uuid, text, text, text, integer, integer) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.team_member_directory(uuid, text, text, text, integer, integer) TO authenticated;
--> statement-breakpoint

-- My profile: the member's own settings, now with their location.
CREATE OR REPLACE FUNCTION app.student_profile(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN NULL ELSE (
    SELECT jsonb_build_object('name', app.member_display_name(p_contact_id), 'bio', mp.bio, 'link', mp.link, 'location', mp.location,
      'notify_replies', coalesce(mp.notify_replies, true), 'notify_announcements', coalesce(mp.notify_announcements, true),
      'notify_unlocks', coalesce(mp.notify_unlocks, true),
      'points', pts.points, 'level', app.community_level(pts.points))
    FROM (SELECT coalesce((SELECT p.points FROM app.community_points(p_sub_account_id, '-infinity') p WHERE p.contact_id = p_contact_id), 0) AS points) pts
    LEFT JOIN public.member_profiles mp ON mp.contact_id = p_contact_id AND mp.sub_account_id = p_sub_account_id) END;
$$;
--> statement-breakpoint

-- Saves the location on the member's own profile (one line, up to 80 characters; empty clears it).
CREATE FUNCTION app.student_save_location(p_sub_account_id uuid, p_contact_id uuid, p_location text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record; v text := left(nullif(trim(regexp_replace(coalesce(p_location, ''), '\s+', ' ', 'g')), ''), 80);
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN false; END IF;
  SELECT agency_id, sub_account_id INTO c FROM public.contacts WHERE id = p_contact_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.member_profiles AS mp (agency_id, sub_account_id, contact_id, location)
  VALUES (c.agency_id, c.sub_account_id, p_contact_id, v)
  ON CONFLICT (contact_id) DO UPDATE SET location = excluded.location
  WHERE mp.location IS DISTINCT FROM excluded.location;
  RETURN true;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_save_location(uuid, uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_save_location(uuid, uuid, text) TO app_service;
