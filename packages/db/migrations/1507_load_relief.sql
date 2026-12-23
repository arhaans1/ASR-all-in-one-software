-- Less work for the database when nothing is wrong with it, and less harm when it's busy (docs/ARCHITECTURE.md "Time
-- limits" and "The tick's schedule").

-- pg_cron adds a row to cron.job_run_details on every run and never removes one (32,000 rows after three weeks of the
-- every-minute tick), and updates it twice as the run goes on. Keeps 3 days of this log; no other table is touched.
-- A batch per run, so the first ones don't hold anything up either. Runs as the database's owner: nobody else may call it.
CREATE OR REPLACE FUNCTION app.prune_cron_history(p_keep_days int DEFAULT 3, p_limit int DEFAULT 5000) RETURNS int
LANGUAGE plpgsql VOLATILE SET search_path = '' AS $$
DECLARE v_n int;
BEGIN
  IF to_regclass('cron.job_run_details') IS NULL THEN RETURN 0; END IF;
  EXECUTE 'DELETE FROM cron.job_run_details WHERE runid IN (
      SELECT d.runid FROM cron.job_run_details d WHERE coalesce(d.end_time, d.start_time) < now() - make_interval(days => $1)
      ORDER BY d.runid LIMIT $2)'
    USING greatest(p_keep_days, 1), greatest(1, least(p_limit, 20000));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.prune_cron_history(int, int) FROM public, anon, authenticated;
--> statement-breakpoint
-- Hourly, away from the top of the hour (scheduling a name again replaces it). Only where pg_cron is installed.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('asr-cron-history-prune', '41 * * * *', 'SELECT app.prune_cron_history()');
  END IF;
END; $$;
--> statement-breakpoint
-- The app's login: a statement or an idle transaction can't hold one of the few connections for longer than this, whatever
-- code opened it. withUser / withAnon / withService set shorter ones for each transaction (packages/db/src/client.ts).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_server') THEN
    ALTER ROLE app_server SET statement_timeout = '60s';
    ALTER ROLE app_server SET idle_in_transaction_session_timeout = '60s';
  END IF;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'app_server keeps its settings: this login may not change them';
