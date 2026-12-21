-- Google Ads and YouTube Ads reporting (docs/GOOGLE_ADS.md), modelled on Meta Ads. Read-only reporting through the
-- Google Ads API with ASR's own OAuth client (no Composio, no developer token). Two ways to connect:
--   * the agency connects ASR's Manager (MCC) account once (google_ads_connections) and assigns its client customer
--     accounts to client accounts (google_ads_accounts, source 'agency');
--   * a client account not under the MCC connects its own Google sign-in (google_ads_links) and picks its customer
--     accounts (source 'client'). Both show on the agency's Google Ads page.
-- Daily numbers (google_ads_daily_insights, google_ads_insights_sync) are written only by the sync (service role).

-- ── 1. Permissions (permissions-catalog.ts): the module, its sensitive manage key, the agency key and the section ──
INSERT INTO public.permissions (key, module, level, label, is_sensitive, superadmin_only) VALUES
  ('google_ads.view', 'google_ads', 'sub_account', 'Open Google Ads', false, false),
  ('google_ads.manage', 'google_ads', 'sub_account', 'Connect and change Google Ads', true, false),
  ('agency_google_ads.connect', 'agency_google_ads', 'agency', 'Connect Google Ads and link ad accounts', true, false),
  ('agency_sections.google_ads', 'agency_sections', 'agency', 'Google Ads', false, false)
ON CONFLICT (key) DO UPDATE SET module = excluded.module, level = excluded.level, label = excluded.label, is_sensitive = excluded.is_sensitive, superadmin_only = excluded.superadmin_only;
--> statement-breakpoint
-- Built-in roles, as SYSTEM_ROLES works them out: owners get everything; agency admins all but the agency connect key;
-- managers and account owners / admins both module keys; agency staff the non-sensitive view key.
INSERT INTO public.role_permissions (role_id, permission_key)
SELECT r.id, g.permission_key FROM (VALUES
  ('agency_owner', 'google_ads.view'), ('agency_owner', 'google_ads.manage'), ('agency_owner', 'agency_google_ads.connect'), ('agency_owner', 'agency_sections.google_ads'),
  ('agency_admin', 'google_ads.view'), ('agency_admin', 'google_ads.manage'), ('agency_admin', 'agency_sections.google_ads'),
  ('agency_manager', 'google_ads.view'), ('agency_manager', 'google_ads.manage'),
  ('agency_staff', 'google_ads.view'),
  ('sub_owner', 'google_ads.view'), ('sub_owner', 'google_ads.manage'),
  ('sub_admin', 'google_ads.view'), ('sub_admin', 'google_ads.manage')
) AS g(role_key, permission_key) JOIN public.roles r ON r.key = g.role_key AND r.is_system AND r.agency_id IS NULL
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Agencies' own versions of built-in roles: the new keys are known (not "New") where the built-in role has them, and on
-- wherever the version has the matching Meta Ads key (Google Ads follows Meta Ads).
UPDATE public.agency_role_edits e
SET base_permissions = (SELECT array_agg(DISTINCT x ORDER BY x) FROM unnest(e.base_permissions || coalesce((
      SELECT array_agg(rp.permission_key) FROM public.role_permissions rp
      WHERE rp.role_id = r.id AND rp.permission_key IN ('google_ads.view', 'google_ads.manage', 'agency_google_ads.connect', 'agency_sections.google_ads')), ARRAY[]::text[])) x),
    permissions = (SELECT array_agg(DISTINCT x ORDER BY x) FROM unnest(e.permissions
      || CASE WHEN 'meta_ads.view' = ANY (e.permissions) THEN ARRAY['google_ads.view'] ELSE ARRAY[]::text[] END
      || CASE WHEN 'meta_ads.manage' = ANY (e.permissions) THEN ARRAY['google_ads.manage'] ELSE ARRAY[]::text[] END
      || CASE WHEN 'agency_meta.connect' = ANY (e.permissions) THEN ARRAY['agency_google_ads.connect'] ELSE ARRAY[]::text[] END
      || CASE WHEN 'agency_sections.meta_ads' = ANY (e.permissions) THEN ARRAY['agency_sections.google_ads'] ELSE ARRAY[]::text[] END) x)
