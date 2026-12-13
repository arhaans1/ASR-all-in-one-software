-- Learning automations (docs/COURSES.md "Learning automations"; Courses & Community Phase 5e). Three triggers that
-- start automations from what members do in the portal. Team members (contacts with team_user_id, team-source access)
-- and previews (rolled back) never count. Like "Deal stuck in a stage" (0327), the runs are added here directly
-- (app.enroll_contact is left as it is); the "Allow re-entry" check on workflow_enrollments still applies.

-- "Member inactive for X days": a member (with access to the course, or any member) who hasn't loaded a portal page,
-- finished a lesson or watched a video for `days` days. Access given later counts as activity, so someone who never
-- signed in counts from when they got access. Once per quiet spell: the run keeps the time of their last activity
-- (context.inactiveSince), so a member who comes back and goes quiet again starts it again. Up to 200 per automation
-- per run, from the jobs tick.
CREATE FUNCTION app.run_member_inactive_triggers() RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE w record; v_n int := 0; v_added int; v_days int; v_course text;
BEGIN
  FOR w IN
    SELECT wf.id, wf.agency_id, wf.sub_account_id, wf.trigger FROM public.workflows wf
    WHERE wf.status = 'active' AND wf.trigger ->> 'type' = 'member_inactive'
    FOR UPDATE OF wf SKIP LOCKED
  LOOP
    v_days := least(greatest(coalesce(nullif(w.trigger ->> 'days', '')::int, 7), 1), 365);
    v_course := coalesce(w.trigger ->> 'courseId', '');
    WITH members AS (
      SELECT e.contact_id, max(e.enrolled_at) AS since FROM public.course_enrollments e JOIN public.courses co ON co.id = e.course_id
      WHERE e.sub_account_id = w.sub_account_id AND e.status = 'active' AND e.source <> 'team' AND co.status = 'published'
        AND (v_course = '' OR e.course_id::text = v_course)
      GROUP BY e.contact_id
      UNION ALL
      SELECT m.contact_id, max(m.joined_at) FROM public.community_members m JOIN public.communities x ON x.id = m.community_id
      WHERE v_course = '' AND m.sub_account_id = w.sub_account_id AND m.status = 'active' AND m.source <> 'team' AND x.status = 'published'
      GROUP BY m.contact_id
    ), activity AS (
      SELECT mb.contact_id, greatest(
          max(mb.since),
          (SELECT max(v.last_at) FROM public.portal_visits v WHERE v.contact_id = mb.contact_id),
          (SELECT max(lp.completed_at) FROM public.lesson_progress lp JOIN public.course_enrollments e ON e.id = lp.enrollment_id WHERE e.contact_id = mb.contact_id),
          (SELECT max(s.last_watched_at) FROM public.lesson_watch_stats s JOIN public.course_enrollments e ON e.id = s.enrollment_id WHERE e.contact_id = mb.contact_id)
        ) AS last_at
      FROM members mb JOIN public.contacts c ON c.id = mb.contact_id AND c.team_user_id IS NULL AND c.wa_group_jid IS NULL
      GROUP BY mb.contact_id
    ), due AS (
      SELECT a.contact_id, to_char(a.last_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS since_key
      FROM activity a
      WHERE a.last_at <= now() - make_interval(days => v_days)
        AND NOT EXISTS (
          SELECT 1 FROM public.workflow_enrollments e
          WHERE e.workflow_id = w.id AND e.contact_id = a.contact_id
            AND e.context ->> 'inactiveSince' = to_char(a.last_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'))
        AND NOT EXISTS (SELECT 1 FROM public.workflow_enrollments e WHERE e.workflow_id = w.id AND e.contact_id = a.contact_id AND e.status = 'active')
      ORDER BY a.last_at
      LIMIT 200
    ), ins AS (
      INSERT INTO public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id, context)
      SELECT w.agency_id, w.sub_account_id, w.id, d.contact_id, jsonb_build_object('inactiveSince', d.since_key)
      FROM due d
      ON CONFLICT (workflow_id, contact_id) WHERE status = 'active' DO NOTHING
      RETURNING id, contact_id
    ), ev AS (
      INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, kind, detail)
      SELECT w.agency_id, w.sub_account_id, w.id, ins.id, ins.contact_id, 'enrolled', 'member_inactive' FROM ins
      RETURNING 1
    )
    SELECT count(*) INTO v_added FROM ev;
    v_n := v_n + v_added;
  END LOOP;
  RETURN v_n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.run_member_inactive_triggers() FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.run_member_inactive_triggers() TO app_service;
--> statement-breakpoint

-- "Reached a community level": a member's all-time points reach the level's points (app.community_level's steps). Only
-- levels reached while the automation is on (since it was last saved or turned on, workflows.updated_at) count, so
-- turning it on doesn't start it for everyone already there. Once per member and level (context.levelReached).
CREATE FUNCTION app.run_level_reached_triggers() RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE w record; v_n int := 0; v_added int; v_level int; v_points int;
BEGIN
  FOR w IN
    SELECT wf.id, wf.agency_id, wf.sub_account_id, wf.trigger, wf.updated_at FROM public.workflows wf
    WHERE wf.status = 'active' AND wf.trigger ->> 'type' = 'level_reached'
    FOR UPDATE OF wf SKIP LOCKED
  LOOP
    v_level := least(greatest(coalesce(nullif(w.trigger ->> 'level', '')::int, 2), 2), 9);
    v_points := (ARRAY[0, 5, 20, 65, 155, 515, 2015, 8015, 33015])[v_level];
    WITH members AS (
      SELECT pm.contact_id FROM app.portal_members(w.sub_account_id) pm
      JOIN public.contacts c ON c.id = pm.contact_id AND c.team_user_id IS NULL
    ), due AS (
      SELECT mb.contact_id FROM members mb
      JOIN app.community_points(w.sub_account_id, '-infinity') total ON total.contact_id = mb.contact_id
      LEFT JOIN app.community_points(w.sub_account_id, w.updated_at) recent ON recent.contact_id = mb.contact_id
      WHERE total.points >= v_points AND total.points - coalesce(recent.points, 0) < v_points
        AND NOT EXISTS (
          SELECT 1 FROM public.workflow_enrollments e
          WHERE e.workflow_id = w.id AND e.contact_id = mb.contact_id AND e.context ->> 'levelReached' = v_level::text)
        AND NOT EXISTS (SELECT 1 FROM public.workflow_enrollments e WHERE e.workflow_id = w.id AND e.contact_id = mb.contact_id AND e.status = 'active')
      LIMIT 200
    ), ins AS (
      INSERT INTO public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id, context)
      SELECT w.agency_id, w.sub_account_id, w.id, d.contact_id, jsonb_build_object('levelReached', v_level::text)
      FROM due d
      ON CONFLICT (workflow_id, contact_id) WHERE status = 'active' DO NOTHING
      RETURNING id, contact_id
    ), ev AS (
      INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, kind, detail)
      SELECT w.agency_id, w.sub_account_id, w.id, ins.id, ins.contact_id, 'enrolled', 'level_reached' FROM ins
      RETURNING 1
    )
    SELECT count(*) INTO v_added FROM ev;
    v_n := v_n + v_added;
  END LOOP;
  RETURN v_n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.run_level_reached_triggers() FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.run_level_reached_triggers() TO app_service;
