-- Mini apps in the member portal (docs/COMMUNITY.md "Mini apps"). The team writes apps with its own session (RLS,
-- 1492); members have no Supabase session, so they open apps, save their state and send events only through these
-- functions, granted to app_service alone and called after the signed student session. Each checks the member's
-- access to the portal in view, that the app is published there, and the app's tiers.

-- ── Helpers (internal) ──────────────────────────────────────────────────────────────────────────────────────────
-- The published app (by id or slug) of the portal in view, for a member of it; a null row otherwise.
CREATE FUNCTION app.student_app_row(p_sub_account_id uuid, p_contact_id uuid, p_app text) RETURNS public.community_apps
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.* FROM public.community_apps a
  WHERE app.student_has_access(p_sub_account_id, p_contact_id)
    AND a.sub_account_id = p_sub_account_id AND a.portal_id = app.portal_or_first(p_sub_account_id) AND a.status = 'published'
    AND (a.slug = p_app OR a.id::text = p_app)
  LIMIT 1;
$$;
--> statement-breakpoint
-- Whether a member may open an app: no tiers chosen (every member), or they hold one of its tiers or a higher one.
CREATE FUNCTION app.community_app_unlocked(p_app_id uuid, p_portal uuid, p_contact_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT NOT EXISTS (SELECT 1 FROM public.community_app_tiers t WHERE t.app_id = p_app_id)
    OR EXISTS (SELECT 1 FROM public.community_app_tiers t WHERE t.app_id = p_app_id AND app.holds_tier(p_portal, p_contact_id, t.tier_id));
$$;
--> statement-breakpoint
-- What a member sees of an app in a list (and on its page when it's locked): no code, the tiers that open it.
CREATE FUNCTION app.community_app_card(a public.community_apps, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', a.id, 'slug', a.slug, 'name', a.name, 'description', a.description, 'icon', a.icon,
    'placements', to_jsonb(a.placements), 'version', a.version,
    'locked', NOT app.community_app_unlocked(a.id, a.portal_id, p_contact_id),
    'tiers', coalesce((SELECT jsonb_agg(jsonb_build_object('id', ct.id, 'name', ct.name) ORDER BY ct.rank, ct.name)
                       FROM public.community_app_tiers t JOIN public.community_tiers ct ON ct.id = t.tier_id WHERE t.app_id = a.id), '[]'::jsonb));
$$;
--> statement-breakpoint
-- A member's saved state in an app, as one object (key → value).
CREATE FUNCTION app.community_app_member_state(p_app_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((SELECT jsonb_object_agg(s.state_key, s.value) FROM public.community_app_state s
                   WHERE s.app_id = p_app_id AND s.contact_id = p_contact_id), '{}'::jsonb);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_app_row(uuid, uuid, text), app.community_app_unlocked(uuid, uuid, uuid),
  app.community_app_card(public.community_apps, uuid), app.community_app_member_state(uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint

-- ── The portal (app_service, after the signed student session) ──────────────────────────────────────────────────
-- The portal's published apps for a member, locked ones included (with the tiers that open them). p_placement
-- 'community' or 'courses' lists only the apps placed there; null lists them all. An app with no placements is
-- reached only by its link (a menu tab, a post).
CREATE FUNCTION app.student_apps(p_sub_account_id uuid, p_contact_id uuid, p_placement text DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN NULL ELSE
    coalesce((SELECT jsonb_agg(app.community_app_card(a, p_contact_id) ORDER BY lower(a.name), a.created_at)
      FROM public.community_apps a
      WHERE a.sub_account_id = p_sub_account_id AND a.portal_id = app.portal_or_first(p_sub_account_id) AND a.status = 'published'
        AND (p_placement IS NULL OR p_placement = ANY (a.placements))), '[]'::jsonb) END;
$$;
--> statement-breakpoint
-- One app (by slug or id) for a member: its card, and when it's open to them its code, allowed events and their saved
-- state. Null when there's no such published app in the portal in view.
CREATE FUNCTION app.student_app(p_sub_account_id uuid, p_contact_id uuid, p_app text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE a public.community_apps; v_card jsonb;
BEGIN
  a := app.student_app_row(p_sub_account_id, p_contact_id, p_app);
  IF a.id IS NULL THEN RETURN NULL; END IF;
  v_card := app.community_app_card(a, p_contact_id);
  IF (v_card ->> 'locked')::boolean THEN RETURN v_card; END IF;
  RETURN v_card || jsonb_build_object('html', a.html, 'css', a.css, 'js', a.js, 'allowed_events', to_jsonb(a.allowed_events),
    'state', app.community_app_member_state(a.id, p_contact_id),
    'checkins', NOT EXISTS (SELECT 1 FROM public.community_engagement_settings s WHERE s.portal_id = a.portal_id AND NOT s.checkins_enabled));
END; $$;
--> statement-breakpoint
-- A member's saved state in an app they can open, read again.
CREATE FUNCTION app.student_app_state(p_sub_account_id uuid, p_contact_id uuid, p_app_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE a public.community_apps;
BEGIN
  a := app.student_app_row(p_sub_account_id, p_contact_id, p_app_id::text);
  IF a.id IS NULL OR NOT app.community_app_unlocked(a.id, a.portal_id, p_contact_id) THEN RETURN NULL; END IF;
  RETURN app.community_app_member_state(a.id, p_contact_id);
END; $$;
--> statement-breakpoint
-- Saves one key of a member's state in an app (null removes it): keys like the table's check, 16 KB a value, at most
-- 100 keys a member in one app.
CREATE FUNCTION app.student_app_state_set(p_sub_account_id uuid, p_contact_id uuid, p_app_id uuid, p_key text, p_value jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE a public.community_apps;
BEGIN
  a := app.student_app_row(p_sub_account_id, p_contact_id, p_app_id::text);
  IF a.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_found'); END IF;
  IF NOT app.community_app_unlocked(a.id, a.portal_id, p_contact_id) THEN RETURN jsonb_build_object('ok', false, 'reason', 'locked'); END IF;
  IF p_key IS NULL OR p_key !~ '^[A-Za-z0-9_.:-]{1,80}$' THEN RETURN jsonb_build_object('ok', false, 'reason', 'bad_key'); END IF;
  IF p_value IS NULL OR p_value = 'null'::jsonb THEN
    DELETE FROM public.community_app_state s WHERE s.app_id = a.id AND s.contact_id = p_contact_id AND s.state_key = p_key;
    RETURN jsonb_build_object('ok', true);
  END IF;
  IF length(p_value::text) > 16384 THEN RETURN jsonb_build_object('ok', false, 'reason', 'too_big'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.community_app_state s WHERE s.app_id = a.id AND s.contact_id = p_contact_id AND s.state_key = p_key)
     AND (SELECT count(*) FROM public.community_app_state s WHERE s.app_id = a.id AND s.contact_id = p_contact_id) >= 100 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'too_many');
  END IF;
  INSERT INTO public.community_app_state (agency_id, sub_account_id, app_id, contact_id, state_key, value)
  VALUES (a.agency_id, a.sub_account_id, a.id, p_contact_id, p_key, p_value)
  ON CONFLICT (app_id, contact_id, state_key) DO UPDATE SET value = excluded.value;
  RETURN jsonb_build_object('ok', true);
END; $$;
--> statement-breakpoint
-- An event a member's app sent: only the app's allowed events, a JSON object payload (4,000 characters), at most 500
-- a member in one app a day (the account's clock). The event 'checkin' (when the app allows it) is the member's daily
-- check-in, through app.record_checkin: once a day across every mini app, check-in channel posts and the button,
-- recorded as an event once a day per app.
CREATE FUNCTION app.student_app_event(p_sub_account_id uuid, p_contact_id uuid, p_app_id uuid, p_event text, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE a public.community_apps; v_day date; v_payload jsonb := coalesce(p_payload, '{}'::jsonb); v_checkin jsonb;
BEGIN
  a := app.student_app_row(p_sub_account_id, p_contact_id, p_app_id::text);
  IF a.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_found'); END IF;
  IF NOT app.community_app_unlocked(a.id, a.portal_id, p_contact_id) THEN RETURN jsonb_build_object('ok', false, 'reason', 'locked'); END IF;
  IF p_event IS NULL OR NOT (p_event = ANY (a.allowed_events)) THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_allowed'); END IF;
  IF jsonb_typeof(v_payload) <> 'object' OR length(v_payload::text) > 4000 THEN RETURN jsonb_build_object('ok', false, 'reason', 'bad_payload'); END IF;
  v_day := app.account_day(a.sub_account_id, now());
  IF (SELECT count(*) FROM public.community_app_events e WHERE e.app_id = a.id AND e.contact_id = p_contact_id AND e.day = v_day) >= 500 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'limit');
  END IF;
  IF p_event = 'checkin' THEN
    IF NOT EXISTS (SELECT 1 FROM public.community_app_events e
                   WHERE e.app_id = a.id AND e.contact_id = p_contact_id AND e.event_key = 'checkin' AND e.day = v_day) THEN
      INSERT INTO public.community_app_events (agency_id, sub_account_id, app_id, contact_id, event_key, payload, day)
      VALUES (a.agency_id, a.sub_account_id, a.id, p_contact_id, p_event, v_payload, v_day);
    END IF;
    v_checkin := app.record_checkin(a.portal_id, p_contact_id, 'app_event');
    RETURN jsonb_build_object('ok', true, 'checkin', v_checkin);
  END IF;
  INSERT INTO public.community_app_events (agency_id, sub_account_id, app_id, contact_id, event_key, payload, day)
  VALUES (a.agency_id, a.sub_account_id, a.id, p_contact_id, p_event, v_payload, v_day);
  RETURN jsonb_build_object('ok', true);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_apps(uuid, uuid, text), app.student_app(uuid, uuid, text), app.student_app_state(uuid, uuid, uuid),
  app.student_app_state_set(uuid, uuid, uuid, text, jsonb), app.student_app_event(uuid, uuid, uuid, text, jsonb) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_apps(uuid, uuid, text), app.student_app(uuid, uuid, text), app.student_app_state(uuid, uuid, uuid),
  app.student_app_state_set(uuid, uuid, uuid, text, jsonb), app.student_app_event(uuid, uuid, uuid, text, jsonb) TO app_service;
