-- Who gets a course, in one place (docs/COURSES.md "Who gets a course"), Courses & Community Phase 6e.
--
-- A group that gives a course to everyone in it ('included', 0933) can now give it later: `after_days` days after the
-- member joined the group, or on `opens_on` (midnight in the account's time zone). app.group_course_opens_at works out
-- when for a member. Joining the group, or the team setting the rule, gives the course to members already due; the jobs
-- tick (app.run_group_course_schedule) gives it to the rest as their time comes (members who reached it in the last
-- 7 days and don't have the course: never back to someone the team took it from after it opened). Leaving the group
-- still takes away only what the group gave, and another group counts only once it has opened for the member.
--
-- 0933's app.on_group_member_courses, app.on_community_course_access_change, app.revoke_group_courses and
-- app.student_group_courses are replaced with the same signatures and grants; the group_course_access trigger is
-- recreated to also fire on after_days and opens_on. Additive.

CREATE FUNCTION app.group_course_opens_at(p_after_days int, p_opens_on date, p_joined_at timestamptz, p_timezone text) RETURNS timestamptz
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN p_opens_on IS NOT NULL THEN p_opens_on::timestamp AT TIME ZONE coalesce(nullif(p_timezone, ''), 'Asia/Kolkata')
    WHEN p_after_days IS NOT NULL THEN p_joined_at + make_interval(days => p_after_days)
    ELSE p_joined_at END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.group_course_opens_at(int, date, timestamptz, text) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.group_course_opens_at(int, date, timestamptz, text) TO authenticated, app_service;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.revoke_group_courses(p_community_id uuid, p_contact_id uuid, p_course_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.course_enrollments e SET status = 'revoked'
  WHERE e.contact_id = p_contact_id AND e.source = 'group' AND e.status = 'active'
    AND e.course_id IN (SELECT a.course_id FROM public.community_course_access a
                        WHERE a.community_id = p_community_id AND a.mode = 'included' AND (p_course_id IS NULL OR a.course_id = p_course_id)
                        UNION SELECT p_course_id WHERE p_course_id IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM public.community_course_access o
                    JOIN public.community_members om ON om.community_id = o.community_id
                    JOIN public.sub_accounts s ON s.id = o.sub_account_id
                    WHERE o.course_id = e.course_id AND o.mode = 'included' AND o.community_id <> p_community_id
                      AND om.contact_id = p_contact_id AND om.status = 'active'
                      AND app.group_course_opens_at(o.after_days, o.opens_on, om.joined_at, s.timezone) <= now())
    AND NOT EXISTS (SELECT 1 FROM public.course_bundle_items b JOIN public.course_enrollments be ON be.course_id = b.bundle_id
                    WHERE b.course_id = e.course_id AND be.contact_id = p_contact_id AND be.status = 'active');
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.on_group_member_courses() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_course uuid;
BEGIN
  IF NEW.source = 'team' THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.community_course_access WHERE community_id = NEW.community_id AND mode = 'included') THEN RETURN NULL; END IF;
  IF NEW.status = 'active' AND (TG_OP = 'INSERT' OR OLD.status <> 'active') THEN
    -- Only what has opened for the member; the rest comes with the jobs tick.
    FOR v_course IN SELECT a.course_id FROM public.community_course_access a JOIN public.sub_accounts s ON s.id = a.sub_account_id
                    WHERE a.community_id = NEW.community_id AND a.mode = 'included'
                      AND app.group_course_opens_at(a.after_days, a.opens_on, NEW.joined_at, s.timezone) <= now()
                    ORDER BY a.position, a.created_at LOOP
      PERFORM app.grant_group_course(v_course, NEW.contact_id);
    END LOOP;
  ELSIF TG_OP = 'UPDATE' AND NEW.status <> 'active' AND OLD.status = 'active' THEN
    PERFORM app.revoke_group_courses(NEW.community_id, NEW.contact_id, NULL);
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint

-- Including a course (or changing when it opens) gives it to the members it has opened for; taking it off takes it from
-- those who had it only through this group. Members who already have it keep it when the opening moves later.
CREATE OR REPLACE FUNCTION app.on_community_course_access_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_contact uuid;
BEGIN
  IF TG_OP <> 'DELETE' AND NEW.mode = 'included'
     AND (TG_OP = 'INSERT' OR OLD.mode <> 'included' OR OLD.course_id <> NEW.course_id
          OR OLD.after_days IS DISTINCT FROM NEW.after_days OR OLD.opens_on IS DISTINCT FROM NEW.opens_on) THEN
    FOR v_contact IN SELECT m.contact_id FROM public.community_members m JOIN public.sub_accounts s ON s.id = m.sub_account_id
                     WHERE m.community_id = NEW.community_id AND m.status = 'active' AND m.source <> 'team'
                       AND app.group_course_opens_at(NEW.after_days, NEW.opens_on, m.joined_at, s.timezone) <= now() LOOP
      PERFORM app.grant_group_course(NEW.course_id, v_contact);
    END LOOP;
  END IF;
  IF TG_OP <> 'INSERT' AND OLD.mode = 'included' AND (TG_OP = 'DELETE' OR NEW.mode <> 'included' OR OLD.course_id <> NEW.course_id)
     AND EXISTS (SELECT 1 FROM public.communities WHERE id = OLD.community_id) THEN
    FOR v_contact IN SELECT contact_id FROM public.community_members WHERE community_id = OLD.community_id AND status = 'active' AND source <> 'team' LOOP
      PERFORM app.revoke_group_courses(OLD.community_id, v_contact, OLD.course_id);
    END LOOP;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
DROP TRIGGER group_course_access ON public.community_course_access;
--> statement-breakpoint
CREATE TRIGGER group_course_access AFTER INSERT OR UPDATE OF mode, course_id, after_days, opens_on OR DELETE ON public.community_course_access
FOR EACH ROW EXECUTE FUNCTION app.on_community_course_access_change();
--> statement-breakpoint

-- The jobs tick: gives scheduled group courses to members whose time came in the last 7 days and who don't have the
-- course. A 'group' enrolment revoked before then (they left and came back) counts as not having it; any other, or
-- one revoked after it opened (the team took it away), is left alone. Returns how many were given.
CREATE FUNCTION app.run_group_course_schedule() RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; n int := 0;
BEGIN
  FOR r IN
    SELECT a.course_id, m.contact_id
    FROM public.community_course_access a
    JOIN public.sub_accounts s ON s.id = a.sub_account_id
    JOIN public.community_members m ON m.community_id = a.community_id AND m.status = 'active' AND m.source <> 'team'
    CROSS JOIN LATERAL (SELECT app.group_course_opens_at(a.after_days, a.opens_on, m.joined_at, s.timezone) AS at) o
    WHERE a.mode = 'included' AND (a.after_days IS NOT NULL OR a.opens_on IS NOT NULL)
      AND o.at <= now() AND o.at > now() - interval '7 days'
      AND NOT EXISTS (SELECT 1 FROM public.course_enrollments e WHERE e.course_id = a.course_id AND e.contact_id = m.contact_id
                        AND (e.status = 'active' OR e.source <> 'group' OR e.updated_at >= o.at))
    ORDER BY o.at
    LIMIT 2000
  LOOP
    PERFORM app.grant_group_course(r.course_id, r.contact_id);
    n := n + 1;
  END LOOP;
  RETURN n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.run_group_course_schedule() FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.run_group_course_schedule() TO app_service;
--> statement-breakpoint

-- 0933's, with when a scheduled course opens for the member (opens_at; null when it gives it straight away).
CREATE OR REPLACE FUNCTION app.student_group_courses(p_sub_account_id uuid, p_contact_id uuid, p_community_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM public.community_members m JOIN public.communities g ON g.id = m.community_id
                               WHERE m.community_id = p_community_id AND m.contact_id = p_contact_id AND m.status = 'active'
                                 AND g.sub_account_id = p_sub_account_id) THEN NULL
  ELSE coalesce((SELECT jsonb_agg(jsonb_build_object('id', co.id, 'title', co.title, 'cover_image_url', co.cover_image_url,
      'mode', a.mode, 'level', a.level,
      'opens_at', CASE WHEN a.after_days IS NOT NULL OR a.opens_on IS NOT NULL THEN
        app.group_course_opens_at(a.after_days, a.opens_on, (SELECT m.joined_at FROM public.community_members m WHERE m.community_id = p_community_id AND m.contact_id = p_contact_id), s.timezone) END,
      'has_access', EXISTS (SELECT 1 FROM public.course_enrollments e WHERE e.course_id = co.id AND e.contact_id = p_contact_id AND e.status = 'active'))
      ORDER BY a.position, a.created_at)
    FROM public.community_course_access a JOIN public.courses co ON co.id = a.course_id AND co.status = 'published'
    JOIN public.sub_accounts s ON s.id = a.sub_account_id
    WHERE a.community_id = p_community_id), '[]'::jsonb) END;
$$;
