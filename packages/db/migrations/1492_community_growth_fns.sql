-- Community growth groundwork (1491's tables; docs/COMMUNITY.md "Hybrid levels", "Channel points", "Custom point actions",
-- "Replays watched", "Points rewards", "Member journey", "Mini apps"): row-level security, audit and updated_at
-- triggers, same-portal checks, hybrid and paid-programme levels, the new rules' defaults and one daily check-in from
-- the button, a check-in channel or a mini app.
--
-- Additive: with no gated levels, no channel rules and no new rows, every member's points and level stay exactly as
-- before (portal_level only leaves out gated levels, which no portal has yet; student_checkin keeps its behaviour).

-- ── Row-level security: the team's settings ─────────────────────────────────────────────────────────────────────
-- Read with Community; change with managing the account or "Moderate the community" (as 1450's levels and rules).
ALTER TABLE public.community_level_requirements ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_level_requirements_select ON public.community_level_requirements FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_level_requirements_write ON public.community_level_requirements FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')))
  WITH CHECK (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')));
--> statement-breakpoint
ALTER TABLE public.community_channel_points_rules ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_channel_points_rules_select ON public.community_channel_points_rules FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_channel_points_rules_write ON public.community_channel_points_rules FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')))
  WITH CHECK (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')));
--> statement-breakpoint
ALTER TABLE public.community_custom_point_actions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_custom_point_actions_select ON public.community_custom_point_actions FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_custom_point_actions_write ON public.community_custom_point_actions FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')))
  WITH CHECK (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')));
--> statement-breakpoint
ALTER TABLE public.community_point_rewards ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_point_rewards_select ON public.community_point_rewards FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_point_rewards_write ON public.community_point_rewards FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')))
  WITH CHECK (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')));
--> statement-breakpoint
ALTER TABLE public.community_journey_steps ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_journey_steps_select ON public.community_journey_steps FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_journey_steps_write ON public.community_journey_steps FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')))
  WITH CHECK (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')));
--> statement-breakpoint
ALTER TABLE public.community_apps ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_apps_select ON public.community_apps FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_apps_write ON public.community_apps FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')))
  WITH CHECK (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')));
--> statement-breakpoint
ALTER TABLE public.community_app_tiers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_app_tiers_select ON public.community_app_tiers FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_app_tiers_write ON public.community_app_tiers FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')))
  WITH CHECK (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')));
--> statement-breakpoint

-- ── Row-level security: members' rows ───────────────────────────────────────────────────────────────────────────
-- Written by the portal's functions (app_service); the team reads them with Community.
ALTER TABLE public.community_event_replay_watches ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_event_replay_watches_select ON public.community_event_replay_watches FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
ALTER TABLE public.community_app_state ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_app_state_select ON public.community_app_state FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
ALTER TABLE public.community_app_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_app_events_select ON public.community_app_events FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
-- Rewards and journey steps: automatic ones come from the portal's functions; the team may also give ('manual', as
-- themselves) and take them away.
ALTER TABLE public.community_member_rewards ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_member_rewards_select ON public.community_member_rewards FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_member_rewards_manual ON public.community_member_rewards FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate'))
    AND grant_source = 'manual' AND granted_by = (SELECT auth.uid()));
--> statement-breakpoint
CREATE POLICY community_member_rewards_delete ON public.community_member_rewards FOR DELETE TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')));
--> statement-breakpoint
ALTER TABLE public.community_member_journey_progress ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_member_journey_progress_select ON public.community_member_journey_progress FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_member_journey_progress_manual ON public.community_member_journey_progress FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate'))
    AND completed_source = 'manual' AND completed_by = (SELECT auth.uid()));
--> statement-breakpoint
CREATE POLICY community_member_journey_progress_delete ON public.community_member_journey_progress FOR DELETE TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')));
--> statement-breakpoint
-- Attendance the team marks by hand (Zoom / Meet events, bulk marking): only 'manual' rows, as themselves. The room's
-- heartbeat and Join clicks stay the portal's own.
CREATE POLICY community_event_attendance_manual_insert ON public.community_event_attendance FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate'))
    AND source = 'manual' AND marked_by = (SELECT auth.uid()));
--> statement-breakpoint
CREATE POLICY community_event_attendance_manual_update ON public.community_event_attendance FOR UPDATE TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate'))
    AND source = 'manual')
  WITH CHECK (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate'))
    AND source = 'manual' AND marked_by = (SELECT auth.uid()));
--> statement-breakpoint
CREATE POLICY community_event_attendance_manual_delete ON public.community_event_attendance FOR DELETE TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate'))
    AND source = 'manual');
--> statement-breakpoint

-- Signed-out visitors read nothing (the portal goes through app_service's functions).
REVOKE ALL ON public.community_level_requirements, public.community_channel_points_rules, public.community_custom_point_actions,
  public.community_event_replay_watches, public.community_point_rewards, public.community_member_rewards, public.community_journey_steps,
  public.community_member_journey_progress, public.community_apps, public.community_app_tiers, public.community_app_state,
  public.community_app_events FROM anon;
--> statement-breakpoint

-- ── Audit and updated_at ────────────────────────────────────────────────────────────────────────────────────────
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_level_requirements FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_channel_points_rules FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_custom_point_actions FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_point_rewards FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_member_rewards FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_journey_steps FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_member_journey_progress FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_apps FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_app_tiers FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
-- Hand-marked attendance only (the heartbeat's rows would flood the log).
CREATE TRIGGER audit_manual_insert AFTER INSERT ON public.community_event_attendance FOR EACH ROW
  WHEN (NEW.source = 'manual') EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit_manual_update AFTER UPDATE ON public.community_event_attendance FOR EACH ROW
  WHEN (OLD.source = 'manual' OR NEW.source = 'manual') EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit_manual_delete AFTER DELETE ON public.community_event_attendance FOR EACH ROW
  WHEN (OLD.source = 'manual') EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_level_requirements FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_channel_points_rules FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_custom_point_actions FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_point_rewards FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_journey_steps FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_apps FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_app_state FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint

-- ── Same-portal checks ──────────────────────────────────────────────────────────────────────────────────────────
-- What a level step or an automatic journey step points at, and its numbers: null when fine, else what's wrong.
CREATE FUNCTION app.step_config_problem(p_portal uuid, p_kind text, p_config jsonb) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uuid constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_count text := p_config ->> 'count';
  v_days text := p_config ->> 'days';
BEGIN
  IF v_count IS NOT NULL AND (v_count !~ '^[0-9]{1,6}$' OR v_count::int NOT BETWEEN 1 AND 100000) THEN RETURN 'count must be 1 to 100000'; END IF;
  IF p_kind = 'module_completed' THEN
    IF coalesce(p_config ->> 'module_id', '') !~ v_uuid OR NOT EXISTS (
        SELECT 1 FROM public.course_modules m JOIN public.courses c ON c.id = m.course_id
        WHERE m.id = (p_config ->> 'module_id')::uuid AND c.portal_id = p_portal) THEN RETURN 'module not in this portal'; END IF;
  ELSIF p_kind = 'course_completed' THEN
    IF coalesce(p_config ->> 'course_id', '') !~ v_uuid OR NOT EXISTS (
        SELECT 1 FROM public.courses c WHERE c.id = (p_config ->> 'course_id')::uuid AND c.portal_id = p_portal) THEN RETURN 'course not in this portal'; END IF;
  ELSIF p_kind = 'lesson_completed' THEN
    IF coalesce(p_config ->> 'lesson_id', '') !~ v_uuid OR NOT EXISTS (
        SELECT 1 FROM public.course_lessons l JOIN public.courses c ON c.id = l.course_id
        WHERE l.id = (p_config ->> 'lesson_id')::uuid AND c.portal_id = p_portal) THEN RETURN 'lesson not in this portal'; END IF;
  ELSIF p_kind = 'channel_post_count' THEN
    IF coalesce(p_config ->> 'channel_id', '') !~ v_uuid OR NOT EXISTS (
        SELECT 1 FROM public.community_channels ch JOIN public.communities cm ON cm.id = ch.community_id
        WHERE ch.id = (p_config ->> 'channel_id')::uuid AND cm.portal_id = p_portal) THEN RETURN 'channel not in this portal'; END IF;
  ELSIF p_kind IN ('checkin_streak', 'activity_streak') THEN
    IF v_days IS NULL OR v_days !~ '^[0-9]{1,4}$' OR v_days::int NOT BETWEEN 1 AND 3650 THEN RETURN 'days must be 1 to 3650'; END IF;
  ELSIF p_kind = 'challenge_completed' THEN
    IF p_config ? 'challenge_id' AND (coalesce(p_config ->> 'challenge_id', '') !~ v_uuid OR NOT EXISTS (
        SELECT 1 FROM public.community_challenges ch WHERE ch.id = (p_config ->> 'challenge_id')::uuid AND ch.portal_id = p_portal)) THEN
      RETURN 'challenge not in this portal';
    END IF;
  ELSIF p_kind = 'custom_action' THEN
    IF coalesce(p_config ->> 'action_key', '') !~ '^[a-z0-9][a-z0-9_]{1,39}$' THEN RETURN 'action_key is required'; END IF;
  ELSIF p_kind = 'app_event' THEN
    IF coalesce(p_config ->> 'event_key', '') !~ '^[a-z0-9_.:-]{1,60}$' THEN RETURN 'event_key is required'; END IF;
    IF p_config ? 'app_id' AND (coalesce(p_config ->> 'app_id', '') !~ v_uuid OR NOT EXISTS (
        SELECT 1 FROM public.community_apps a WHERE a.id = (p_config ->> 'app_id')::uuid AND a.portal_id = p_portal)) THEN
      RETURN 'app not in this portal';
    END IF;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.step_config_problem(uuid, text, jsonb) FROM public, anon, authenticated;
--> statement-breakpoint
-- Every new reference is to something of the row's own portal (and so its own account). Each table's fields are read
-- only in its own branch: PL/pgSQL resolves NEW's fields when a statement runs.
CREATE FUNCTION app.growth_ref_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_problem text; v_portal uuid;
BEGIN
  IF TG_TABLE_NAME IN ('community_levels', 'community_journey_steps') THEN
    IF NEW.required_tier_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.community_tiers t WHERE t.id = NEW.required_tier_id AND t.portal_id = NEW.portal_id) THEN
      RAISE EXCEPTION 'tier not in this portal' USING ERRCODE = '23503';
    END IF;
  END IF;
  IF TG_TABLE_NAME = 'community_level_requirements' THEN
    v_problem := app.step_config_problem(NEW.portal_id, NEW.kind, NEW.config);
  ELSIF TG_TABLE_NAME = 'community_journey_steps' THEN
    IF NEW.rule_kind IS NOT NULL THEN v_problem := app.step_config_problem(NEW.portal_id, NEW.rule_kind, NEW.rule_config); END IF;
  ELSIF TG_TABLE_NAME = 'community_channel_points_rules' THEN
    IF NOT EXISTS (SELECT 1 FROM public.community_channels ch JOIN public.communities cm ON cm.id = ch.community_id
                   WHERE ch.id = NEW.channel_id AND cm.portal_id = NEW.portal_id AND cm.sub_account_id = NEW.sub_account_id) THEN
      RAISE EXCEPTION 'channel not in this portal' USING ERRCODE = '23503';
    END IF;
  ELSIF TG_TABLE_NAME = 'community_point_rewards' THEN
    IF NEW.badge_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.community_badges b WHERE b.id = NEW.badge_id AND b.portal_id = NEW.portal_id) THEN
      RAISE EXCEPTION 'badge not in this portal' USING ERRCODE = '23503';
    END IF;
    IF NEW.channel_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.community_channels ch JOIN public.communities cm ON cm.id = ch.community_id
                                                  WHERE ch.id = NEW.channel_id AND cm.portal_id = NEW.portal_id) THEN
      RAISE EXCEPTION 'channel not in this portal' USING ERRCODE = '23503';
    END IF;
    IF NEW.lesson_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.course_lessons l JOIN public.courses c ON c.id = l.course_id
                                                 WHERE l.id = NEW.lesson_id AND c.portal_id = NEW.portal_id) THEN
      RAISE EXCEPTION 'lesson not in this portal' USING ERRCODE = '23503';
    END IF;
  ELSIF TG_TABLE_NAME = 'community_channels' THEN
    IF cardinality(NEW.read_tier_ids) > 0 THEN
      SELECT cm.portal_id INTO v_portal FROM public.communities cm WHERE cm.id = NEW.community_id;
      IF EXISTS (SELECT 1 FROM unnest(NEW.read_tier_ids) x(id)
                 WHERE NOT EXISTS (SELECT 1 FROM public.community_tiers t WHERE t.id = x.id AND t.portal_id = v_portal)) THEN
        RAISE EXCEPTION 'tier not in this portal' USING ERRCODE = '23503';
      END IF;
    END IF;
  END IF;
  IF v_problem IS NOT NULL THEN RAISE EXCEPTION '%', v_problem USING ERRCODE = '22023'; END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.growth_ref_check() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER growth_ref_check BEFORE INSERT OR UPDATE OF required_tier_id, portal_id ON public.community_levels
  FOR EACH ROW EXECUTE FUNCTION app.growth_ref_check();
