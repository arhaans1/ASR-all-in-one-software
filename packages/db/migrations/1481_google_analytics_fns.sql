-- Google Analytics (GA4) reporting (docs/GOOGLE_ANALYTICS.md). Additive: new tables only, a new nullable column on
-- site_tracking_settings, two new permission keys and the published page's tracking gaining its GA4 Measurement ID.
--
-- ga_connections: an agency's Google account (refresh token encrypted, never readable). ga_links: the GA4 property a
-- client account links, read with the agency's connection or the client's own. ga_daily_metrics / ga_sync: the daily
-- snapshots and the sync's state, written only by the server's service role (the jobs tick, and a refresh right after a
-- person's own read of the link); people with Reporting read them.

-- 1. Permissions (permissions-catalog.ts): the agency menu's "Google Analytics" section and "Connect Google Analytics
-- and assign GA4 properties" (sensitive). Agency owners get both, agency admins the section (like Meta Ads).
INSERT INTO public.permissions (key, module, level, label, is_sensitive, superadmin_only) VALUES
  ('agency_sections.google_analytics', 'agency_sections', 'agency', 'Google Analytics', false, false),
  ('agency_analytics.connect', 'agency_analytics', 'agency', 'Connect Google Analytics and assign GA4 properties', true, false)
ON CONFLICT (key) DO UPDATE SET module = excluded.module, level = excluded.level, label = excluded.label, is_sensitive = excluded.is_sensitive, superadmin_only = excluded.superadmin_only;
--> statement-breakpoint
INSERT INTO public.role_permissions (role_id, permission_key)
SELECT r.id, k FROM public.roles r CROSS JOIN unnest(ARRAY['agency_sections.google_analytics', 'agency_analytics.connect']::text[]) k
WHERE r.is_system AND r.key = 'agency_owner'
UNION ALL
SELECT r.id, 'agency_sections.google_analytics' FROM public.roles r WHERE r.is_system AND r.key = 'agency_admin'
ON CONFLICT DO NOTHING;
--> statement-breakpoint
UPDATE public.agency_role_edits e
SET permissions = (SELECT array_agg(DISTINCT x ORDER BY x) FROM unnest(e.permissions || v.keys) x),
    base_permissions = (SELECT array_agg(DISTINCT x ORDER BY x) FROM unnest(e.base_permissions || v.keys) x)
FROM public.roles r
CROSS JOIN LATERAL (SELECT CASE WHEN r.key = 'agency_owner' THEN ARRAY['agency_sections.google_analytics', 'agency_analytics.connect']::text[]
                                ELSE ARRAY['agency_sections.google_analytics']::text[] END AS keys) v
WHERE r.id = e.role_id AND r.is_system AND r.key IN ('agency_owner', 'agency_admin');
--> statement-breakpoint

-- 2. Who can change the agency's Google connection and assign properties: its owners (and a support grant, as
-- is_agency_owner), or an agency role with the permission. A client account's own GA link: the agency (as above), or on a
-- self-managed account its own admins (as app.can_client_meta).
CREATE FUNCTION app.can_agency_ga(p_agency_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.is_agency_owner(p_agency_id) OR app.can_agency(p_agency_id, 'agency_analytics.connect');
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.can_agency_ga(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.can_agency_ga(uuid) TO authenticated;
--> statement-breakpoint
CREATE FUNCTION app.can_client_ga(p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((
    SELECT app.can_agency_ga(s.agency_id) OR (s.management = 'self' AND app.can_manage_sub_account(s.id))
    FROM public.sub_accounts s WHERE s.id = p_sub_account_id AND s.deleted_at IS NULL), false);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.can_client_ga(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.can_client_ga(uuid) TO authenticated;
--> statement-breakpoint

-- 3. ga_connections: agency members see that it's connected and as whom; the token is never readable.
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.ga_connections FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.ga_connections FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
ALTER TABLE public.ga_connections ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.ga_connections FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT (agency_id, google_email, created_by, created_at, updated_at), INSERT, UPDATE, DELETE ON public.ga_connections TO authenticated;
--> statement-breakpoint
CREATE POLICY ga_connections_select ON public.ga_connections FOR SELECT TO authenticated USING (app.is_agency_member(agency_id));
--> statement-breakpoint
CREATE POLICY ga_connections_write ON public.ga_connections FOR ALL TO authenticated
  USING (app.can_agency_ga(agency_id)) WITH CHECK (app.can_agency_ga(agency_id));
--> statement-breakpoint

-- 4. ga_links: Reporting (or the agency's GA people) read it; the client's own token is never readable.
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.ga_links FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.ga_links FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
-- The linked property's Measurement ID is on published pages: a change purges the account's edge-cached pages.
CREATE TRIGGER public_cache AFTER INSERT OR UPDATE OR DELETE ON public.ga_links FOR EACH ROW EXECUTE FUNCTION app.mark_public_cache('sub_account_id');
--> statement-breakpoint
ALTER TABLE public.ga_links ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.ga_links FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT (id, agency_id, sub_account_id, source, google_email, property_id, property_name, account_name, time_zone, currency, measurement_id, created_by, created_at, updated_at),
  INSERT, UPDATE, DELETE ON public.ga_links TO authenticated;
--> statement-breakpoint
CREATE POLICY ga_links_select ON public.ga_links FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'reporting') OR app.can_agency_ga(agency_id));
--> statement-breakpoint
CREATE POLICY ga_links_write ON public.ga_links FOR ALL TO authenticated
  USING (app.can_client_ga(sub_account_id)) WITH CHECK (app.can_client_ga(sub_account_id));
--> statement-breakpoint

-- 5. The snapshots and sync state: read with Reporting; only the sync writes. Its own replacing of a day's rows isn't
-- audited (it would log every row each hour); a cascade is.
CREATE TRIGGER audit AFTER DELETE ON public.ga_daily_metrics FOR EACH ROW
  WHEN (coalesce(current_setting('app.syncing', true), '') <> 'on') EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER DELETE ON public.ga_sync FOR EACH ROW
  WHEN (coalesce(current_setting('app.syncing', true), '') <> 'on') EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.ga_sync FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
ALTER TABLE public.ga_daily_metrics ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.ga_sync ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.ga_daily_metrics FROM anon, authenticated;
--> statement-breakpoint
REVOKE ALL ON public.ga_sync FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT ON public.ga_daily_metrics TO authenticated;
--> statement-breakpoint
GRANT SELECT ON public.ga_sync TO authenticated;
--> statement-breakpoint
CREATE POLICY ga_daily_metrics_select ON public.ga_daily_metrics FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'reporting'));
--> statement-breakpoint
CREATE POLICY ga_sync_select ON public.ga_sync FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'reporting'));
--> statement-breakpoint

