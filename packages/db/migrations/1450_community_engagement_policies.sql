-- Community Phases 4 and 5 (docs/COMMUNITY.md "Points", "Levels and badges", "Leaderboard", "Event RSVPs and live
-- rooms", "Challenges", "Engagement analytics"): row-level security, audit and updated_at for 1449's tables.
--
-- The team's settings (rules, levels, badges and who holds them, teams, the portal's engagement settings, challenges
-- and their tasks, live-room messages): read with Community; change with Community and managing the account or
-- "Moderate the community" (community.moderate), as community events. Members' own rows (points per day and in total,
-- streaks, check-ins, leaderboard settings, RSVPs, attendance, challenge progress, the upgrade funnel): read-only for
-- the team; written only by the portal's functions (app_service, after the signed student session) and triggers.
-- The points ledger: the team reads it and adds manual adjustments ('manual'); everything else is written by triggers.

-- ── The team's settings ──────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.community_points_rules ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_points_rules_select ON public.community_points_rules FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_points_rules_write ON public.community_points_rules FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')))
  WITH CHECK (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')));
--> statement-breakpoint
ALTER TABLE public.community_levels ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_levels_select ON public.community_levels FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_levels_write ON public.community_levels FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')))
  WITH CHECK (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')));
--> statement-breakpoint
ALTER TABLE public.community_badges ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_badges_select ON public.community_badges FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_badges_write ON public.community_badges FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')))
  WITH CHECK (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')));
--> statement-breakpoint
ALTER TABLE public.community_member_badges ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_member_badges_select ON public.community_member_badges FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_member_badges_write ON public.community_member_badges FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')))
  WITH CHECK (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')));
--> statement-breakpoint
ALTER TABLE public.community_teams ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_teams_select ON public.community_teams FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_teams_write ON public.community_teams FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')))
  WITH CHECK (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')));
--> statement-breakpoint
ALTER TABLE public.community_team_members ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_team_members_select ON public.community_team_members FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_team_members_write ON public.community_team_members FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')))
  WITH CHECK (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')));
--> statement-breakpoint
ALTER TABLE public.community_engagement_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_engagement_settings_select ON public.community_engagement_settings FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_engagement_settings_write ON public.community_engagement_settings FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')))
  WITH CHECK (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')));
--> statement-breakpoint
ALTER TABLE public.community_challenges ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_challenges_select ON public.community_challenges FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_challenges_write ON public.community_challenges FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')))
  WITH CHECK (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')));
--> statement-breakpoint
ALTER TABLE public.community_challenge_tasks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_challenge_tasks_select ON public.community_challenge_tasks FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_challenge_tasks_write ON public.community_challenge_tasks FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')))
  WITH CHECK (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')));
--> statement-breakpoint
-- Live-room chat: the team reads it, answers and hides messages, and writes as the team (no member as author).
ALTER TABLE public.community_event_messages ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_event_messages_select ON public.community_event_messages FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_event_messages_insert ON public.community_event_messages FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate'))
    AND contact_id IS NULL AND author_user_id = (SELECT auth.uid()));
--> statement-breakpoint
CREATE POLICY community_event_messages_update ON public.community_event_messages FOR UPDATE TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')))
  WITH CHECK (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')));
--> statement-breakpoint
CREATE POLICY community_event_messages_delete ON public.community_event_messages FOR DELETE TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate')));
--> statement-breakpoint

-- ── The points ledger ────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.community_points_ledger ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_points_ledger_select ON public.community_points_ledger FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_points_ledger_manual ON public.community_points_ledger FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate'))
    AND rule_key = 'manual' AND source_type = 'manual' AND created_by = (SELECT auth.uid()));
--> statement-breakpoint

-- ── Members' own rows: read-only for the team ────────────────────────────────────────────────────────────────────
ALTER TABLE public.community_points_daily ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_points_daily_select ON public.community_points_daily FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
ALTER TABLE public.community_points_totals ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_points_totals_select ON public.community_points_totals FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
ALTER TABLE public.community_points_grandfather ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_points_grandfather_select ON public.community_points_grandfather FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
ALTER TABLE public.community_member_streaks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_member_streaks_select ON public.community_member_streaks FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
ALTER TABLE public.community_checkins ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_checkins_select ON public.community_checkins FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
ALTER TABLE public.community_leaderboard_prefs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_leaderboard_prefs_select ON public.community_leaderboard_prefs FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
ALTER TABLE public.community_event_rsvps ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_event_rsvps_select ON public.community_event_rsvps FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
ALTER TABLE public.community_event_attendance ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_event_attendance_select ON public.community_event_attendance FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
ALTER TABLE public.community_challenge_members ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_challenge_members_select ON public.community_challenge_members FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
ALTER TABLE public.community_challenge_checkins ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_challenge_checkins_select ON public.community_challenge_checkins FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
ALTER TABLE public.community_funnel_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_funnel_events_select ON public.community_funnel_events FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
REVOKE ALL ON public.community_points_rules, public.community_points_ledger, public.community_points_daily, public.community_points_totals,
  public.community_points_grandfather, public.community_levels, public.community_badges, public.community_member_badges,
  public.community_member_streaks, public.community_checkins, public.community_teams, public.community_team_members,
  public.community_leaderboard_prefs, public.community_engagement_settings, public.community_event_rsvps,
  public.community_event_attendance, public.community_event_messages, public.community_challenges, public.community_challenge_tasks,
  public.community_challenge_members, public.community_challenge_checkins, public.community_funnel_events FROM anon;
--> statement-breakpoint

-- ── Audit and updated_at ─────────────────────────────────────────────────────────────────────────────────────────
-- The team's changes are audited; members' own activity (like likes and reads) isn't. The ledger: the team's manual
-- adjustments only. Live-room messages: the team's answers, hides and deletes.
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_points_rules FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_levels FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_badges FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_member_badges FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_teams FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_team_members FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_engagement_settings FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_challenges FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_challenge_tasks FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
-- The ledger's id is a bigint, so its audit row names the member (entity_id) and the change in metadata.
CREATE FUNCTION app.audit_points_manual() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.audit_log (agency_id, sub_account_id, actor_user_id, impersonator_user_id, action, entity_type, entity_id, metadata)
  VALUES (NEW.agency_id, NEW.sub_account_id, auth.uid(), app.impersonator_id(), 'insert', 'community_points_ledger', NEW.contact_id,
          jsonb_build_object('ledger_id', NEW.id, 'portal_id', NEW.portal_id, 'points', NEW.points, 'note', NEW.note));
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.audit_points_manual() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT ON public.community_points_ledger FOR EACH ROW WHEN (NEW.rule_key = 'manual') EXECUTE FUNCTION app.audit_points_manual();
--> statement-breakpoint
CREATE TRIGGER audit AFTER UPDATE OR DELETE ON public.community_event_messages FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_points_rules FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_points_totals FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_levels FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_badges FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_member_streaks FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_teams FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_leaderboard_prefs FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_engagement_settings FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_challenges FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_challenge_tasks FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint

-- ── Same-account checks ──────────────────────────────────────────────────────────────────────────────────────────
-- A member's badge is in its badge's portal; an event's (and the settings') replay channel is in the same account.
CREATE FUNCTION app.engagement_row_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_TABLE_NAME = 'community_member_badges' THEN
    SELECT b.portal_id INTO NEW.portal_id FROM public.community_badges b WHERE b.id = NEW.badge_id AND b.sub_account_id = NEW.sub_account_id;
  ELSIF NEW.replay_channel_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.community_channels ch JOIN public.communities cm ON cm.id = ch.community_id
      WHERE ch.id = NEW.replay_channel_id AND cm.sub_account_id = NEW.sub_account_id) THEN
    RAISE EXCEPTION 'replay channel not in this account' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.engagement_row_check() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER engagement_row_check BEFORE INSERT OR UPDATE OF badge_id ON public.community_member_badges FOR EACH ROW EXECUTE FUNCTION app.engagement_row_check();
--> statement-breakpoint
CREATE TRIGGER engagement_row_check BEFORE INSERT OR UPDATE OF replay_channel_id ON public.community_engagement_settings FOR EACH ROW EXECUTE FUNCTION app.engagement_row_check();
--> statement-breakpoint
CREATE TRIGGER engagement_row_check BEFORE INSERT OR UPDATE OF replay_channel_id ON public.community_events FOR EACH ROW EXECUTE FUNCTION app.engagement_row_check();
