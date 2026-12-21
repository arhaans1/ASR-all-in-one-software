-- Microsoft Clarity (docs/CLARITY.md). Additive: three new tables, and the published page's tracking gaining the Clarity
-- project id.
--
-- clarity_settings: a client account's Clarity project (its script loads on the account's published pages on its own
-- domains) and its Data Export API token (encrypted, never readable). clarity_snapshots: the export API's answers, kept
-- per day, written only by the server's service role. clarity_api_usage: calls made per token and day, so the server never
-- spends more than Clarity's 10 a day (read and written only by these functions).

-- 1. Settings: people with Reporting (and the account's admins) read them, without the token; admins write them.
CREATE TRIGGER audit AFTER INSERT OR DELETE OR UPDATE OF project_id, enabled, encrypted_token ON public.clarity_settings
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.clarity_settings FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
-- The project id is on published pages: adding, changing, turning off or removing it purges the account's edge-cached pages
-- (not the sync's daily writes).
CREATE TRIGGER public_cache AFTER INSERT OR DELETE OR UPDATE OF project_id, enabled ON public.clarity_settings
  FOR EACH ROW EXECUTE FUNCTION app.mark_public_cache('sub_account_id');
--> statement-breakpoint
ALTER TABLE public.clarity_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.clarity_settings FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT (sub_account_id, agency_id, project_id, enabled, token_hint, synced_at, last_attempt_at, last_manual_at, retry_at, error, created_by, created_at, updated_at),
  INSERT,
  UPDATE (project_id, enabled, encrypted_token, token_hint, token_key),
  DELETE ON public.clarity_settings TO authenticated;
--> statement-breakpoint
CREATE POLICY clarity_settings_select ON public.clarity_settings FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'reporting') OR app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY clarity_settings_write ON public.clarity_settings FOR ALL TO authenticated
  USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint

-- A new row starts with no sync state (whatever the insert said), and a new project or token starts the sync over. A new
-- token can be tested at once (the hour between refreshes starts over); the same token saved again keeps its wait, and
-- the daily cap counts per token regardless. The sync's own columns aren't updatable by people (the grant above).
CREATE FUNCTION app.clarity_settings_reset() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.synced_at := NULL;
    NEW.last_attempt_at := NULL;
    NEW.last_manual_at := NULL;
    NEW.retry_at := NULL;
    NEW.error := NULL;
  ELSIF NEW.project_id IS DISTINCT FROM OLD.project_id OR NEW.token_key IS DISTINCT FROM OLD.token_key THEN
    NEW.synced_at := NULL;
    NEW.retry_at := NULL;
    NEW.error := NULL;
    IF NEW.token_key IS DISTINCT FROM OLD.token_key THEN
      NEW.last_attempt_at := NULL;
      NEW.last_manual_at := NULL;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.clarity_settings_reset() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER clarity_settings_reset BEFORE INSERT OR UPDATE OF project_id, token_key ON public.clarity_settings
  FOR EACH ROW EXECUTE FUNCTION app.clarity_settings_reset();
--> statement-breakpoint

-- 2. Snapshots: read with Reporting; only the sync writes. Its own replacing of a day isn't audited; a cascade is.
CREATE TRIGGER audit AFTER DELETE ON public.clarity_snapshots FOR EACH ROW
  WHEN (coalesce(current_setting('app.syncing', true), '') <> 'on') EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.clarity_snapshots ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.clarity_snapshots FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT ON public.clarity_snapshots TO authenticated;
--> statement-breakpoint
CREATE POLICY clarity_snapshots_select ON public.clarity_snapshots FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'reporting'));
--> statement-breakpoint

-- Changing the project, or disconnecting, removes the old project's stored numbers (the settings change is audited).
CREATE FUNCTION app.clarity_forget() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.project_id IS NOT DISTINCT FROM OLD.project_id THEN
    RETURN NULL;
  END IF;
  PERFORM set_config('app.syncing', 'on', true);
  DELETE FROM public.clarity_snapshots c WHERE c.sub_account_id = OLD.sub_account_id AND c.project_id = OLD.project_id;
  PERFORM set_config('app.syncing', '', true);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.clarity_forget() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER clarity_forget AFTER UPDATE OF project_id OR DELETE ON public.clarity_settings FOR EACH ROW EXECUTE FUNCTION app.clarity_forget();
--> statement-breakpoint

-- 3. Call counts: nobody reads or writes them but the functions below.
ALTER TABLE public.clarity_api_usage ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.clarity_api_usage FROM public, anon, authenticated;
--> statement-breakpoint