--> statement-breakpoint
CREATE TRIGGER growth_ref_check BEFORE INSERT OR UPDATE OF kind, config, portal_id ON public.community_level_requirements
  FOR EACH ROW EXECUTE FUNCTION app.growth_ref_check();
--> statement-breakpoint
CREATE TRIGGER growth_ref_check BEFORE INSERT OR UPDATE OF required_tier_id, rule_kind, rule_config, portal_id ON public.community_journey_steps
  FOR EACH ROW EXECUTE FUNCTION app.growth_ref_check();
--> statement-breakpoint
CREATE TRIGGER growth_ref_check BEFORE INSERT OR UPDATE OF channel_id, portal_id ON public.community_channel_points_rules
  FOR EACH ROW EXECUTE FUNCTION app.growth_ref_check();
--> statement-breakpoint
CREATE TRIGGER growth_ref_check BEFORE INSERT OR UPDATE OF badge_id, channel_id, lesson_id, portal_id ON public.community_point_rewards
  FOR EACH ROW EXECUTE FUNCTION app.growth_ref_check();
--> statement-breakpoint
CREATE TRIGGER growth_ref_check BEFORE INSERT OR UPDATE OF read_tier_ids, community_id ON public.community_channels
  FOR EACH ROW EXECUTE FUNCTION app.growth_ref_check();
