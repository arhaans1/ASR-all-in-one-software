-- Meta daily insights (docs/META_ADS.md "Daily insights"): Meta's numbers per ad and day, kept so reports read the
-- database instead of waiting for Meta. Only the sync writes them (the jobs tick, and a refresh right after a person's
-- own read of their linked ad accounts), through the functions below for the server's service role. People with Meta Ads
-- or Reporting read them (RLS). Rows go with the client account (cascade); the sync's own replacing of a day's rows
-- isn't audited (it would log every row each hour), a cascade is.

CREATE TRIGGER audit AFTER DELETE ON public.meta_daily_insights FOR EACH ROW
  WHEN (coalesce(current_setting('app.syncing', true), '') <> 'on') EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER DELETE ON public.meta_insights_sync FOR EACH ROW
  WHEN (coalesce(current_setting('app.syncing', true), '') <> 'on') EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.meta_insights_sync FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
ALTER TABLE public.meta_daily_insights ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.meta_insights_sync ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.meta_daily_insights FROM anon;
--> statement-breakpoint
REVOKE ALL ON public.meta_insights_sync FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.meta_daily_insights FROM authenticated;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.meta_insights_sync FROM authenticated;
--> statement-breakpoint
GRANT SELECT ON public.meta_daily_insights TO authenticated;
--> statement-breakpoint
GRANT SELECT ON public.meta_insights_sync TO authenticated;
--> statement-breakpoint
-- Spend is a reporting number too: the client account's Reporting page shows it next to leads, bookings and sales.
CREATE POLICY meta_daily_insights_select ON public.meta_daily_insights FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'meta_ads') OR app.has_module(sub_account_id, 'reporting'));
--> statement-breakpoint
CREATE POLICY meta_insights_sync_select ON public.meta_insights_sync FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'meta_ads') OR app.has_module(sub_account_id, 'reporting'));
--> statement-breakpoint

-- Numbers from Meta's JSON (strings like "12.34"): anything else counts as 0, and they're kept in a sane range.
CREATE FUNCTION app.meta_num(p text) RETURNS numeric
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN btrim(coalesce(p, '')) ~ '^-?[0-9]{1,15}(\.[0-9]{1,12})?$' THEN least(greatest(btrim(p)::numeric, -100000000000), 100000000000) ELSE 0 END;
$$;
--> statement-breakpoint
CREATE FUNCTION app.meta_int(p text) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT greatest(trunc(app.meta_num(p)), 0)::bigint;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.meta_num(text) FROM public, anon, authenticated;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.meta_int(text) FROM public, anon, authenticated;
--> statement-breakpoint

