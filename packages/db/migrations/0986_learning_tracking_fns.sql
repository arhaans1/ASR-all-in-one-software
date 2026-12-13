-- Watch time and portal visits (docs/COURSES.md "Watch time", "Portal visits"; Courses & Community Phase 5a).
-- Both tables are written only by the member portal's server functions (withService, after the signed student session
-- is checked; a team member's preview rolls back). The team reads them. They change on every save or page load, so
-- only new and removed rows are audited (like lesson_video_positions).
ALTER TABLE public.lesson_watch_stats ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.lesson_watch_stats FROM anon, authenticated;--> statement-breakpoint
CREATE POLICY lesson_watch_stats_select ON public.lesson_watch_stats FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'courses'));--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.lesson_watch_stats FOR EACH ROW EXECUTE FUNCTION app.audit_row();--> statement-breakpoint

ALTER TABLE public.portal_visits ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.portal_visits FROM anon, authenticated;--> statement-breakpoint
CREATE POLICY portal_visits_select ON public.portal_visits FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'courses') OR app.has_module(sub_account_id, 'community'));--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.portal_visits FOR EACH ROW EXECUTE FUNCTION app.audit_row();--> statement-breakpoint

-- Saves where the student is in a lesson's video (as before), and what they actually watched:
--  * The portal saves after about 15 seconds of watching (or a skip). A save up to 25 seconds after the last one, and no
--    further than 2.2 times the real time between them (sped-up playback) plus 3 seconds, counts as watched: those
--    hundredths of the video are marked in `coverage`, and the time (never more than the real time between saves) is
--    added to `seconds_watched`. A skip ahead or back counts nothing.
--  * After 30 minutes without a save (or on the first one) it's a new session, and the 15 seconds before this save count.
--  * With the course's "Complete at N% watched" (courses.complete_at_percent), a video lesson is completed once its
--    coverage reaches N% (app.student_set_progress: a required quiz or assignment still has to be passed first).
-- The team's own portal identity (docs/COURSES.md "Team in the portal") keeps its position but no watch stats.
CREATE OR REPLACE FUNCTION app.student_save_video_position(p_sub_account_id uuid, p_contact_id uuid, p_lesson_id uuid, p_position integer, p_duration integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_enrollment uuid;
  v_agency uuid;
  v_source text;
  v_complete integer;
  v_video boolean;
  v_duration integer := CASE WHEN p_duration BETWEEN 1 AND 86400 THEN p_duration END;
  v_position integer := least(greatest(coalesce(p_position, 0), 0), coalesce(v_duration, 86400));
  s public.lesson_watch_stats%ROWTYPE;
  v_found boolean;
  v_new_session boolean;
  v_elapsed numeric;
  v_from integer;
  v_counted integer := 0;
  v_len integer;
  v_cov text;
  v_pct integer;
  b0 integer;
  b1 integer;
BEGIN
  SELECT e.id, l.agency_id, e.source, co.complete_at_percent, coalesce(btrim(l.video_url), '') <> ''
    INTO v_enrollment, v_agency, v_source, v_complete, v_video
  FROM public.course_lessons l
  JOIN public.courses co ON co.id = l.course_id
  JOIN public.course_enrollments e ON e.course_id = l.course_id AND e.contact_id = p_contact_id AND e.status = 'active'
  WHERE l.id = p_lesson_id AND l.sub_account_id = p_sub_account_id AND app.course_visible(co.status, e.source) AND app.student_lesson_open(e.id, l.id);
  IF v_enrollment IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO public.lesson_video_positions (agency_id, sub_account_id, enrollment_id, lesson_id, position_seconds, duration_seconds)
  VALUES (v_agency, p_sub_account_id, v_enrollment, p_lesson_id, v_position, v_duration)
  ON CONFLICT (enrollment_id, lesson_id) DO UPDATE
    SET position_seconds = excluded.position_seconds, duration_seconds = coalesce(excluded.duration_seconds, public.lesson_video_positions.duration_seconds);

  IF v_source = 'team' OR EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = p_contact_id AND c.team_user_id IS NOT NULL) THEN
    RETURN true;
  END IF;

  SELECT * INTO s FROM public.lesson_watch_stats w WHERE w.enrollment_id = v_enrollment AND w.lesson_id = p_lesson_id FOR UPDATE;
  v_found := FOUND;
  v_elapsed := CASE WHEN v_found THEN extract(epoch FROM now() - s.last_watched_at) END;
  v_new_session := NOT v_found OR v_elapsed > 1800;
  IF v_new_session THEN
    v_from := greatest(v_position - 15, 0);
    v_counted := v_position - v_from;
  ELSIF v_position - s.last_position > 0 AND v_position - s.last_position <= 25 AND v_position - s.last_position <= v_elapsed * 2.2 + 3 THEN
    v_from := s.last_position;
    v_counted := least(v_position - s.last_position, greatest(ceil(v_elapsed)::integer, 1));
  END IF;

  v_len := coalesce(v_duration, s.duration_seconds);
  v_cov := coalesce(s.coverage, repeat('0', 100));
  IF v_from IS NOT NULL AND v_len IS NOT NULL AND v_position > v_from THEN
    b0 := least(greatest(floor(v_from * 100.0 / v_len)::integer, 0), 99);
    b1 := least(greatest(ceil(v_position * 100.0 / v_len)::integer - 1, b0), 99);
    v_cov := substr(v_cov, 1, b0) || repeat('1', b1 - b0 + 1) || substr(v_cov, b1 + 2);
  END IF;
  v_pct := length(replace(v_cov, '0', ''));

  IF v_found THEN
    UPDATE public.lesson_watch_stats w
       SET seconds_watched = w.seconds_watched + v_counted,
           last_position = v_position,
           max_position = greatest(w.max_position, v_position),
           duration_seconds = coalesce(v_duration, w.duration_seconds),
           coverage = v_cov,
           percent_watched = v_pct,
           sessions = w.sessions + CASE WHEN v_new_session THEN 1 ELSE 0 END,
           last_watched_at = now()
     WHERE w.enrollment_id = v_enrollment AND w.lesson_id = p_lesson_id;
  ELSE
    INSERT INTO public.lesson_watch_stats (agency_id, sub_account_id, enrollment_id, lesson_id, seconds_watched, max_position, last_position, duration_seconds, coverage, percent_watched)
    VALUES (v_agency, p_sub_account_id, v_enrollment, p_lesson_id, v_counted, v_position, v_position, v_duration, v_cov, v_pct)
    ON CONFLICT (enrollment_id, lesson_id) DO NOTHING;
  END IF;

  IF v_complete IS NOT NULL AND v_video AND v_pct >= v_complete
     AND NOT EXISTS (SELECT 1 FROM public.lesson_progress p WHERE p.enrollment_id = v_enrollment AND p.lesson_id = p_lesson_id) THEN
    PERFORM app.student_set_progress(p_sub_account_id, p_contact_id, p_lesson_id, true);
  END IF;
  RETURN true;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_save_video_position(uuid, uuid, uuid, integer, integer) FROM public, anon, authenticated;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_save_video_position(uuid, uuid, uuid, integer, integer) TO app_service;--> statement-breakpoint

-- A page load in the member portal (docs/COURSES.md "Portal visits"): one row per member and day on the account's clock,
-- with the first and last load and the number of pages. Not for the team's own portal identity.
CREATE FUNCTION app.student_portal_visit(p_sub_account_id uuid, p_contact_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_agency uuid;
  v_tz text;
  v_day date;
BEGIN
  SELECT s.agency_id, s.timezone INTO v_agency, v_tz
  FROM public.sub_accounts s
  JOIN public.contacts c ON c.id = p_contact_id AND c.sub_account_id = s.id AND c.team_user_id IS NULL
  WHERE s.id = p_sub_account_id;
  IF v_agency IS NULL THEN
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
REVOKE ALL ON FUNCTION app.student_portal_visit(uuid, uuid) FROM public, anon, authenticated;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_portal_visit(uuid, uuid) TO app_service;