FROM public.roles r
WHERE r.id = e.role_id AND r.is_system;
--> statement-breakpoint
-- Agencies' custom roles and people given keys one by one: the Google Ads key next to each Meta Ads key they hold.
INSERT INTO public.role_permissions (role_id, permission_key)
SELECT rp.role_id, m.google_key FROM public.role_permissions rp
JOIN public.roles r ON r.id = rp.role_id AND NOT r.is_system
JOIN (VALUES ('meta_ads.view', 'google_ads.view'), ('meta_ads.manage', 'google_ads.manage'),
             ('agency_meta.connect', 'agency_google_ads.connect'), ('agency_sections.meta_ads', 'agency_sections.google_ads')) AS m(meta_key, google_key)
  ON m.meta_key = rp.permission_key
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO public.membership_overrides (membership_id, permission_key, effect)
SELECT o.membership_id, m.google_key, o.effect FROM public.membership_overrides o
JOIN (VALUES ('meta_ads.view', 'google_ads.view'), ('meta_ads.manage', 'google_ads.manage')) AS m(meta_key, google_key) ON m.meta_key = o.permission_key
ON CONFLICT (membership_id, permission_key) DO NOTHING;
--> statement-breakpoint
INSERT INTO public.features (key, label, gates, default_state) VALUES ('google_ads', 'Google Ads', 'google_ads', 'enabled')
ON CONFLICT (key) DO UPDATE SET label = excluded.label, gates = excluded.gates, default_state = excluded.default_state;
--> statement-breakpoint

-- ── 2. Who can connect ────────────────────────────────────────────────────────────────────────────────────────────
-- The agency's connection and linking its client accounts: the agency's owners (and a support grant, as
-- is_agency_owner), or an agency role with "Connect Google Ads and link ad accounts".
CREATE FUNCTION app.can_agency_google_ads(p_agency_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.is_agency_owner(p_agency_id) OR app.can_agency(p_agency_id, 'agency_google_ads.connect');
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.can_agency_google_ads(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.can_agency_google_ads(uuid) TO authenticated;
--> statement-breakpoint
-- A client account's own connection and linked accounts: the agency's Google Ads people, or, on a self-managed
-- account, the account's own admins (like app.can_client_meta).
CREATE FUNCTION app.can_client_google_ads(p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((
    SELECT app.can_agency_google_ads(s.agency_id) OR (s.management = 'self' AND app.can_manage_sub_account(s.id))
    FROM public.sub_accounts s WHERE s.id = p_sub_account_id), false);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.can_client_google_ads(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.can_client_google_ads(uuid) TO authenticated;
--> statement-breakpoint

-- ── 3. Connections and linked accounts ────────────────────────────────────────────────────────────────────────────
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.google_ads_connections FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.google_ads_connections FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.google_ads_connections ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.google_ads_connections FROM anon, authenticated;
--> statement-breakpoint
-- The refresh token is write-only: members see that a connection exists, who signed in and which manager account.
GRANT SELECT (agency_id, token_hint, google_email, login_customer_id, manager_name, created_by, created_at, updated_at), INSERT, UPDATE, DELETE
  ON public.google_ads_connections TO authenticated;
--> statement-breakpoint
CREATE POLICY google_ads_connections_select ON public.google_ads_connections FOR SELECT TO authenticated
  USING (app.is_agency_member(agency_id));
--> statement-breakpoint
CREATE POLICY google_ads_connections_write ON public.google_ads_connections FOR ALL TO authenticated
  USING (app.can_agency_google_ads(agency_id)) WITH CHECK (app.can_agency_google_ads(agency_id));
--> statement-breakpoint

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.google_ads_links FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.google_ads_links FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.google_ads_links ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.google_ads_links FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT (id, agency_id, sub_account_id, token_hint, google_email, created_by, created_at, updated_at), INSERT, UPDATE, DELETE
  ON public.google_ads_links TO authenticated;
--> statement-breakpoint
CREATE POLICY google_ads_links_select ON public.google_ads_links FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'google_ads') OR app.can_agency_google_ads(agency_id));
--> statement-breakpoint
CREATE POLICY google_ads_links_write ON public.google_ads_links FOR ALL TO authenticated
  USING (app.can_client_google_ads(sub_account_id)) WITH CHECK (app.can_client_google_ads(sub_account_id));
--> statement-breakpoint

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.google_ads_accounts FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.google_ads_accounts FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.google_ads_accounts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.google_ads_accounts FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.google_ads_accounts TO authenticated;
--> statement-breakpoint
-- The module reads; so does the agency's Google Ads page (every client's linked accounts, self-connected ones too).
CREATE POLICY google_ads_accounts_select ON public.google_ads_accounts FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'google_ads') OR app.can_agency_google_ads(agency_id));
--> statement-breakpoint
-- Linking: whoever may change the account's Google Ads; an account read through the agency's manager account only by
-- the agency's Google Ads people.
CREATE POLICY google_ads_accounts_write ON public.google_ads_accounts FOR ALL TO authenticated
  USING (app.can_client_google_ads(sub_account_id))
  WITH CHECK (app.can_client_google_ads(sub_account_id) AND (source = 'client' OR app.can_agency_google_ads(agency_id)));
