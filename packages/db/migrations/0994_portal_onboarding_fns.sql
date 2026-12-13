-- Member onboarding in the portal (docs/COURSES.md "Onboarding"; Courses & Community Phase 6b). The team turns on, in
-- the main community's Settings → Onboarding: a welcome pop-up each member sees once, community guidelines each member
-- accepts once (and again after the text changes), and a first-week checklist (accept the guidelines, finish your
-- profile, introduce yourself, start your first course, join a live call) that shows for 7 days from when the member
-- first saw it, until every item is done or they hide it. Joining a live call is recorded when the member opens an
-- event's link from the portal's Calendar (app.student_event_join). The member's state lives on member_profiles (0991). Both functions are for the
-- portal's server after the signed student session (app_service). Team identities never see any of it.
-- Additive: a trigger, an audit trigger for accepting the guidelines, and new functions.

-- New or changed guidelines: everyone accepts them again (accepted before guidelines_updated_at).
CREATE FUNCTION app.portal_guidelines_changed() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.guidelines IS DISTINCT FROM OLD.guidelines THEN
    NEW.guidelines_updated_at := CASE WHEN NEW.guidelines IS NULL THEN NULL ELSE now() END;
  ELSE
    NEW.guidelines_updated_at := OLD.guidelines_updated_at;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER guidelines_changed BEFORE INSERT OR UPDATE ON public.portal_settings
  FOR EACH ROW EXECUTE FUNCTION app.portal_guidelines_changed();--> statement-breakpoint
REVOKE ALL ON FUNCTION app.portal_guidelines_changed() FROM public, anon, authenticated;
--> statement-breakpoint

-- Who accepted the guidelines, and when, is kept in the activity log.
CREATE TRIGGER audit_guidelines AFTER UPDATE OF guidelines_accepted_at ON public.member_profiles
  FOR EACH ROW WHEN (NEW.guidelines_accepted_at IS DISTINCT FROM OLD.guidelines_accepted_at) EXECUTE FUNCTION app.audit_row();--> statement-breakpoint

-- What the signed-in member still has to see: {welcome: {title, text}, guidelines: {text, changed}, checklist: [{key,
-- done}]}, each null when there's nothing, or NULL when there's nothing at all. The first call with onboarding on marks
-- the member as onboarded (the checklist's week starts then), so members who joined before it was on see it once too.
CREATE FUNCTION app.student_onboarding(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE ps public.portal_settings; mp public.member_profiles; c record; v_welcome jsonb; v_guidelines jsonb; v_checklist jsonb;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN
    RETURN NULL;
  END IF;
  SELECT agency_id, team_user_id INTO c FROM public.contacts WHERE id = p_contact_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND OR c.team_user_id IS NOT NULL THEN
    RETURN NULL;
  END IF;
  SELECT * INTO ps FROM public.portal_settings WHERE sub_account_id = p_sub_account_id;
  IF NOT FOUND OR NOT (ps.welcome_popup OR ps.guidelines IS NOT NULL OR ps.checklist) THEN
    RETURN NULL;
  END IF;
  SELECT * INTO mp FROM public.member_profiles WHERE contact_id = p_contact_id;
  IF NOT FOUND THEN
    INSERT INTO public.member_profiles (agency_id, sub_account_id, contact_id, onboarded_at)
    VALUES (c.agency_id, p_sub_account_id, p_contact_id, now()) RETURNING * INTO mp;
  ELSIF mp.onboarded_at IS NULL THEN
    UPDATE public.member_profiles SET onboarded_at = now() WHERE id = mp.id RETURNING * INTO mp;
  END IF;

  IF ps.welcome_popup AND mp.welcomed_at IS NULL THEN
    -- Without its own text, the pop-up uses Branding's welcome message.
    v_welcome := jsonb_build_object('title', ps.welcome_title, 'text', coalesce(ps.welcome_text, ps.welcome_message));
  END IF;
  IF ps.guidelines IS NOT NULL AND (mp.guidelines_accepted_at IS NULL OR mp.guidelines_accepted_at < ps.guidelines_updated_at) THEN
    v_guidelines := jsonb_build_object('text', ps.guidelines, 'changed', mp.guidelines_accepted_at IS NOT NULL);
  END IF;
  IF ps.checklist AND mp.checklist_closed_at IS NULL AND mp.onboarded_at > now() - interval '7 days' THEN
    SELECT jsonb_agg(jsonb_build_object('key', i.key, 'done', i.done) ORDER BY i.n) INTO v_checklist
    FROM (
      SELECT 1 AS n, 'guidelines' AS key, v_guidelines IS NULL AS done WHERE ps.guidelines IS NOT NULL
      UNION ALL SELECT 2, 'profile', mp.bio IS NOT NULL
      UNION ALL SELECT 3, 'post', EXISTS (SELECT 1 FROM public.community_posts p WHERE p.sub_account_id = p_sub_account_id AND p.author_contact_id = p_contact_id)
      -- Started a course: a finished lesson or some of a lesson's video watched. Only for members with a course.
      UNION ALL SELECT 4, 'course', EXISTS (
          SELECT 1 FROM public.lesson_progress lp JOIN public.course_enrollments e ON e.id = lp.enrollment_id
          WHERE e.sub_account_id = p_sub_account_id AND e.contact_id = p_contact_id)
        OR EXISTS (
          SELECT 1 FROM public.lesson_watch_stats w JOIN public.course_enrollments e ON e.id = w.enrollment_id
          WHERE e.sub_account_id = p_sub_account_id AND e.contact_id = p_contact_id)
      WHERE EXISTS (SELECT 1 FROM public.course_enrollments e WHERE e.sub_account_id = p_sub_account_id AND e.contact_id = p_contact_id AND e.status = 'active')
      -- Joined a live call: only once the account has an event in a space the member is in.
      UNION ALL SELECT 5, 'live_call', mp.first_live_call_at IS NOT NULL
      WHERE EXISTS (SELECT 1 FROM public.community_events ev WHERE ev.sub_account_id = p_sub_account_id
        AND app.community_is_member(p_sub_account_id, p_contact_id, ev.community_id))
    ) i;
    -- Everything done: it goes away.
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_checklist) x WHERE NOT (x ->> 'done')::boolean) THEN
      v_checklist := NULL;
    END IF;
  END IF;
  IF v_welcome IS NULL AND v_guidelines IS NULL AND v_checklist IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object('welcome', v_welcome, 'guidelines', v_guidelines, 'checklist', v_checklist);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_onboarding(uuid, uuid) FROM public, anon, authenticated;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_onboarding(uuid, uuid) TO app_service;--> statement-breakpoint