END; $$;
--> statement-breakpoint
-- What a member's portal shows about their points and level (1497), with the same answer: the portal's levels are read once
-- instead of seven times (packages/db/test/load-relief.test.ts compares the two).
CREATE OR REPLACE FUNCTION app.student_engagement(p_sub_account_id uuid, p_contact_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_portal uuid := app.portal_or_first(p_sub_account_id);
  v_today date := app.account_day(p_sub_account_id, now());
  v_total int; v_level int; v_seen int; st record;
  v_levels jsonb; v_this jsonb; v_next jsonb;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN NULL; END IF;
  v_total := coalesce((SELECT t.points FROM public.community_points_totals t WHERE t.portal_id = v_portal AND t.contact_id = p_contact_id), 0);
  v_level := app.member_level(v_portal, p_contact_id);
  v_seen := coalesce((SELECT b.last_level_seen FROM public.community_leaderboard_prefs b WHERE b.portal_id = v_portal AND b.contact_id = p_contact_id), 1);
  SELECT coalesce(s.checkins_enabled, true) AS checkins, coalesce(s.effort_only_mode, false) AS effort_only, s.effort_only_notice AS notice INTO st
  FROM (SELECT 1) one LEFT JOIN public.community_engagement_settings s ON s.portal_id = v_portal;
  -- The portal's levels once; this used to be read seven times, below.
  SELECT coalesce(jsonb_agg(to_jsonb(l) ORDER BY l.level), '[]'::jsonb) INTO v_levels FROM app.portal_level_info(v_portal) l;
  SELECT l INTO v_this FROM jsonb_array_elements(v_levels) l WHERE (l ->> 'level')::int = v_level;
  SELECT l INTO v_next FROM jsonb_array_elements(v_levels) l WHERE (l ->> 'level')::int > v_level ORDER BY (l ->> 'level')::int LIMIT 1;
  RETURN jsonb_build_object(
    'portal_id', v_portal, 'today', v_today,
    'timezone', coalesce((SELECT nullif(s.timezone, '') FROM public.sub_accounts s WHERE s.id = p_sub_account_id), 'Asia/Kolkata'),
    'points', v_total, 'level', v_level,
    'earns', NOT EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = p_contact_id AND c.team_user_id IS NOT NULL AND c.source IS NOT DISTINCT FROM 'team'),
    'level_name', v_this -> 'name',
    'level_icon', v_this -> 'icon',
    'level_from', v_this -> 'min_points',
    -- The very next level, however it unlocks; `at` stays the points it needs (never below what they have, so a level by steps
    -- alone reads as no points to go).
    'next_level', CASE WHEN v_next IS NOT NULL THEN app.member_level_card(p_sub_account_id, v_portal, p_contact_id, (v_next ->> 'level')::int)
                    || jsonb_build_object('at', greatest((v_next ->> 'min_points')::int, v_total)) END,
    'level_badge', v_this -> 'badge',
    'level_badge_image_url', v_this -> 'badge_image_url',
    'levels_total', jsonb_array_length(v_levels),
    'this_week', coalesce((SELECT sum(d.points) FROM public.community_points_daily d WHERE d.portal_id = v_portal AND d.contact_id = p_contact_id
                           AND d.day >= app.board_since(p_sub_account_id, 'week')), 0),
    'rules', coalesce((SELECT jsonb_agg(jsonb_build_object('key', r.rule_key, 'label', r.label, 'points', r.points, 'daily_cap', r.daily_cap) ORDER BY r.sort)
      FROM app.portal_points_rules(v_portal) r WHERE r.enabled AND r.points > 0
        AND (r.rule_key <> 'daily_check_in' OR st.checkins)), '[]'::jsonb),
    'streaks', coalesce((SELECT jsonb_object_agg(s.kind, jsonb_build_object(
        'current', CASE WHEN s.last_day >= v_today - 1 THEN s.current ELSE 0 END, 'longest', s.longest, 'last_day', s.last_day))
      FROM public.community_member_streaks s WHERE s.portal_id = v_portal AND s.contact_id = p_contact_id), '{}'::jsonb),
    'checkins_enabled', st.checkins,
    'checked_in_today', EXISTS (SELECT 1 FROM public.community_checkins c WHERE c.portal_id = v_portal AND c.contact_id = p_contact_id AND c.day = v_today),
    'effort_only', st.effort_only,
    'effort_only_notice', CASE WHEN st.effort_only THEN st.notice END,
    'badges', coalesce((SELECT jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'description', b.description, 'icon', b.icon,
        'color', b.color, 'image_url', b.image_url, 'awarded_at', mb.created_at) ORDER BY mb.created_at DESC)
      FROM public.community_member_badges mb JOIN public.community_badges b ON b.id = mb.badge_id
      WHERE mb.portal_id = v_portal AND mb.contact_id = p_contact_id), '[]'::jsonb),
    'team', (SELECT jsonb_build_object('id', t.id, 'name', t.name, 'color', t.color, 'icon', t.icon) FROM public.community_team_members tm
             JOIN public.community_teams t ON t.id = tm.team_id WHERE tm.portal_id = v_portal AND tm.contact_id = p_contact_id),
    'hide_name', coalesce((SELECT b.hide_name FROM public.community_leaderboard_prefs b WHERE b.portal_id = v_portal AND b.contact_id = p_contact_id), false),
    'celebrate', jsonb_build_object(
      'level', CASE WHEN v_level > v_seen AND v_this IS NOT NULL THEN jsonb_build_object('level', v_this -> 'level', 'name', v_this -> 'name', 'icon', v_this -> 'icon',
          'badge', v_this -> 'badge', 'badge_image_url', v_this -> 'badge_image_url', 'reward', v_this -> 'reward') END,
      'badges', coalesce((SELECT jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'description', b.description, 'icon', b.icon, 'color', b.color,
          'image_url', b.image_url) ORDER BY mb.created_at)
        FROM public.community_member_badges mb JOIN public.community_badges b ON b.id = mb.badge_id
        WHERE mb.portal_id = v_portal AND mb.contact_id = p_contact_id AND mb.seen_at IS NULL), '[]'::jsonb)));
END; $function$;