--> statement-breakpoint
-- A tier listed in a channel's read_tier_ids goes from the list when the tier is deleted.
CREATE FUNCTION app.channel_read_tiers_forget() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.community_channels SET read_tier_ids = array_remove(read_tier_ids, OLD.id)
  WHERE sub_account_id = OLD.sub_account_id AND OLD.id = ANY (read_tier_ids);
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.channel_read_tiers_forget() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER channel_read_tiers_forget AFTER DELETE ON public.community_tiers FOR EACH ROW EXECUTE FUNCTION app.channel_read_tiers_forget();
--> statement-breakpoint

-- ── Points rules ────────────────────────────────────────────────────────────────────────────────────────────────
-- 1451's nine, unchanged, then the four new ones. Nothing awards the new keys yet (their phases do).
CREATE OR REPLACE FUNCTION app.points_rule_defaults() RETURNS TABLE (rule_key text, label text, points int, daily_cap int, enabled boolean, sort int)
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  VALUES ('post', 'Write a post', 2, NULL::int, true, 1), ('comment', 'Write a comment', 1, NULL, true, 2),
    ('like_received', 'Get a like on your post or comment', 1, NULL, true, 3), ('lesson_completed', 'Finish a lesson', 1, NULL, true, 4),
    ('daily_check_in', 'Check in for the day', 1, NULL, true, 5), ('event_rsvp', 'RSVP to an event', 1, NULL, true, 6),
    ('event_attended', 'Join a live event', 5, NULL, true, 7), ('challenge_task_done', 'Finish a challenge task', 2, NULL, true, 8),
    ('challenge_completed', 'Complete a challenge', 10, NULL, true, 9),
    ('intro_post', 'Write your introduction post', 5, NULL, true, 10), ('module_completed', 'Finish a module', 3, NULL, true, 11),
    ('course_completed', 'Finish a course', 10, NULL, true, 12), ('replay_watched', 'Watch an event replay', 2, NULL, true, 13);