-- The member opened a live call's link from the portal's Calendar: returns the link (NULL: not an event they can see,
-- or no link) and records their first live call for the checklist. Never for the team's own portal identity.
CREATE FUNCTION app.student_event_join(p_sub_account_id uuid, p_contact_id uuid, p_event_id uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_link text; c record;
BEGIN
  SELECT ev.location INTO v_link FROM public.community_events ev
  JOIN public.communities cm ON cm.id = ev.community_id AND cm.status = 'published'
  WHERE ev.id = p_event_id AND ev.sub_account_id = p_sub_account_id AND ev.location ~ '^https?://'
    AND app.community_is_member(p_sub_account_id, p_contact_id, ev.community_id);
  IF v_link IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT agency_id INTO c FROM public.contacts WHERE id = p_contact_id AND sub_account_id = p_sub_account_id AND team_user_id IS NULL;
  IF FOUND THEN
    INSERT INTO public.member_profiles AS mp (agency_id, sub_account_id, contact_id, first_live_call_at)
    VALUES (c.agency_id, p_sub_account_id, p_contact_id, now())
    ON CONFLICT (contact_id) DO UPDATE SET first_live_call_at = coalesce(mp.first_live_call_at, now())
    WHERE mp.first_live_call_at IS NULL;
  END IF;
  RETURN v_link;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_event_join(uuid, uuid, uuid) FROM public, anon, authenticated;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_event_join(uuid, uuid, uuid) TO app_service;--> statement-breakpoint

-- The member closed the welcome ('welcome'), accepted the guidelines ('guidelines') or hid the checklist ('checklist').
CREATE FUNCTION app.student_onboarding_done(p_sub_account_id uuid, p_contact_id uuid, p_what text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record;
BEGIN
  IF p_what NOT IN ('welcome', 'guidelines', 'checklist') OR NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN
    RETURN false;
  END IF;
  SELECT agency_id INTO c FROM public.contacts WHERE id = p_contact_id AND sub_account_id = p_sub_account_id AND team_user_id IS NULL;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF p_what = 'guidelines' AND NOT EXISTS (SELECT 1 FROM public.portal_settings WHERE sub_account_id = p_sub_account_id AND guidelines IS NOT NULL) THEN
    RETURN false;
  END IF;
  INSERT INTO public.member_profiles AS mp (agency_id, sub_account_id, contact_id, onboarded_at, welcomed_at, guidelines_accepted_at, checklist_closed_at)
  VALUES (c.agency_id, p_sub_account_id, p_contact_id, now(),
    CASE WHEN p_what = 'welcome' THEN now() END, CASE WHEN p_what = 'guidelines' THEN now() END, CASE WHEN p_what = 'checklist' THEN now() END)
  ON CONFLICT (contact_id) DO UPDATE SET
    welcomed_at = CASE WHEN p_what = 'welcome' THEN coalesce(mp.welcomed_at, now()) ELSE mp.welcomed_at END,
    guidelines_accepted_at = CASE WHEN p_what = 'guidelines' THEN now() ELSE mp.guidelines_accepted_at END,
    checklist_closed_at = CASE WHEN p_what = 'checklist' THEN coalesce(mp.checklist_closed_at, now()) ELSE mp.checklist_closed_at END;
  RETURN true;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_onboarding_done(uuid, uuid, text) FROM public, anon, authenticated;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_onboarding_done(uuid, uuid, text) TO app_service;