--> statement-breakpoint

-- The agency's refresh token and manager account, for its Google Ads people (listing the manager's client accounts).
CREATE FUNCTION app.get_agency_google_ads_credentials(p_agency_id uuid)
RETURNS TABLE (encrypted_refresh_token text, login_customer_id text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.can_agency_google_ads(p_agency_id) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT c.encrypted_refresh_token, c.login_customer_id FROM public.google_ads_connections c WHERE c.agency_id = p_agency_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_agency_google_ads_credentials(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_agency_google_ads_credentials(uuid) TO authenticated;
--> statement-breakpoint
-- A client account's own refresh token, for whoever may change its Google Ads (listing the accounts it can link).
CREATE FUNCTION app.get_client_google_ads_credentials(p_sub_account_id uuid)
RETURNS TABLE (encrypted_refresh_token text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.can_client_google_ads(p_sub_account_id) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT l.encrypted_refresh_token FROM public.google_ads_links l
    WHERE l.sub_account_id = p_sub_account_id AND l.encrypted_refresh_token IS NOT NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_client_google_ads_credentials(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_client_google_ads_credentials(uuid) TO authenticated;
--> statement-breakpoint

-- ── 4. Daily insights ─────────────────────────────────────────────────────────────────────────────────────────────
-- Only the sync writes (its own replacing of days isn't audited row by row; a cascade or other delete is).
CREATE TRIGGER audit AFTER DELETE ON public.google_ads_daily_insights FOR EACH ROW
  WHEN (coalesce(current_setting('app.syncing', true), '') <> 'on') EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER DELETE ON public.google_ads_insights_sync FOR EACH ROW
  WHEN (coalesce(current_setting('app.syncing', true), '') <> 'on') EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.google_ads_insights_sync FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
ALTER TABLE public.google_ads_daily_insights ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.google_ads_insights_sync ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.google_ads_daily_insights FROM anon, authenticated;
--> statement-breakpoint
REVOKE ALL ON public.google_ads_insights_sync FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT ON public.google_ads_daily_insights TO authenticated;
--> statement-breakpoint
GRANT SELECT ON public.google_ads_insights_sync TO authenticated;
--> statement-breakpoint
-- Spend is a reporting number too: Reporting's "Ads to revenue" shows it next to leads, bookings and sales.
CREATE POLICY google_ads_daily_insights_select ON public.google_ads_daily_insights FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'google_ads') OR app.has_module(sub_account_id, 'reporting'));
--> statement-breakpoint
CREATE POLICY google_ads_insights_sync_select ON public.google_ads_insights_sync FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'google_ads') OR app.has_module(sub_account_id, 'reporting'));
--> statement-breakpoint

-- Linked accounts due a sync, with the refresh token and manager account each is read with. Due: never synced, recent
-- days older than p_min_age_minutes, or the backfill not finished; never before retry_at. p_accounts narrows it to
-- those linked accounts (google_ads_accounts.id): the app passes only accounts the person's own read returned.
CREATE FUNCTION app.google_ads_insights_due(p_limit int, p_accounts uuid[] DEFAULT NULL, p_min_age_minutes int DEFAULT 55)
RETURNS TABLE (
  account_id uuid, agency_id uuid, sub_account_id uuid, customer_id text, currency text, source text,
  login_customer_id text, encrypted_refresh_token text,
  synced_at timestamptz, backfilled_from date, backfill_done boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.id, a.agency_id, a.sub_account_id, a.customer_id, a.currency, a.source,
    CASE WHEN a.source = 'agency' THEN coalesce(a.login_customer_id, c.login_customer_id) ELSE a.login_customer_id END,
    CASE WHEN a.source = 'agency' THEN c.encrypted_refresh_token ELSE l.encrypted_refresh_token END,
    st.synced_at, st.backfilled_from, st.backfill_done_at IS NOT NULL
  FROM public.google_ads_accounts a
  JOIN public.sub_accounts s ON s.id = a.sub_account_id AND s.agency_id = a.agency_id AND s.deleted_at IS NULL
  LEFT JOIN public.google_ads_connections c ON c.agency_id = a.agency_id
  LEFT JOIN public.google_ads_links l ON l.sub_account_id = a.sub_account_id
  LEFT JOIN public.google_ads_insights_sync st ON st.sub_account_id = a.sub_account_id AND st.customer_id = a.customer_id
  WHERE (p_accounts IS NULL OR a.id = ANY (p_accounts))
    AND (st.retry_at IS NULL OR st.retry_at <= now())
    AND (st.synced_at IS NULL OR st.backfill_done_at IS NULL
      OR st.synced_at < now() - make_interval(mins => greatest(coalesce(p_min_age_minutes, 55), 5)))
  ORDER BY st.synced_at NULLS FIRST, a.created_at
  LIMIT least(greatest(coalesce(p_limit, 5), 1), 50);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.google_ads_insights_due(int, uuid[], int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.google_ads_insights_due(int, uuid[], int) TO app_service;
--> statement-breakpoint

-- Numbers from Google's JSON (cost in micros is turned into units by the app): anything else counts as 0.
CREATE FUNCTION app.google_ads_num(p text) RETURNS numeric
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN btrim(coalesce(p, '')) ~ '^-?[0-9]{1,15}(\.[0-9]{1,12})?$' THEN least(greatest(btrim(p)::numeric, -100000000000), 100000000000) ELSE 0 END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.google_ads_num(text) FROM public, anon, authenticated;
--> statement-breakpoint
-- A rate between 0 and 1, or null when Google sent none.
CREATE FUNCTION app.google_ads_rate(p text) RETURNS numeric
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN btrim(coalesce(p, '')) ~ '^[0-9]{1,4}(\.[0-9]{1,12})?$' THEN round(least(btrim(p)::numeric, 1), 8) END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.google_ads_rate(text) FROM public, anon, authenticated;
--> statement-breakpoint

-- Saves what Google returned for one linked account and a range of days: that range's rows are replaced, then the sync
-- state moves on. p_recent: these are the latest days (sets synced_at). p_backfilled_from: the earliest day read so far;
-- p_backfill_done: nothing older to read. The account's currency and time zone are kept when Google sent them.
CREATE FUNCTION app.google_ads_insights_save(p_account uuid, p_since date, p_until date, p_rows jsonb, p_recent boolean,
  p_backfilled_from date, p_backfill_done boolean, p_currency text DEFAULT NULL, p_time_zone text DEFAULT NULL)
RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  a record;
  v_currency text := CASE WHEN upper(coalesce(p_currency, '')) ~ '^[A-Z]{3}$' THEN upper(p_currency) END;
  n int;
BEGIN
  SELECT x.agency_id, x.sub_account_id, x.customer_id, x.currency, x.time_zone INTO a FROM public.google_ads_accounts x WHERE x.id = p_account;
  IF NOT FOUND THEN RETURN 0; END IF;
  IF p_since IS NULL OR p_until IS NULL OR p_since > p_until OR p_until - p_since > 400 THEN
    RAISE EXCEPTION 'bad range' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(coalesce(p_rows, 'null'::jsonb)) <> 'array' OR jsonb_array_length(p_rows) > 100000 THEN
    RAISE EXCEPTION 'bad rows' USING ERRCODE = '22023';
  END IF;
  IF (v_currency IS NOT NULL AND a.currency IS DISTINCT FROM v_currency)
     OR (nullif(left(btrim(coalesce(p_time_zone, '')), 60), '') IS NOT NULL AND a.time_zone IS DISTINCT FROM left(btrim(p_time_zone), 60)) THEN
    UPDATE public.google_ads_accounts SET currency = coalesce(v_currency, currency), time_zone = coalesce(nullif(left(btrim(coalesce(p_time_zone, '')), 60), ''), time_zone)
     WHERE id = p_account;
  END IF;
  v_currency := coalesce(v_currency, CASE WHEN coalesce(a.currency, '') ~ '^[A-Z]{3}$' THEN a.currency END);
  PERFORM set_config('app.syncing', 'on', true);
  DELETE FROM public.google_ads_daily_insights d
   WHERE d.sub_account_id = a.sub_account_id AND d.customer_id = a.customer_id AND d.date BETWEEN p_since AND p_until;
  INSERT INTO public.google_ads_daily_insights (
    agency_id, sub_account_id, customer_id, date, level, campaign_id, campaign_name, channel_type, channel_sub_type, campaign_status,
    ad_group_id, ad_group_name, ad_group_status, ad_id, ad_name, ad_type, ad_status, currency,
    cost, impressions, clicks, interactions, conversions, conversions_value, all_conversions, view_through_conversions,
    video_trueview_views, video_trueview_view_rate, trueview_average_cpv,
    video_quartile_p25_rate, video_quartile_p50_rate, video_quartile_p75_rate, video_quartile_p100_rate, synced_at)
  SELECT DISTINCT ON (r.day, r.campaign_id, r.ad_group_id, r.ad_id)
    a.agency_id, a.sub_account_id, a.customer_id, r.day, CASE WHEN r.ad_id = '' THEN 'campaign' ELSE 'ad' END,
    r.campaign_id, left(r.j ->> 'campaign_name', 400), left(r.j ->> 'channel_type', 40), left(r.j ->> 'channel_sub_type', 60), left(r.j ->> 'campaign_status', 40),
    r.ad_group_id, left(r.j ->> 'ad_group_name', 400), left(r.j ->> 'ad_group_status', 40),
    r.ad_id, left(r.j ->> 'ad_name', 400), left(r.j ->> 'ad_type', 60), left(r.j ->> 'ad_status', 40), v_currency,
    greatest(app.google_ads_num(r.j ->> 'cost'), 0),
    greatest(trunc(app.google_ads_num(r.j ->> 'impressions')), 0)::bigint, greatest(trunc(app.google_ads_num(r.j ->> 'clicks')), 0)::bigint,
    greatest(trunc(app.google_ads_num(r.j ->> 'interactions')), 0)::bigint,
    greatest(app.google_ads_num(r.j ->> 'conversions'), 0), greatest(app.google_ads_num(r.j ->> 'conversions_value'), 0),
    greatest(app.google_ads_num(r.j ->> 'all_conversions'), 0), greatest(trunc(app.google_ads_num(r.j ->> 'view_through_conversions')), 0)::bigint,
    greatest(trunc(app.google_ads_num(r.j ->> 'video_trueview_views')), 0)::bigint, app.google_ads_rate(r.j ->> 'video_trueview_view_rate'),
    CASE WHEN r.j ? 'trueview_average_cpv' THEN greatest(app.google_ads_num(r.j ->> 'trueview_average_cpv'), 0) END,
    app.google_ads_rate(r.j ->> 'video_quartile_p25_rate'), app.google_ads_rate(r.j ->> 'video_quartile_p50_rate'),
    app.google_ads_rate(r.j ->> 'video_quartile_p75_rate'), app.google_ads_rate(r.j ->> 'video_quartile_p100_rate'), now()
  FROM (
    SELECT e AS j, (e ->> 'date')::date AS day, e ->> 'campaign_id' AS campaign_id,
      coalesce(e ->> 'ad_group_id', '') AS ad_group_id, coalesce(e ->> 'ad_id', '') AS ad_id
      FROM jsonb_array_elements(p_rows) e
     WHERE coalesce(e ->> 'date', '') ~ '^\d{4}-\d{2}-\d{2}$' AND coalesce(e ->> 'campaign_id', '') ~ '^[0-9]{1,30}$'
       AND coalesce(e ->> 'ad_group_id', '') ~ '^([0-9]{1,30})?$' AND coalesce(e ->> 'ad_id', '') ~ '^([0-9]{1,30})?$'
  ) r
  WHERE r.day BETWEEN p_since AND p_until AND (r.ad_id = '' OR r.ad_group_id <> '')
  ORDER BY r.day, r.campaign_id, r.ad_group_id, r.ad_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  INSERT INTO public.google_ads_insights_sync AS st (agency_id, sub_account_id, customer_id, synced_at, backfilled_from, backfill_done_at, retry_at, error)
  VALUES (a.agency_id, a.sub_account_id, a.customer_id, CASE WHEN p_recent THEN now() END, p_backfilled_from,
    CASE WHEN p_backfill_done THEN now() END, NULL, NULL)
  ON CONFLICT (sub_account_id, customer_id) DO UPDATE SET
    synced_at = CASE WHEN p_recent THEN now() ELSE st.synced_at END,
    backfilled_from = CASE WHEN st.backfilled_from IS NULL THEN EXCLUDED.backfilled_from
                           WHEN EXCLUDED.backfilled_from IS NULL THEN st.backfilled_from
                           ELSE least(st.backfilled_from, EXCLUDED.backfilled_from) END,
    backfill_done_at = coalesce(st.backfill_done_at, EXCLUDED.backfill_done_at),
    retry_at = NULL,
    error = NULL;
  PERFORM set_config('app.syncing', '', true);
  RETURN n;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.google_ads_insights_save(uuid, date, date, jsonb, boolean, date, boolean, text, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.google_ads_insights_save(uuid, date, date, jsonb, boolean, date, boolean, text, text) TO app_service;
--> statement-breakpoint

-- A sync that couldn't run (no connection, a revoked sign-in, Google's rate limit): the error is kept and the account
-- isn't tried again before p_retry_minutes (1 minute to 1 day). Numbers already saved stay.
CREATE FUNCTION app.google_ads_insights_fail(p_account uuid, p_error text, p_retry_minutes int) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.google_ads_insights_sync AS st (agency_id, sub_account_id, customer_id, retry_at, error)
  SELECT a.agency_id, a.sub_account_id, a.customer_id,
    now() + make_interval(mins => least(greatest(coalesce(p_retry_minutes, 60), 1), 1440)), left(coalesce(p_error, 'error'), 300)
    FROM public.google_ads_accounts a WHERE a.id = p_account
  ON CONFLICT (sub_account_id, customer_id) DO UPDATE SET retry_at = EXCLUDED.retry_at, error = EXCLUDED.error;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.google_ads_insights_fail(uuid, text, int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.google_ads_insights_fail(uuid, text, int) TO app_service;
--> statement-breakpoint

-- Unlinking an account removes its stored numbers and sync state (the unlink itself is audited, not every row).
CREATE FUNCTION app.google_ads_insights_forget() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM set_config('app.syncing', 'on', true);
  DELETE FROM public.google_ads_daily_insights d WHERE d.sub_account_id = OLD.sub_account_id AND d.customer_id = OLD.customer_id;
  DELETE FROM public.google_ads_insights_sync s WHERE s.sub_account_id = OLD.sub_account_id AND s.customer_id = OLD.customer_id;
  PERFORM set_config('app.syncing', '', true);
  RETURN OLD;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.google_ads_insights_forget() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER google_ads_insights_forget AFTER DELETE ON public.google_ads_accounts FOR EACH ROW EXECUTE FUNCTION app.google_ads_insights_forget();