-- 4. The sync (service role only). Due: an enabled project with a token whose numbers are a day old (23 hours) or were
-- never read, not waiting after an error, and not tried in the last hour.
CREATE FUNCTION app.clarity_sync_due(p_limit int) RETURNS TABLE (sub_account_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.sub_account_id
  FROM public.clarity_settings c
  JOIN public.sub_accounts s ON s.id = c.sub_account_id AND s.agency_id = c.agency_id AND s.deleted_at IS NULL
  WHERE c.enabled AND c.encrypted_token IS NOT NULL
    AND (c.synced_at IS NULL OR c.synced_at < now() - interval '23 hours')
    AND (c.retry_at IS NULL OR c.retry_at <= now())
    AND (c.last_attempt_at IS NULL OR c.last_attempt_at < now() - interval '1 hour')
  ORDER BY c.synced_at NULLS FIRST, c.created_at
  LIMIT least(greatest(coalesce(p_limit, 5), 1), 50);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.clarity_sync_due(int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.clarity_sync_due(int) TO app_service;
--> statement-breakpoint

-- Takes one call to the export API, or says why not: 'none' (no enabled project with a token), 'fresh' (the daily sync:
-- already read in the last 23 hours, tried in the last hour, or waiting after an error), 'cooldown' (a person's refresh:
-- one per p_cooldown_minutes per account), 'quota' (this token has made p_daily_cap calls today, UTC; Clarity allows 10).
-- 'ok' counts the call and returns the project and its sealed token. Locks the account's row, so two refreshes can't both pass.
CREATE FUNCTION app.clarity_sync_claim(p_sub_account_id uuid, p_manual boolean, p_daily_cap int DEFAULT 8, p_cooldown_minutes int DEFAULT 60)
RETURNS TABLE (status text, project_id text, encrypted_token text, wait_seconds int)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  c public.clarity_settings;
  v_day date := (now() AT TIME ZONE 'UTC')::date;
  v_cap int := least(greatest(coalesce(p_daily_cap, 8), 1), 10);
  v_cool int := least(greatest(coalesce(p_cooldown_minutes, 60), 1), 1440);
  v_calls int;
BEGIN
  SELECT x.* INTO c FROM public.clarity_settings x
    JOIN public.sub_accounts s ON s.id = x.sub_account_id AND s.agency_id = x.agency_id AND s.deleted_at IS NULL
   WHERE x.sub_account_id = p_sub_account_id
   FOR UPDATE OF x;
  IF NOT FOUND OR NOT c.enabled OR c.encrypted_token IS NULL OR c.token_key IS NULL THEN
    RETURN QUERY SELECT 'none'::text, NULL::text, NULL::text, 0;
    RETURN;
  END IF;
  IF coalesce(p_manual, false) THEN
    IF c.last_manual_at > now() - make_interval(mins => v_cool) THEN
      RETURN QUERY SELECT 'cooldown'::text, NULL::text, NULL::text,
        greatest(1, ceil(extract(epoch FROM c.last_manual_at + make_interval(mins => v_cool) - now())))::int;
      RETURN;
    END IF;
  ELSIF c.synced_at > now() - interval '23 hours' OR c.retry_at > now() OR c.last_attempt_at > now() - interval '1 hour' THEN
    RETURN QUERY SELECT 'fresh'::text, NULL::text, NULL::text, 0;
    RETURN;
  END IF;

  DELETE FROM public.clarity_api_usage u WHERE u.day < v_day - 7;
  INSERT INTO public.clarity_api_usage AS u (token_key, day, calls) VALUES (c.token_key, v_day, 1)
  ON CONFLICT (token_key, day) DO UPDATE SET calls = u.calls + 1 WHERE u.calls < v_cap
  RETURNING u.calls INTO v_calls;
  IF v_calls IS NULL THEN
    RETURN QUERY SELECT 'quota'::text, NULL::text, NULL::text,
      greatest(1, ceil(extract(epoch FROM (v_day + 1)::timestamp - (now() AT TIME ZONE 'UTC'))))::int;
    RETURN;
  END IF;

  UPDATE public.clarity_settings x
     SET last_attempt_at = now(), last_manual_at = CASE WHEN p_manual THEN now() ELSE x.last_manual_at END
   WHERE x.sub_account_id = c.sub_account_id;
  RETURN QUERY SELECT 'ok'::text, c.project_id, c.encrypted_token, 0;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.clarity_sync_claim(uuid, boolean, int, int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.clarity_sync_claim(uuid, boolean, int, int) TO app_service;
--> statement-breakpoint

-- Saves what the export API returned for the account's project as today's (UTC) snapshot, replacing an earlier one of
-- the same day. Nothing is saved when the account has since changed its project (or disconnected). Snapshots older than
-- 400 days go.
CREATE FUNCTION app.clarity_sync_save(p_sub_account_id uuid, p_project_id text, p_metrics jsonb, p_num_days int DEFAULT 1)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c record;
  v_day date := (now() AT TIME ZONE 'UTC')::date;
BEGIN
  SELECT x.agency_id, x.sub_account_id, x.project_id INTO c FROM public.clarity_settings x
   WHERE x.sub_account_id = p_sub_account_id AND x.project_id = p_project_id;
  IF NOT FOUND THEN RETURN false; END IF;
  IF jsonb_typeof(coalesce(p_metrics, 'null'::jsonb)) <> 'object' OR pg_column_size(p_metrics) > 262144 THEN
    RAISE EXCEPTION 'bad metrics' USING ERRCODE = '22023';
  END IF;
  IF p_num_days IS NULL OR p_num_days NOT BETWEEN 1 AND 3 THEN
    RAISE EXCEPTION 'bad number of days' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.syncing', 'on', true);
  INSERT INTO public.clarity_snapshots AS s (agency_id, sub_account_id, project_id, day, num_days, metrics, synced_at)
  VALUES (c.agency_id, c.sub_account_id, c.project_id, v_day, p_num_days, p_metrics, now())
  ON CONFLICT (sub_account_id, project_id, day) DO UPDATE SET num_days = EXCLUDED.num_days, metrics = EXCLUDED.metrics, synced_at = now();
  DELETE FROM public.clarity_snapshots s WHERE s.sub_account_id = c.sub_account_id AND s.day < v_day - 400;
  UPDATE public.clarity_settings x SET synced_at = now(), retry_at = NULL, error = NULL WHERE x.sub_account_id = c.sub_account_id;
  PERFORM set_config('app.syncing', '', true);
  RETURN true;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.clarity_sync_save(uuid, text, jsonb, int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.clarity_sync_save(uuid, text, jsonb, int) TO app_service;
--> statement-breakpoint

-- A call that failed (a refused token, Clarity's own limit, a network error): the error is kept, and the daily sync waits
-- p_retry_minutes (1 minute to 1 day). Numbers already saved stay.
CREATE FUNCTION app.clarity_sync_fail(p_sub_account_id uuid, p_project_id text, p_error text, p_retry_minutes int) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.clarity_settings x
     SET error = left(coalesce(p_error, 'error'), 300),
         retry_at = now() + make_interval(mins => least(greatest(coalesce(p_retry_minutes, 60), 1), 1440))
   WHERE x.sub_account_id = p_sub_account_id AND x.project_id = p_project_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.clarity_sync_fail(uuid, text, text, int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.clarity_sync_fail(uuid, text, text, int) TO app_service;
--> statement-breakpoint

-- 5. Published pages: the Clarity project whose script loads on the client's own domains (docs/CLARITY.md "Script on
-- published pages"), only while it's turned on and only letters and digits. Otherwise unchanged from 1481.
CREATE OR REPLACE FUNCTION app.published_page_tracking(p_page_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'pixel_id', coalesce(fd.pixel_id, sd.pixel_id),
    'site_head', coalesce(st.head_code, ''),
    'site_body', coalesce(st.body_code, ''),
    'funnel_head', coalesce(f.settings ->> 'headCode', ''),
    'funnel_body', coalesce(f.settings ->> 'bodyCode', ''),
    'view_content', coalesce(CASE WHEN f.settings IS NOT NULL THEN f.settings -> 'autoEvents' -> 'viewContent' ELSE st.auto_events -> 'viewContent' END, 'false'::jsonb) = 'true'::jsonb,
    'lead', coalesce(CASE WHEN f.settings IS NOT NULL THEN f.settings -> 'autoEvents' -> 'lead' ELSE st.auto_events -> 'lead' END, 'true'::jsonb) <> 'false'::jsonb,
    'names', (SELECT jsonb_object_agg(n.key, n.value) FROM jsonb_each_text(
        CASE WHEN jsonb_typeof(CASE WHEN f.settings IS NOT NULL THEN f.settings -> 'autoEvents' -> 'names' ELSE st.auto_events -> 'names' END) = 'object'
          THEN CASE WHEN f.settings IS NOT NULL THEN f.settings -> 'autoEvents' -> 'names' ELSE st.auto_events -> 'names' END ELSE '{}'::jsonb END) n
      WHERE n.key IN ('Schedule', 'Purchase', 'Subscribe', 'StartTrial', 'CompleteRegistration') AND n.value ~ '^[A-Za-z][A-Za-z0-9_]{0,39}$'),
    'ga4_id', (SELECT g FROM (VALUES (coalesce(st.ga4_measurement_id, gl.measurement_id))) v(g) WHERE g ~ '^G-[A-Z0-9]{4,20}$'),
    'clarity_id', (SELECT cs.project_id FROM public.clarity_settings cs
                    WHERE cs.sub_account_id = p.sub_account_id AND cs.enabled AND cs.project_id ~ '^[A-Za-z0-9]{6,24}$'))
  FROM public.pages p
  LEFT JOIN public.site_tracking_settings st ON st.sub_account_id = p.sub_account_id
  LEFT JOIN public.ga_links gl ON gl.sub_account_id = p.sub_account_id AND gl.property_id IS NOT NULL
  LEFT JOIN public.meta_datasets sd ON sd.id = st.meta_dataset_id AND sd.sub_account_id = p.sub_account_id AND sd.enabled
  LEFT JOIN LATERAL (
    SELECT fu.settings FROM public.funnel_steps fs JOIN public.funnels fu ON fu.id = fs.funnel_id
    WHERE fs.page_id = p.id AND fu.sub_account_id = p.sub_account_id ORDER BY fu.created_at LIMIT 1
  ) f ON true
  LEFT JOIN public.meta_datasets fd
    ON fd.id = CASE WHEN (f.settings ->> 'metaDatasetId') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (f.settings ->> 'metaDatasetId')::uuid END
    AND fd.sub_account_id = p.sub_account_id AND fd.enabled
  WHERE p.id = p_page_id AND p.published_content IS NOT NULL;
$$;
