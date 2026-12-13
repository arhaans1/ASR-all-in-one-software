-- Courses & Community Phase 5d (docs/COURSES.md "Member detail"): the team's actions on one member's progress. Each
-- needs "Edit courses and give access" (app.can), writes an audit_log row (entity the enrollment; lesson_progress has no
-- audit trigger, students write it all the time) and adds a contact note.
-- Quiz attempts, assignment submissions and certificates are never removed.

-- Mark one lesson complete for a member (skips the lesson's required quiz or assignment: the team decides), or reset
-- it (its completion, watch time and saved video position are cleared). False when they don't have the course now.
CREATE FUNCTION app.team_lesson_progress(p_sub_account_id uuid, p_contact_id uuid, p_lesson_id uuid, p_action text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; v_changed int;
BEGIN
  IF auth.uid() IS NULL OR p_sub_account_id IS NULL OR NOT app.can(p_sub_account_id, 'courses.edit') THEN
    RAISE EXCEPTION 'Changing a member''s progress needs "Edit courses and give access" in this account.' USING ERRCODE = '42501';
  END IF;
  IF p_action IS NULL OR p_action NOT IN ('complete', 'reset') THEN
    RAISE EXCEPTION 'Pick complete or reset.' USING ERRCODE = '22023';
  END IF;
  SELECT en.id, en.agency_id, en.sub_account_id, l.title, co.title AS course_title INTO e
  FROM public.course_lessons l
  JOIN public.courses co ON co.id = l.course_id
  JOIN public.course_enrollments en ON en.course_id = l.course_id AND en.contact_id = p_contact_id AND en.status = 'active'
  WHERE l.id = p_lesson_id AND l.sub_account_id = p_sub_account_id;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_action = 'complete' THEN
    INSERT INTO public.lesson_progress (agency_id, sub_account_id, enrollment_id, lesson_id)
    VALUES (e.agency_id, e.sub_account_id, e.id, p_lesson_id) ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_changed = ROW_COUNT;
  ELSE
    DELETE FROM public.lesson_progress WHERE enrollment_id = e.id AND lesson_id = p_lesson_id;
    GET DIAGNOSTICS v_changed = ROW_COUNT;
    DELETE FROM public.lesson_watch_stats WHERE enrollment_id = e.id AND lesson_id = p_lesson_id;
    DELETE FROM public.lesson_video_positions WHERE enrollment_id = e.id AND lesson_id = p_lesson_id;
  END IF;
  INSERT INTO public.audit_log (agency_id, sub_account_id, actor_user_id, impersonator_user_id, action, entity_type, entity_id, metadata)
  VALUES (e.agency_id, e.sub_account_id, auth.uid(), app.impersonator_id(), 'team_lesson_' || p_action, 'course_enrollments', e.id,
    jsonb_build_object('lesson_id', p_lesson_id, 'contact_id', p_contact_id, 'changed', v_changed > 0));
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body, author_user_id)
  VALUES (e.agency_id, e.sub_account_id, p_contact_id,
    CASE WHEN p_action = 'complete'
      THEN 'Lesson "' || e.title || '" in ' || e.course_title || ' marked complete by the team.'
      ELSE 'Lesson "' || e.title || '" in ' || e.course_title || ' reset by the team: its completion, watch time and video position were cleared.'
    END,
    auth.uid());
  RETURN true;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.team_lesson_progress(uuid, uuid, uuid, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.team_lesson_progress(uuid, uuid, uuid, text) TO authenticated;
--> statement-breakpoint

-- Reset a member's whole course: every lesson's completion, watch time and saved video position. Returns how many
-- lessons had been completed, or null when they don't have the course now.
CREATE FUNCTION app.team_reset_course(p_sub_account_id uuid, p_contact_id uuid, p_course_id uuid) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; v_done int;
BEGIN
  IF auth.uid() IS NULL OR p_sub_account_id IS NULL OR NOT app.can(p_sub_account_id, 'courses.edit') THEN
    RAISE EXCEPTION 'Changing a member''s progress needs "Edit courses and give access" in this account.' USING ERRCODE = '42501';
  END IF;
  SELECT en.id, en.agency_id, en.sub_account_id, co.title INTO e
  FROM public.course_enrollments en JOIN public.courses co ON co.id = en.course_id
  WHERE en.course_id = p_course_id AND en.contact_id = p_contact_id AND en.sub_account_id = p_sub_account_id AND en.status = 'active';
  IF NOT FOUND THEN RETURN NULL; END IF;
  DELETE FROM public.lesson_progress WHERE enrollment_id = e.id;
  GET DIAGNOSTICS v_done = ROW_COUNT;
  DELETE FROM public.lesson_watch_stats WHERE enrollment_id = e.id;
  DELETE FROM public.lesson_video_positions WHERE enrollment_id = e.id;
  INSERT INTO public.audit_log (agency_id, sub_account_id, actor_user_id, impersonator_user_id, action, entity_type, entity_id, metadata)
  VALUES (e.agency_id, e.sub_account_id, auth.uid(), app.impersonator_id(), 'team_course_reset', 'course_enrollments', e.id,
    jsonb_build_object('course_id', p_course_id, 'contact_id', p_contact_id, 'lessons_cleared', v_done));
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body, author_user_id)
  VALUES (e.agency_id, e.sub_account_id, p_contact_id,
    e.title || ' reset by the team: ' || v_done || CASE WHEN v_done = 1 THEN ' completed lesson' ELSE ' completed lessons' END
      || ', watch time and video positions cleared. Quiz results and certificates are kept.',
    auth.uid());
  RETURN v_done;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.team_reset_course(uuid, uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.team_reset_course(uuid, uuid, uuid) TO authenticated;
