-- Published pages on clients' own domains are served from the edge cache (docs/FUNNELS.md "Speed"). A change to
-- anything a live page shows marks the client account's cache tag ("site:<account id>", and "domain:<host>" for domain
-- changes) here; the every-minute tick purges the marked tags (app.public_cache_claim) and publishing purges at once.
-- A queue of cache tags, not tenant data: nobody can read it; only the trigger and app_service's claim touch it.
CREATE TABLE app.public_cache_dirty (
  tag text PRIMARY KEY,
  marked_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
ALTER TABLE app.public_cache_dirty ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON app.public_cache_dirty FROM public, anon, authenticated;
--> statement-breakpoint

-- Row trigger: marks the row's account (TG_ARGV[0] names the account id column: sub_account_id, or id on
-- sub_accounts). On domains it also marks the old and new host, whose "which account and page is here" answer changes.
CREATE FUNCTION app.mark_public_cache() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r jsonb := to_jsonb(CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END);
  o jsonb := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) END;
  v_sub text := r ->> TG_ARGV[0];
BEGIN
  IF v_sub IS NOT NULL THEN
    INSERT INTO app.public_cache_dirty (tag) VALUES ('site:' || v_sub) ON CONFLICT (tag) DO NOTHING;
  END IF;
  IF o IS NOT NULL AND (o ->> TG_ARGV[0]) IS DISTINCT FROM v_sub AND (o ->> TG_ARGV[0]) IS NOT NULL THEN
    INSERT INTO app.public_cache_dirty (tag) VALUES ('site:' || (o ->> TG_ARGV[0])) ON CONFLICT (tag) DO NOTHING;
  END IF;
  IF TG_TABLE_NAME = 'domains' THEN
    INSERT INTO app.public_cache_dirty (tag)
    SELECT 'domain:' || lower(h) FROM unnest(ARRAY[r ->> 'hostname', o ->> 'hostname']) AS h WHERE h IS NOT NULL
    ON CONFLICT (tag) DO NOTHING;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.mark_public_cache() FROM public;
--> statement-breakpoint

-- Pages: only what visitors see (publishing, unpublishing, the address), not the editor's draft saves.
CREATE TRIGGER public_cache AFTER INSERT OR DELETE ON public.pages
FOR EACH ROW EXECUTE FUNCTION app.mark_public_cache('sub_account_id');
--> statement-breakpoint
CREATE TRIGGER public_cache_update AFTER UPDATE ON public.pages
FOR EACH ROW WHEN (OLD.published_content IS DISTINCT FROM NEW.published_content OR OLD.published_at IS DISTINCT FROM NEW.published_at OR OLD.slug IS DISTINCT FROM NEW.slug)
EXECUTE FUNCTION app.mark_public_cache('sub_account_id');
--> statement-breakpoint
CREATE TRIGGER public_cache AFTER INSERT OR UPDATE OR DELETE ON public.funnels FOR EACH ROW EXECUTE FUNCTION app.mark_public_cache('sub_account_id');
--> statement-breakpoint
CREATE TRIGGER public_cache AFTER INSERT OR UPDATE OR DELETE ON public.funnel_steps FOR EACH ROW EXECUTE FUNCTION app.mark_public_cache('sub_account_id');
--> statement-breakpoint
CREATE TRIGGER public_cache AFTER INSERT OR UPDATE OR DELETE ON public.forms FOR EACH ROW EXECUTE FUNCTION app.mark_public_cache('sub_account_id');
--> statement-breakpoint
CREATE TRIGGER public_cache AFTER INSERT OR UPDATE OR DELETE ON public.domains FOR EACH ROW EXECUTE FUNCTION app.mark_public_cache('sub_account_id');
--> statement-breakpoint
CREATE TRIGGER public_cache AFTER INSERT OR UPDATE OR DELETE ON public.site_tracking_settings FOR EACH ROW EXECUTE FUNCTION app.mark_public_cache('sub_account_id');
--> statement-breakpoint
CREATE TRIGGER public_cache AFTER INSERT OR UPDATE OR DELETE ON public.meta_datasets FOR EACH ROW EXECUTE FUNCTION app.mark_public_cache('sub_account_id');
--> statement-breakpoint
CREATE TRIGGER public_cache AFTER INSERT OR UPDATE OR DELETE ON public.custom_values FOR EACH ROW EXECUTE FUNCTION app.mark_public_cache('sub_account_id');
--> statement-breakpoint
CREATE TRIGGER public_cache AFTER INSERT OR UPDATE OR DELETE ON public.custom_field_definitions FOR EACH ROW EXECUTE FUNCTION app.mark_public_cache('sub_account_id');
--> statement-breakpoint
CREATE TRIGGER public_cache AFTER INSERT OR UPDATE OR DELETE ON public.calendars FOR EACH ROW EXECUTE FUNCTION app.mark_public_cache('sub_account_id');
--> statement-breakpoint
-- Booking pages show busy times: a new, moved or cancelled booking refreshes them.
CREATE TRIGGER public_cache AFTER INSERT OR UPDATE OR DELETE ON public.appointments FOR EACH ROW EXECUTE FUNCTION app.mark_public_cache('sub_account_id');
--> statement-breakpoint
CREATE TRIGGER public_cache AFTER INSERT OR UPDATE OR DELETE ON public.products FOR EACH ROW EXECUTE FUNCTION app.mark_public_cache('sub_account_id');
--> statement-breakpoint
CREATE TRIGGER public_cache AFTER INSERT OR UPDATE OR DELETE ON public.page_ab_tests FOR EACH ROW EXECUTE FUNCTION app.mark_public_cache('sub_account_id');
--> statement-breakpoint
CREATE TRIGGER public_cache AFTER INSERT OR UPDATE OR DELETE ON public.global_sections FOR EACH ROW EXECUTE FUNCTION app.mark_public_cache('sub_account_id');
--> statement-breakpoint
CREATE TRIGGER public_cache AFTER UPDATE OR DELETE ON public.reputation_requests FOR EACH ROW EXECUTE FUNCTION app.mark_public_cache('sub_account_id');
--> statement-breakpoint
CREATE TRIGGER public_cache AFTER UPDATE OR DELETE ON public.sub_accounts FOR EACH ROW EXECUTE FUNCTION app.mark_public_cache('id');
--> statement-breakpoint

-- The tick takes the marked tags (oldest first) and purges them.
CREATE FUNCTION app.public_cache_claim(p_limit int DEFAULT 200) RETURNS SETOF text
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  DELETE FROM app.public_cache_dirty d
  WHERE d.tag IN (SELECT tag FROM app.public_cache_dirty ORDER BY marked_at LIMIT greatest(1, least(p_limit, 1000)) FOR UPDATE SKIP LOCKED)
  RETURNING d.tag;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.public_cache_claim(int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.public_cache_claim(int) TO app_service;
--> statement-breakpoint

-- For visitors: true while a page is in a running split test. Such a page shows each visitor their own version, so it
-- isn't served from the edge cache.
CREATE FUNCTION app.page_ab_running(p_page_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.page_ab_tests x WHERE x.page_id = p_page_id AND x.status = 'running');
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.page_ab_running(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.page_ab_running(uuid) TO anon, authenticated;
