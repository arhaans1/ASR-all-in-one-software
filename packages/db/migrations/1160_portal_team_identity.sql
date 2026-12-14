-- The team's own identity in the member portal, and the Courses & Community overview counting the same people as the
-- portal's Members tab (docs/COURSES.md "Team in the portal").
--
-- 1. A team member's portal profile is a CRM contact (contacts.team_user_id), and that contact can change like any other:
--    a form they fill in updates its name, someone on the team edits its email. The portal showed those fields, so a
--    team member could see another name or email as themselves. Their name and email now come from their own login
--    (profiles.full_name and profiles.email), with the contact's only as a fallback: in the header's account menu, My
--    account (app.student_home) and wherever their name is shown (app.member_display_name: posts, comments, Members).
-- 2. app.student_team_user: whose app login a portal session's contact belongs to, so the web app can end a team
--    session that isn't the person signed in to the app any more (another login on the same browser).
-- 3. app.team_portal_counts: the overview's Members and Active this week, and its "Add your first member" step, read
--    app.portal_people (1157) like the Members tab and the About card, so the team's own portal profiles count too.
--
-- Additive: two new functions; app.member_display_name and app.student_home replaced (same signatures and grants).

-- A person's own name for a team contact: first word, then the last word's initial (like members' names).
CREATE OR REPLACE FUNCTION app.member_display_name(p_contact_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(
    (SELECT nullif(trim(concat_ws(' ', split_part(n.full, ' ', 1),
        CASE WHEN position(' ' IN n.full) > 0 THEN left(regexp_replace(n.full, '^.* ', ''), 1) END)), '')
      FROM public.contacts c JOIN public.profiles p ON p.id = c.team_user_id
      CROSS JOIN LATERAL (SELECT nullif(trim(regexp_replace(coalesce(p.full_name, ''), '\s+', ' ', 'g')), '') AS full) n
      WHERE c.id = p_contact_id AND n.full IS NOT NULL),
    (SELECT nullif(trim(concat_ws(' ', first_name, left(last_name, 1))), '') FROM public.contacts WHERE id = p_contact_id),
    'Member');
$$;
--> statement-breakpoint

-- The portal's home data. student: first_name, the full name and email; a team member's from their own login.
CREATE OR REPLACE FUNCTION app.student_home(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'business_name', (SELECT name FROM public.sub_accounts WHERE id = p_sub_account_id),
    'branding', (SELECT a.branding FROM public.agencies a JOIN public.sub_accounts s ON s.agency_id = a.id WHERE s.id = p_sub_account_id),
    'student', (SELECT jsonb_build_object(
        'first_name', coalesce(nullif(split_part(n.full, ' ', 1), ''), c.first_name),
        'name', coalesce(n.full, nullif(trim(concat_ws(' ', c.first_name, c.last_name)), '')),
        'email', coalesce(nullif(btrim(p.email), ''), c.email))
      FROM public.contacts c
      LEFT JOIN public.profiles p ON p.id = c.team_user_id
      CROSS JOIN LATERAL (SELECT nullif(trim(regexp_replace(coalesce(p.full_name, ''), '\s+', ' ', 'g')), '') AS full) n
      WHERE c.id = p_contact_id AND c.sub_account_id = p_sub_account_id),
    'courses', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', co.id, 'status', co.status, 'title', co.title, 'description', co.description, 'cover_image_url', co.cover_image_url,
        'lessons', (SELECT count(*) FROM public.course_lessons l WHERE l.course_id = co.id),
        'completed', (SELECT count(*) FROM public.lesson_progress p WHERE p.enrollment_id = e.id),
        'next_lesson', (SELECT jsonb_build_object('id', l.id, 'title', l.title, 'thumbnail_url', l.thumbnail_url)
          FROM public.course_lessons l JOIN public.course_modules m ON m.id = l.module_id
          WHERE l.course_id = co.id
            AND NOT EXISTS (SELECT 1 FROM public.lesson_progress p WHERE p.enrollment_id = e.id AND p.lesson_id = l.id)
            AND app.student_lesson_open(e.id, l.id)
          ORDER BY m.position, m.created_at, l.position, l.created_at LIMIT 1))
        ORDER BY e.enrolled_at)
      FROM public.course_enrollments e JOIN public.courses co ON co.id = e.course_id
      WHERE e.contact_id = p_contact_id AND e.sub_account_id = p_sub_account_id AND e.status = 'active' AND app.course_visible(co.status, e.source)), '[]'::jsonb));
$$;
--> statement-breakpoint

-- The app login a portal contact belongs to (the team's own portal profile), or null for a member. After the signed
-- student session; the web app compares it with the person signed in to the app.
CREATE FUNCTION app.student_team_user(p_sub_account_id uuid, p_contact_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.team_user_id FROM public.contacts c WHERE c.id = p_contact_id AND c.sub_account_id = p_sub_account_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_team_user(uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_team_user(uuid, uuid) TO app_service;
--> statement-breakpoint

-- The Courses & Community overview's people: everyone on the portal's Members tab (app.portal_people), how many of them
-- are the team, and how many were active in the last 7 days (opened the portal, a lesson, posted or commented). Null
-- without Courses or Community in the account.
CREATE FUNCTION app.team_portal_counts(p_sub_account_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_since timestamptz := now() - interval '7 days';
  v jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT (app.can(p_sub_account_id, 'courses.view') OR app.can(p_sub_account_id, 'community.view')) THEN
    RETURN NULL;
  END IF;
  SELECT jsonb_build_object('members', count(*), 'team', count(*) FILTER (WHERE pp.team),
    'active', count(*) FILTER (WHERE
      EXISTS (SELECT 1 FROM public.member_profiles mp WHERE mp.contact_id = pp.contact_id AND mp.last_active_at > v_since)
      OR EXISTS (SELECT 1 FROM public.portal_visits pv WHERE pv.contact_id = pp.contact_id AND pv.last_at > v_since)
      OR EXISTS (SELECT 1 FROM public.course_enrollments e WHERE e.contact_id = pp.contact_id AND e.last_seen_at > v_since)
      OR EXISTS (SELECT 1 FROM public.community_posts p WHERE p.sub_account_id = p_sub_account_id AND p.author_contact_id = pp.contact_id AND p.created_at > v_since)
      OR EXISTS (SELECT 1 FROM public.community_comments c WHERE c.sub_account_id = p_sub_account_id AND c.author_contact_id = pp.contact_id AND c.created_at > v_since)))
  INTO v FROM app.portal_people(p_sub_account_id) pp;
  RETURN v;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.team_portal_counts(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.team_portal_counts(uuid) TO authenticated;
