-- Meta Ads creatives (docs/META_ADS.md "Creatives"): each linked ad account's ads with their creative and live status,
-- for the Creatives leaderboard and the drill-down's status badges. Only the insights sync writes them, through
-- app.meta_creatives_save for the server's service role; people with Meta Ads or Reporting read them (RLS).

CREATE TRIGGER audit AFTER DELETE ON public.meta_ad_creatives FOR EACH ROW
  WHEN (coalesce(current_setting('app.syncing', true), '') <> 'on') EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.meta_ad_creatives FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
ALTER TABLE public.meta_ad_creatives ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.meta_ad_creatives FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.meta_ad_creatives FROM authenticated;
--> statement-breakpoint
GRANT SELECT ON public.meta_ad_creatives TO authenticated;
--> statement-breakpoint
CREATE POLICY meta_ad_creatives_select ON public.meta_ad_creatives FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'meta_ads') OR app.has_module(sub_account_id, 'reporting'));
--> statement-breakpoint

-- A web address from Meta's JSON: https only, else nothing.
CREATE FUNCTION app.meta_url(p text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN length(p) <= 2000 AND p ~ '^https://[^\s<>"]+$' THEN p END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.meta_url(text) FROM public, anon, authenticated;
--> statement-breakpoint

-- Saves the ads Meta listed for one linked ad account (added or updated; an ad Meta no longer lists keeps its last
-- details, so older days still show their picture). Returns how many were saved.
CREATE FUNCTION app.meta_creatives_save(p_account uuid, p_rows jsonb) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  a record;
  n int;
BEGIN
  SELECT x.agency_id, x.sub_account_id, x.ad_account_id INTO a FROM public.meta_ad_accounts x WHERE x.id = p_account;
  IF NOT FOUND THEN RETURN 0; END IF;
  IF jsonb_typeof(coalesce(p_rows, 'null'::jsonb)) <> 'array' OR jsonb_array_length(p_rows) > 20000 THEN
    RAISE EXCEPTION 'bad rows' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.meta_ad_creatives AS c (
    agency_id, sub_account_id, ad_account_id, ad_id, ad_name, campaign_id, adset_id, effective_status, creative_id,
    thumbnail_url, image_url, body, title, call_to_action_type, object_type, video_id, preview_url, synced_at)
  SELECT DISTINCT ON (r.ad_id)
    a.agency_id, a.sub_account_id, a.ad_account_id, r.ad_id, left(r.j ->> 'ad_name', 400),
    CASE WHEN r.j ->> 'campaign_id' ~ '^[0-9]{1,40}$' THEN r.j ->> 'campaign_id' END,
    CASE WHEN r.j ->> 'adset_id' ~ '^[0-9]{1,40}$' THEN r.j ->> 'adset_id' END,
    CASE WHEN upper(r.j ->> 'effective_status') ~ '^[A-Z_]{1,40}$' THEN upper(r.j ->> 'effective_status') END,
    CASE WHEN r.j ->> 'creative_id' ~ '^[0-9]{1,40}$' THEN r.j ->> 'creative_id' END,
    app.meta_url(r.j ->> 'thumbnail_url'), app.meta_url(r.j ->> 'image_url'),
    left(r.j ->> 'body', 4000), left(r.j ->> 'title', 400),
    CASE WHEN upper(r.j ->> 'call_to_action_type') ~ '^[A-Z_]{1,60}$' THEN upper(r.j ->> 'call_to_action_type') END,
    CASE WHEN upper(r.j ->> 'object_type') ~ '^[A-Z_]{1,40}$' THEN upper(r.j ->> 'object_type') END,
    CASE WHEN r.j ->> 'video_id' ~ '^[0-9]{1,40}$' THEN r.j ->> 'video_id' END,
    app.meta_url(r.j ->> 'preview_url'), now()
  FROM (
    SELECT e AS j, e ->> 'ad_id' AS ad_id FROM jsonb_array_elements(p_rows) e WHERE coalesce(e ->> 'ad_id', '') ~ '^[0-9]{1,40}$'
  ) r
  ORDER BY r.ad_id
  ON CONFLICT (sub_account_id, ad_account_id, ad_id) DO UPDATE SET
    ad_name = EXCLUDED.ad_name, campaign_id = EXCLUDED.campaign_id, adset_id = EXCLUDED.adset_id,
    effective_status = EXCLUDED.effective_status, creative_id = EXCLUDED.creative_id,
    thumbnail_url = coalesce(EXCLUDED.thumbnail_url, c.thumbnail_url), image_url = coalesce(EXCLUDED.image_url, c.image_url),
    body = EXCLUDED.body, title = EXCLUDED.title, call_to_action_type = EXCLUDED.call_to_action_type,
    object_type = EXCLUDED.object_type, video_id = EXCLUDED.video_id, preview_url = coalesce(EXCLUDED.preview_url, c.preview_url),
    synced_at = now();
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.meta_creatives_save(uuid, jsonb) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.meta_creatives_save(uuid, jsonb) TO app_service;
--> statement-breakpoint

-- Unlinking an ad account also removes its creatives (with its stored numbers and sync state, as in 1471).
CREATE OR REPLACE FUNCTION app.meta_insights_forget() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM set_config('app.syncing', 'on', true);
  DELETE FROM public.meta_daily_insights d WHERE d.sub_account_id = OLD.sub_account_id AND d.ad_account_id = OLD.ad_account_id;
  DELETE FROM public.meta_insights_sync s WHERE s.sub_account_id = OLD.sub_account_id AND s.ad_account_id = OLD.ad_account_id;
  DELETE FROM public.meta_ad_creatives c WHERE c.sub_account_id = OLD.sub_account_id AND c.ad_account_id = OLD.ad_account_id;
  PERFORM set_config('app.syncing', '', true);
  RETURN OLD;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.meta_insights_forget() FROM public, anon, authenticated;