--> statement-breakpoint

-- "Watched X% of a lesson's video": when a member's watched share of a lesson (lesson_watch_stats.percent_watched, only
-- written for members by app.student_save_video_position) goes from below the trigger's percent to it or past it.
-- Coverage only grows, so that's once per lesson (a team "Reset" clears it, and then it can run again).
CREATE FUNCTION app.lesson_watched_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_old int := CASE WHEN TG_OP = 'UPDATE' THEN OLD.percent_watched ELSE 0 END;
  v_contact uuid;
  v_course uuid;
  r record;
BEGIN
  IF NEW.percent_watched <= v_old THEN
    RETURN NULL;
  END IF;
  SELECT e.contact_id, e.course_id INTO v_contact, v_course
  FROM public.course_enrollments e JOIN public.contacts c ON c.id = e.contact_id
  WHERE e.id = NEW.enrollment_id AND e.source <> 'team' AND c.team_user_id IS NULL;
  IF v_contact IS NULL THEN
    RETURN NULL;
  END IF;
  FOR r IN
    SELECT wf.id, wf.agency_id FROM public.workflows wf
    WHERE wf.sub_account_id = NEW.sub_account_id AND wf.status = 'active' AND wf.trigger ->> 'type' = 'lesson_watched'
      AND coalesce(wf.trigger ->> 'courseId', '') IN ('', v_course::text)
      AND least(greatest(coalesce(nullif(wf.trigger ->> 'percent', '')::int, 50), 1), 100) > v_old
      AND least(greatest(coalesce(nullif(wf.trigger ->> 'percent', '')::int, 50), 1), 100) <= NEW.percent_watched
  LOOP
    WITH ins AS (
      INSERT INTO public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id, context)
      VALUES (r.agency_id, NEW.sub_account_id, r.id, v_contact, jsonb_build_object('lessonId', NEW.lesson_id, 'percentWatched', NEW.percent_watched))
      ON CONFLICT (workflow_id, contact_id) WHERE status = 'active' DO NOTHING
      RETURNING id
    )
    INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, kind, detail)
    SELECT r.agency_id, NEW.sub_account_id, r.id, ins.id, v_contact, 'enrolled', 'lesson_watched' FROM ins;
  END LOOP;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.lesson_watched_trigger() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER lesson_watched AFTER INSERT OR UPDATE OF percent_watched ON public.lesson_watch_stats
  FOR EACH ROW EXECUTE FUNCTION app.lesson_watched_trigger();