$$;
--> statement-breakpoint

-- ── Hybrid and paid-programme levels ────────────────────────────────────────────────────────────────────────────
-- Whether a member holds a tier, or a higher one, in a portal.
CREATE FUNCTION app.holds_tier(p_portal uuid, p_contact uuid, p_tier uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((SELECT mine.rank >= need.rank
                   FROM public.community_tiers need, public.community_tiers mine
                   WHERE need.id = p_tier AND need.portal_id = p_portal AND mine.id = app.member_tier(p_portal, p_contact)), false);
$$;
--> statement-breakpoint
-- Whether a member meets one step (a level's requirement, or an automatic journey step). Progress that only grows
-- (longest streaks, attendance, completions) keeps a met step met. 'custom_action' counts the ledger's 'custom:<key>'
-- rows; 'app_event' counts the member's community_app_events.
CREATE FUNCTION app.level_requirement_met(p_portal uuid, p_contact uuid, p_kind text, p_config jsonb) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_count int := coalesce(nullif(p_config ->> 'count', '')::int, 1); v_days int;
BEGIN
  IF app.step_config_problem(p_portal, p_kind, p_config) IS NOT NULL THEN RETURN false; END IF;
  IF p_kind = 'lesson_completed' THEN
    RETURN EXISTS (SELECT 1 FROM public.lesson_progress lp JOIN public.course_enrollments e ON e.id = lp.enrollment_id
                   WHERE e.contact_id = p_contact AND lp.lesson_id = (p_config ->> 'lesson_id')::uuid);
  ELSIF p_kind IN ('module_completed', 'course_completed') THEN
    RETURN EXISTS (SELECT 1 FROM public.course_lessons l
                   WHERE CASE WHEN p_kind = 'module_completed' THEN l.module_id = (p_config ->> 'module_id')::uuid
                              ELSE l.course_id = (p_config ->> 'course_id')::uuid END)
      AND NOT EXISTS (
        SELECT 1 FROM public.course_lessons l
        WHERE CASE WHEN p_kind = 'module_completed' THEN l.module_id = (p_config ->> 'module_id')::uuid
                   ELSE l.course_id = (p_config ->> 'course_id')::uuid END
          AND NOT EXISTS (SELECT 1 FROM public.lesson_progress lp JOIN public.course_enrollments e ON e.id = lp.enrollment_id
                          WHERE e.contact_id = p_contact AND lp.lesson_id = l.id));
  ELSIF p_kind = 'channel_post_count' THEN
    RETURN (SELECT count(*) FROM public.community_posts p
            WHERE p.channel_id = (p_config ->> 'channel_id')::uuid AND p.author_contact_id = p_contact) >= v_count;
  ELSIF p_kind IN ('checkin_streak', 'activity_streak') THEN
    v_days := (p_config ->> 'days')::int;
    RETURN coalesce((SELECT s.longest FROM public.community_member_streaks s
                     WHERE s.portal_id = p_portal AND s.contact_id = p_contact
                       AND s.kind = CASE WHEN p_kind = 'checkin_streak' THEN 'checkin' ELSE 'activity' END), 0) >= v_days;
  ELSIF p_kind = 'events_attended' THEN
    RETURN (SELECT count(*) FROM public.community_event_attendance a
            JOIN public.community_events ev ON ev.id = a.event_id JOIN public.communities cm ON cm.id = ev.community_id
            WHERE a.contact_id = p_contact AND cm.portal_id = p_portal AND (a.seconds >= 120 OR a.source <> 'youtube_live')) >= v_count;
  ELSIF p_kind = 'challenge_completed' THEN
    RETURN (SELECT count(*) FROM public.community_challenge_members m JOIN public.community_challenges ch ON ch.id = m.challenge_id
            WHERE m.contact_id = p_contact AND m.completed_at IS NOT NULL AND ch.portal_id = p_portal
              AND (NOT p_config ? 'challenge_id' OR ch.id = (p_config ->> 'challenge_id')::uuid)) >= v_count;
  ELSIF p_kind = 'custom_action' THEN
    RETURN (SELECT count(*) FROM public.community_points_ledger l
            WHERE l.portal_id = p_portal AND l.contact_id = p_contact AND l.rule_key = 'custom:' || (p_config ->> 'action_key') AND l.points > 0) >= v_count;
  ELSIF p_kind = 'app_event' THEN
    RETURN (SELECT count(*) FROM public.community_app_events e JOIN public.community_apps a ON a.id = e.app_id
            WHERE e.contact_id = p_contact AND a.portal_id = p_portal AND e.event_key = p_config ->> 'event_key'
              AND (NOT p_config ? 'app_id' OR a.id = (p_config ->> 'app_id')::uuid)) >= v_count;
  END IF;
  RETURN false;
END; $$;
--> statement-breakpoint
-- 1451's, now leaving out gated levels (other than plain points, or with a required tier): points alone never reach
-- them. A portal without gated levels (every portal today) gets exactly what it got before.
CREATE OR REPLACE FUNCTION app.portal_level(p_portal uuid, p_points int) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((SELECT max(l.level) FROM public.community_levels l
                   WHERE l.portal_id = p_portal AND l.min_points <= coalesce(p_points, 0)
                     AND l.unlock_mode = 'points' AND l.required_tier_id IS NULL),
    app.default_level(coalesce(p_points, 0)));
$$;
--> statement-breakpoint
-- The highest gated level a member has reached in a portal (1 when none): 'points' with a tier needs the points and
-- the tier; 'steps' every requirement (at least one); 'both' the points and every requirement; any required tier.
CREATE FUNCTION app.member_gated_level(p_portal uuid, p_contact uuid) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(max(l.level), 1) FROM public.community_levels l
  WHERE l.portal_id = p_portal AND (l.unlock_mode <> 'points' OR l.required_tier_id IS NOT NULL)
    AND (l.unlock_mode = 'steps'
         OR coalesce((SELECT t.points FROM public.community_points_totals t WHERE t.portal_id = p_portal AND t.contact_id = p_contact), 0) >= l.min_points)
    AND (l.unlock_mode = 'points' OR (
          EXISTS (SELECT 1 FROM public.community_level_requirements r WHERE r.level_id = l.id)
          AND NOT EXISTS (SELECT 1 FROM public.community_level_requirements r
                          WHERE r.level_id = l.id AND NOT app.level_requirement_met(p_portal, p_contact, r.kind, r.config))))
    AND (l.required_tier_id IS NULL OR app.holds_tier(p_portal, p_contact, l.required_tier_id));
$$;
--> statement-breakpoint
-- A member's level in a portal: by points, raised (never lowered) by the gated levels they reached.
CREATE FUNCTION app.member_level(p_portal uuid, p_contact uuid) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT greatest(
    app.portal_level(p_portal, coalesce((SELECT t.points FROM public.community_points_totals t WHERE t.portal_id = p_portal AND t.contact_id = p_contact), 0)),
    app.member_gated_level(p_portal, p_contact));
$$;
--> statement-breakpoint
-- 1451's: today's level (points, raised by gated levels of the portal in view) or the grandfathered one, whichever is higher.
CREATE OR REPLACE FUNCTION app.member_unlock_level(p_sub_account_id uuid, p_contact_id uuid) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT greatest(app.community_level(app.student_points(p_sub_account_id, p_contact_id)),
    CASE WHEN app.current_portal() IS NULL THEN 1 ELSE app.member_gated_level(app.current_portal(), p_contact_id) END,
    coalesce((SELECT max(g.level) FROM public.community_points_grandfather g
              WHERE g.sub_account_id = p_sub_account_id AND g.contact_id = p_contact_id AND app.in_portal(g.portal_id)), 1));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.holds_tier(uuid, uuid, uuid), app.level_requirement_met(uuid, uuid, text, jsonb),
  app.member_gated_level(uuid, uuid), app.member_level(uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.holds_tier(uuid, uuid, uuid), app.level_requirement_met(uuid, uuid, text, jsonb),
  app.member_gated_level(uuid, uuid), app.member_level(uuid, uuid) TO app_service;
--> statement-breakpoint

-- ── One daily check-in ──────────────────────────────────────────────────────────────────────────────────────────
-- A member's check-in for the day on the account's clock, from the button, a check-in channel's post or a mini app:
-- the first one of the day is recorded (with its source), keeps the check-in streak and gives 'daily_check_in' once;
-- every later one that day, from any source, changes nothing.
CREATE FUNCTION app.record_checkin(p_portal uuid, p_contact uuid, p_source text, p_at timestamptz DEFAULT now()) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE p record; v_today date; v_n int; v_streak int; v_pts int := 0;
BEGIN
  IF p_source NOT IN ('button', 'channel_post', 'app_event') THEN RAISE EXCEPTION 'unknown check-in source' USING ERRCODE = '22023'; END IF;
  SELECT po.id, po.sub_account_id, s.agency_id INTO p FROM public.portals po JOIN public.sub_accounts s ON s.id = po.sub_account_id WHERE po.id = p_portal;
  IF NOT FOUND OR p_contact IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'none'); END IF;
  IF EXISTS (SELECT 1 FROM public.community_engagement_settings s WHERE s.portal_id = p_portal AND NOT s.checkins_enabled) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'off');
  END IF;
  v_today := app.account_day(p.sub_account_id, p_at);
  INSERT INTO public.community_checkins (agency_id, sub_account_id, portal_id, contact_id, day, source)
  VALUES (p.agency_id, p.sub_account_id, p_portal, p_contact, v_today, p_source) ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n > 0 THEN
    v_streak := app.bump_streak(p.agency_id, p.sub_account_id, p_portal, p_contact, 'checkin', v_today);
    v_pts := app.points_award(p_portal, p_contact, 'daily_check_in', 'checkin', NULL, v_today::text, p_at);
    PERFORM app.award_auto_badges(p_portal, p_contact);
  ELSE
    v_streak := coalesce((SELECT s.current FROM public.community_member_streaks s WHERE s.portal_id = p_portal AND s.contact_id = p_contact AND s.kind = 'checkin'), 1);
  END IF;
  RETURN jsonb_build_object('ok', true, 'new', v_n > 0, 'points', v_pts, 'streak', v_streak);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.record_checkin(uuid, uuid, text, timestamptz) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.record_checkin(uuid, uuid, text, timestamptz) TO app_service;
--> statement-breakpoint
-- 1451's button, now through app.record_checkin (same answers).
CREATE OR REPLACE FUNCTION app.student_checkin(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN NULL; END IF;
  RETURN app.record_checkin(app.portal_or_first(p_sub_account_id), p_contact_id, 'button');
END; $$;
--> statement-breakpoint
-- A member's post in a channel whose points rule counts as a check-in checks them in (once a day, as above).
CREATE FUNCTION app.checkin_on_channel_post() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_portal uuid;
BEGIN
  IF NEW.author_contact_id IS NULL THEN RETURN NULL; END IF;
  SELECT r.portal_id INTO v_portal FROM public.community_channel_points_rules r
  WHERE r.channel_id = NEW.channel_id AND r.enabled AND r.counts_as_checkin;
  IF FOUND THEN PERFORM app.record_checkin(v_portal, NEW.author_contact_id, 'channel_post', NEW.created_at); END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.checkin_on_channel_post() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER checkin_on_channel_post AFTER INSERT ON public.community_posts FOR EACH ROW EXECUTE FUNCTION app.checkin_on_channel_post();