-- Linked ad accounts due a sync, with the token each is read with (its own connection: the client's or the agency's).
-- Due: never synced, recent days older than p_min_age_minutes, or the one-time backfill not finished; never before
-- retry_at (a rate limit or a missing token). p_accounts narrows it to those linked ad accounts (meta_ad_accounts.id):
-- the app passes only accounts the person's own read returned.
CREATE FUNCTION app.meta_insights_due(p_limit int, p_accounts uuid[] DEFAULT NULL, p_min_age_minutes int DEFAULT 55)
RETURNS TABLE (
  account_id uuid, agency_id uuid, sub_account_id uuid, ad_account_id text, currency text, source text,
  encrypted_token text, encrypted_app_secret text, token_source text,
  synced_at timestamptz, backfilled_from date, backfill_done boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.id, a.agency_id, a.sub_account_id, a.ad_account_id, a.currency, a.source,
    cred.encrypted_token, cred.encrypted_app_secret, cred.token_source,
    st.synced_at, st.backfilled_from, st.backfill_done_at IS NOT NULL
  FROM public.meta_ad_accounts a
  JOIN public.sub_accounts s ON s.id = a.sub_account_id AND s.agency_id = a.agency_id AND s.deleted_at IS NULL
  LEFT JOIN public.meta_insights_sync st ON st.sub_account_id = a.sub_account_id AND st.ad_account_id = a.ad_account_id
  LEFT JOIN LATERAL (
    SELECT l.encrypted_token, NULL::text AS encrypted_app_secret, l.token_source
      FROM public.meta_ad_links l
     WHERE a.source = 'client' AND l.sub_account_id = a.sub_account_id AND l.encrypted_token IS NOT NULL
    UNION ALL
    SELECT c.encrypted_token, c.encrypted_app_secret, c.token_source
      FROM public.meta_connections c
     WHERE a.source = 'agency' AND c.agency_id = a.agency_id
    LIMIT 1
  ) cred ON true
  WHERE (p_accounts IS NULL OR a.id = ANY (p_accounts))
    AND (st.retry_at IS NULL OR st.retry_at <= now())
    AND (st.synced_at IS NULL OR st.backfill_done_at IS NULL
      OR st.synced_at < now() - make_interval(mins => greatest(coalesce(p_min_age_minutes, 55), 5)))
  ORDER BY st.synced_at NULLS FIRST, a.created_at
  LIMIT least(greatest(coalesce(p_limit, 5), 1), 50);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.meta_insights_due(int, uuid[], int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.meta_insights_due(int, uuid[], int) TO app_service;
--> statement-breakpoint

-- Saves what Meta returned for one linked ad account and a range of days: that range's rows are replaced (an ad with
-- nothing left that day goes), then the sync state moves on. p_recent: these are the latest days (sets synced_at).
-- p_backfilled_from: the earliest day read so far; p_backfill_done: nothing older to read.
CREATE FUNCTION app.meta_insights_save(p_account uuid, p_since date, p_until date, p_rows jsonb, p_recent boolean, p_backfilled_from date, p_backfill_done boolean)
RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  a record;
  n int;
BEGIN
  SELECT x.agency_id, x.sub_account_id, x.ad_account_id, x.currency INTO a FROM public.meta_ad_accounts x WHERE x.id = p_account;
  IF NOT FOUND THEN RETURN 0; END IF;
  IF p_since IS NULL OR p_until IS NULL OR p_since > p_until OR p_until - p_since > 400 THEN
    RAISE EXCEPTION 'bad range' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(coalesce(p_rows, 'null'::jsonb)) <> 'array' OR jsonb_array_length(p_rows) > 100000 THEN
    RAISE EXCEPTION 'bad rows' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.syncing', 'on', true);
  DELETE FROM public.meta_daily_insights d
   WHERE d.sub_account_id = a.sub_account_id AND d.ad_account_id = a.ad_account_id AND d.date BETWEEN p_since AND p_until;
  INSERT INTO public.meta_daily_insights (
    agency_id, sub_account_id, ad_account_id, date, campaign_id, campaign_name, adset_id, adset_name, ad_id, ad_name, currency, status,
    spend, impressions, reach, frequency, clicks, inline_link_clicks, outbound_clicks, unique_outbound_clicks, unique_outbound_clicks_ctr,
    cpm, cpc, ctr, actions_json, action_values_json, conversions_json, conversion_values_json,
    video_3s_plays, video_p25_watched, video_p50_watched, video_p75_watched, video_p100_watched, video_thruplay,
    add_to_cart, meta_leads, meta_purchases, meta_purchase_value, synced_at)
  SELECT DISTINCT ON (r.day, r.ad_id)
    a.agency_id, a.sub_account_id, a.ad_account_id, r.day,
    left(r.j ->> 'campaign_id', 40), left(r.j ->> 'campaign_name', 400), left(r.j ->> 'adset_id', 40), left(r.j ->> 'adset_name', 400),
    r.ad_id, left(r.j ->> 'ad_name', 400),
    CASE WHEN upper(coalesce(r.j ->> 'currency', '')) ~ '^[A-Z]{3}$' THEN upper(r.j ->> 'currency')
         WHEN coalesce(a.currency, '') ~ '^[A-Z]{3}$' THEN a.currency END,
    left(r.j ->> 'status', 40),
    greatest(app.meta_num(r.j ->> 'spend'), 0), app.meta_int(r.j ->> 'impressions'), app.meta_int(r.j ->> 'reach'),
    nullif(app.meta_num(r.j ->> 'frequency'), 0), app.meta_int(r.j ->> 'clicks'), app.meta_int(r.j ->> 'inline_link_clicks'),
    app.meta_int(r.j ->> 'outbound_clicks'), app.meta_int(r.j ->> 'unique_outbound_clicks'),
    CASE WHEN r.j ? 'unique_outbound_clicks_ctr' THEN app.meta_num(r.j ->> 'unique_outbound_clicks_ctr') END,
    CASE WHEN r.j ? 'cpm' THEN app.meta_num(r.j ->> 'cpm') END,
    CASE WHEN r.j ? 'cpc' THEN app.meta_num(r.j ->> 'cpc') END,
    CASE WHEN r.j ? 'ctr' THEN app.meta_num(r.j ->> 'ctr') END,
    CASE WHEN jsonb_typeof(r.j -> 'actions') = 'array' THEN r.j -> 'actions' END,
    CASE WHEN jsonb_typeof(r.j -> 'action_values') = 'array' THEN r.j -> 'action_values' END,
    CASE WHEN jsonb_typeof(r.j -> 'conversions') = 'array' THEN r.j -> 'conversions' END,
    CASE WHEN jsonb_typeof(r.j -> 'conversion_values') = 'array' THEN r.j -> 'conversion_values' END,
    app.meta_int(r.j ->> 'video_3s_plays'), app.meta_int(r.j ->> 'video_p25_watched'), app.meta_int(r.j ->> 'video_p50_watched'),
    app.meta_int(r.j ->> 'video_p75_watched'), app.meta_int(r.j ->> 'video_p100_watched'), app.meta_int(r.j ->> 'video_thruplay'),
    app.meta_int(r.j ->> 'add_to_cart'), app.meta_int(r.j ->> 'meta_leads'), app.meta_int(r.j ->> 'meta_purchases'),
    greatest(app.meta_num(r.j ->> 'meta_purchase_value'), 0), now()
  FROM (
    SELECT e AS j, (e ->> 'date')::date AS day, left(e ->> 'ad_id', 40) AS ad_id
      FROM jsonb_array_elements(p_rows) e
     WHERE coalesce(e ->> 'date', '') ~ '^\d{4}-\d{2}-\d{2}$' AND coalesce(e ->> 'ad_id', '') ~ '^[0-9]{1,40}$'
  ) r
  WHERE r.day BETWEEN p_since AND p_until
  ORDER BY r.day, r.ad_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  INSERT INTO public.meta_insights_sync AS st (agency_id, sub_account_id, ad_account_id, synced_at, backfilled_from, backfill_done_at, retry_at, error)
  VALUES (a.agency_id, a.sub_account_id, a.ad_account_id, CASE WHEN p_recent THEN now() END, p_backfilled_from,
    CASE WHEN p_backfill_done THEN now() END, NULL, NULL)
  ON CONFLICT (sub_account_id, ad_account_id) DO UPDATE SET
    synced_at = CASE WHEN p_recent THEN now() ELSE st.synced_at END,
    backfilled_from = CASE WHEN st.backfilled_from IS NULL THEN EXCLUDED.backfilled_from
                           WHEN EXCLUDED.backfilled_from IS NULL THEN st.backfilled_from
                           ELSE least(st.backfilled_from, EXCLUDED.backfilled_from) END,
    backfill_done_at = coalesce(st.backfill_done_at, EXCLUDED.backfill_done_at),
    retry_at = NULL,
    error = NULL;
  RETURN n;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.meta_insights_save(uuid, date, date, jsonb, boolean, date, boolean) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.meta_insights_save(uuid, date, date, jsonb, boolean, date, boolean) TO app_service;
--> statement-breakpoint

-- A sync that couldn't run (no token yet, a refused token, Meta's rate limit): the error is kept and the account isn't
-- tried again before p_retry_minutes (1 minute to 1 day). Numbers already saved stay.
CREATE FUNCTION app.meta_insights_fail(p_account uuid, p_error text, p_retry_minutes int) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.meta_insights_sync AS st (agency_id, sub_account_id, ad_account_id, retry_at, error)
  SELECT a.agency_id, a.sub_account_id, a.ad_account_id,
    now() + make_interval(mins => least(greatest(coalesce(p_retry_minutes, 60), 1), 1440)), left(coalesce(p_error, 'error'), 300)
    FROM public.meta_ad_accounts a WHERE a.id = p_account
  ON CONFLICT (sub_account_id, ad_account_id) DO UPDATE SET retry_at = EXCLUDED.retry_at, error = EXCLUDED.error;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.meta_insights_fail(uuid, text, int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.meta_insights_fail(uuid, text, int) TO app_service;
--> statement-breakpoint

-- Unlinking an ad account removes its stored numbers and sync state (the unlink itself is audited, not every row), so
-- reports only add up linked accounts. Linking it again backfills again.
CREATE FUNCTION app.meta_insights_forget() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM set_config('app.syncing', 'on', true);
  DELETE FROM public.meta_daily_insights d WHERE d.sub_account_id = OLD.sub_account_id AND d.ad_account_id = OLD.ad_account_id;
  DELETE FROM public.meta_insights_sync s WHERE s.sub_account_id = OLD.sub_account_id AND s.ad_account_id = OLD.ad_account_id;
  PERFORM set_config('app.syncing', '', true);
  RETURN OLD;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.meta_insights_forget() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER meta_insights_forget AFTER DELETE ON public.meta_ad_accounts FOR EACH ROW EXECUTE FUNCTION app.meta_insights_forget();