-- 6. The refresh token to list GA4 properties with, for people who may link one: the agency's (app.can_agency_ga) and a
-- client account's own (app.can_client_ga). Never returned to the browser; the server decrypts it to call Google.
CREATE FUNCTION app.get_agency_ga_credentials(p_agency_id uuid) RETURNS TABLE (encrypted_refresh_token text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.can_agency_ga(p_agency_id) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT c.encrypted_refresh_token FROM public.ga_connections c WHERE c.agency_id = p_agency_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_agency_ga_credentials(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_agency_ga_credentials(uuid) TO authenticated;
--> statement-breakpoint
CREATE FUNCTION app.get_client_ga_credentials(p_sub_account_id uuid) RETURNS TABLE (encrypted_refresh_token text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.can_client_ga(p_sub_account_id) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT l.encrypted_refresh_token FROM public.ga_links l
    WHERE l.sub_account_id = p_sub_account_id AND l.source = 'client' AND l.encrypted_refresh_token IS NOT NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_client_ga_credentials(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_client_ga_credentials(uuid) TO authenticated;
--> statement-breakpoint

-- 7. The sync (service role only). Due: a linked property never synced, its recent days older than p_min_age_minutes,
-- or its backfill not finished; never before retry_at. p_subs narrows it to client accounts the person's own read
-- returned (the page's stale-while-revalidate refresh). A sync state for another (older) property counts as none.
CREATE FUNCTION app.ga_sync_due(p_limit int, p_subs uuid[] DEFAULT NULL, p_min_age_minutes int DEFAULT 55)
RETURNS TABLE (
  sub_account_id uuid, agency_id uuid, property_id text, source text, encrypted_refresh_token text,
  synced_at timestamptz, backfilled_from date, backfill_done boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT l.sub_account_id, l.agency_id, l.property_id, l.source,
    CASE WHEN l.source = 'client' THEN l.encrypted_refresh_token ELSE c.encrypted_refresh_token END,
    st.synced_at, st.backfilled_from, st.backfill_done_at IS NOT NULL
  FROM public.ga_links l
  JOIN public.sub_accounts s ON s.id = l.sub_account_id AND s.agency_id = l.agency_id AND s.deleted_at IS NULL
  LEFT JOIN public.ga_connections c ON c.agency_id = l.agency_id
  LEFT JOIN public.ga_sync st ON st.sub_account_id = l.sub_account_id AND st.property_id = l.property_id
  WHERE l.property_id IS NOT NULL
    AND (p_subs IS NULL OR l.sub_account_id = ANY (p_subs))
    AND (st.retry_at IS NULL OR st.retry_at <= now())
    AND (st.synced_at IS NULL OR st.backfill_done_at IS NULL
      OR st.synced_at < now() - make_interval(mins => greatest(coalesce(p_min_age_minutes, 55), 5)))
  ORDER BY st.synced_at NULLS FIRST, l.created_at
  LIMIT least(greatest(coalesce(p_limit, 5), 1), 50);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.ga_sync_due(int, uuid[], int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.ga_sync_due(int, uuid[], int) TO app_service;
--> statement-breakpoint

-- Saves what Google returned for a client account's property and a range of days: that range's rows are replaced, then
-- the sync state moves on. Nothing is saved when the account has since linked another property (or none).
CREATE FUNCTION app.ga_sync_save(p_sub_account_id uuid, p_property_id text, p_since date, p_until date, p_rows jsonb, p_recent boolean, p_backfilled_from date, p_backfill_done boolean)
RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  l record;
  n int;
BEGIN
  SELECT x.agency_id, x.sub_account_id, x.property_id INTO l FROM public.ga_links x
   WHERE x.sub_account_id = p_sub_account_id AND x.property_id = p_property_id;
  IF NOT FOUND THEN RETURN 0; END IF;
  IF p_since IS NULL OR p_until IS NULL OR p_since > p_until OR p_until - p_since > 400 THEN
    RAISE EXCEPTION 'bad range' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(coalesce(p_rows, 'null'::jsonb)) <> 'array' OR jsonb_array_length(p_rows) > 200000 THEN
    RAISE EXCEPTION 'bad rows' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.syncing', 'on', true);
  DELETE FROM public.ga_daily_metrics d
   WHERE d.sub_account_id = l.sub_account_id AND d.property_id = l.property_id AND d.date BETWEEN p_since AND p_until;
  INSERT INTO public.ga_daily_metrics (
    agency_id, sub_account_id, property_id, date, kind, dim1, dim2, dim3,
    sessions, total_users, new_users, active_users, engaged_sessions, engagement_seconds, key_events, synced_at)
  SELECT DISTINCT ON (r.day, r.kind, r.d1, r.d2, r.d3)
    l.agency_id, l.sub_account_id, l.property_id, r.day, r.kind, r.d1, r.d2, r.d3,
    app.meta_int(r.j ->> 'sessions'), app.meta_int(r.j ->> 'total_users'), app.meta_int(r.j ->> 'new_users'),
    app.meta_int(r.j ->> 'active_users'), app.meta_int(r.j ->> 'engaged_sessions'),
    greatest(app.meta_num(r.j ->> 'engagement_seconds'), 0), greatest(app.meta_num(r.j ->> 'key_events'), 0), now()
  FROM (
    SELECT e AS j, (e ->> 'date')::date AS day, e ->> 'kind' AS kind,
      left(coalesce(e ->> 'dim1', ''), 300) AS d1, left(coalesce(e ->> 'dim2', ''), 300) AS d2, left(coalesce(e ->> 'dim3', ''), 300) AS d3
      FROM jsonb_array_elements(p_rows) e
     WHERE coalesce(e ->> 'date', '') ~ '^\d{4}-\d{2}-\d{2}$'
       AND e ->> 'kind' IN ('total', 'location', 'source', 'landing', 'device')
  ) r
  WHERE r.day BETWEEN p_since AND p_until
  ORDER BY r.day, r.kind, r.d1, r.d2, r.d3;
  GET DIAGNOSTICS n = ROW_COUNT;
  -- A sync state left from an older property starts over.
  DELETE FROM public.ga_sync st WHERE st.sub_account_id = l.sub_account_id AND st.property_id <> l.property_id;
  INSERT INTO public.ga_sync AS st (agency_id, sub_account_id, property_id, synced_at, backfilled_from, backfill_done_at, retry_at, error)
  VALUES (l.agency_id, l.sub_account_id, l.property_id, CASE WHEN p_recent THEN now() END, p_backfilled_from,
    CASE WHEN p_backfill_done THEN now() END, NULL, NULL)
  ON CONFLICT (sub_account_id) DO UPDATE SET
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
REVOKE ALL ON FUNCTION app.ga_sync_save(uuid, text, date, date, jsonb, boolean, date, boolean) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.ga_sync_save(uuid, text, date, date, jsonb, boolean, date, boolean) TO app_service;
--> statement-breakpoint

-- A sync that couldn't run (no token, a refused token, Google's quota): the error is kept and it isn't tried again
-- before p_retry_minutes (1 minute to 1 day). Numbers already saved stay.
CREATE FUNCTION app.ga_sync_fail(p_sub_account_id uuid, p_property_id text, p_error text, p_retry_minutes int) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM set_config('app.syncing', 'on', true);
  DELETE FROM public.ga_sync st WHERE st.sub_account_id = p_sub_account_id AND st.property_id <> p_property_id;
  INSERT INTO public.ga_sync AS st (agency_id, sub_account_id, property_id, retry_at, error)
  SELECT l.agency_id, l.sub_account_id, l.property_id,
    now() + make_interval(mins => least(greatest(coalesce(p_retry_minutes, 60), 1), 1440)), left(coalesce(p_error, 'error'), 300)
    FROM public.ga_links l WHERE l.sub_account_id = p_sub_account_id AND l.property_id = p_property_id
  ON CONFLICT (sub_account_id) DO UPDATE SET retry_at = EXCLUDED.retry_at, error = EXCLUDED.error;
  PERFORM set_config('app.syncing', '', true);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.ga_sync_fail(uuid, text, text, int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.ga_sync_fail(uuid, text, text, int) TO app_service;
--> statement-breakpoint

-- Unlinking a property, or switching to another one, removes the old property's stored numbers and sync state (the
-- link's change is audited, not every row), so Reporting only shows the linked property. Linking it again backfills again.
CREATE FUNCTION app.ga_forget() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF OLD.property_id IS NULL OR (TG_OP = 'UPDATE' AND NEW.property_id IS NOT DISTINCT FROM OLD.property_id) THEN
    RETURN NULL;
  END IF;
  PERFORM set_config('app.syncing', 'on', true);
  DELETE FROM public.ga_daily_metrics d WHERE d.sub_account_id = OLD.sub_account_id AND d.property_id = OLD.property_id;
  DELETE FROM public.ga_sync s WHERE s.sub_account_id = OLD.sub_account_id AND s.property_id = OLD.property_id;
  PERFORM set_config('app.syncing', '', true);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.ga_forget() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER ga_forget AFTER UPDATE OF property_id OR DELETE ON public.ga_links FOR EACH ROW EXECUTE FUNCTION app.ga_forget();
--> statement-breakpoint

-- 8. Published pages: the GA4 Measurement ID whose gtag.js loads on the client's own domains (docs/GOOGLE_ANALYTICS.md
-- "Tag on funnel pages"): the site's own setting (Pages → Tracking), else the linked property's web stream. Only a
-- well-formed G-… id gets through. Otherwise unchanged from 0172.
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
    'ga4_id', (SELECT g FROM (VALUES (coalesce(st.ga4_measurement_id, gl.measurement_id))) v(g) WHERE g ~ '^G-[A-Z0-9]{4,20}$'))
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
