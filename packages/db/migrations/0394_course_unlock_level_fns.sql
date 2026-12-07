-- Unlock a course at a community level (docs/COURSES.md "Unlock at a level", GHL / Skool "unlock at level"). A member
-- of the portal whose all-time community level (app.community_points / app.community_level, 0150) has reached the
-- course's unlock_level opens it themselves from the portal: app.student_unlock_course adds their enrollment with
-- source 'level', which then works like any other access (the course's group, "Course access granted" automations).
-- A course the contact had before (an enrollment row, active or removed) isn't offered again this way: access the
-- team removed stays removed. Both functions are for the portal only (app_service, after the signed student session).

CREATE FUNCTION app.student_points(p_sub_account_id uuid, p_contact_id uuid) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((SELECT p.points FROM app.community_points(p_sub_account_id, '-infinity') p WHERE p.contact_id = p_contact_id), 0);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_points(uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_points(uuid, uuid) TO app_service;
--> statement-breakpoint

-- The member's points and level, and the published courses they could unlock by level ({course id: level}).
CREATE FUNCTION app.student_level_unlocks(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_points int;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN NULL; END IF;
  v_points := app.student_points(p_sub_account_id, p_contact_id);
  RETURN jsonb_build_object('points', v_points, 'level', app.community_level(v_points),
    'courses', coalesce((SELECT jsonb_object_agg(co.id, co.unlock_level) FROM public.courses co
      WHERE co.sub_account_id = p_sub_account_id AND co.status = 'published' AND co.unlock_level IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM public.course_enrollments e WHERE e.course_id = co.id AND e.contact_id = p_contact_id)), '{}'::jsonb));
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_level_unlocks(uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_level_unlocks(uuid, uuid) TO app_service;
--> statement-breakpoint

-- 'unlocked' (now theirs, or already was), 'level' (not at the level yet) or 'none' (no such course to unlock).
CREATE FUNCTION app.student_unlock_course(p_sub_account_id uuid, p_contact_id uuid, p_course_id uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record; v_status text;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN 'none'; END IF;
  SELECT id, agency_id, unlock_level INTO c FROM public.courses
  WHERE id = p_course_id AND sub_account_id = p_sub_account_id AND status = 'published' AND unlock_level IS NOT NULL;
  IF NOT FOUND THEN RETURN 'none'; END IF;
  SELECT status INTO v_status FROM public.course_enrollments WHERE course_id = c.id AND contact_id = p_contact_id;
  IF FOUND THEN RETURN CASE WHEN v_status = 'active' THEN 'unlocked' ELSE 'none' END; END IF;
  IF app.community_level(app.student_points(p_sub_account_id, p_contact_id)) < c.unlock_level THEN RETURN 'level'; END IF;
  INSERT INTO public.course_enrollments (agency_id, sub_account_id, course_id, contact_id, source)
  VALUES (c.agency_id, p_sub_account_id, c.id, p_contact_id, 'level')
  ON CONFLICT (course_id, contact_id) DO NOTHING;
  RETURN 'unlocked';
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_unlock_course(uuid, uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_unlock_course(uuid, uuid, uuid) TO app_service;
