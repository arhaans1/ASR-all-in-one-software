-- Funnel stats (docs/FUNNELS.md "Stats"): page views counted by the published pages' tracker.
-- Rows are only removed by cascades and the 100-day prune; a cascade is audited, the prune isn't (it would log every row).
CREATE TRIGGER audit AFTER DELETE ON public.page_visits FOR EACH ROW
  WHEN (coalesce(current_setting('app.pruning', true), '') <> 'on') EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.page_visits ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.page_visits FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.page_visits FROM authenticated;
--> statement-breakpoint
CREATE POLICY page_visits_select ON public.page_visits FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'funnels'));
--> statement-breakpoint

-- A view of a published page by a visitor (from the page's signed token, checked by the app): one row per page,
-- visitor and day in the account's time zone, counting the views that day.
CREATE FUNCTION app.record_page_view(p_page uuid, p_visitor uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.page_visits AS v (agency_id, sub_account_id, page_id, visitor_id, day)
  SELECT p.agency_id, p.sub_account_id, p.id, p_visitor, (now() AT TIME ZONE coalesce(nullif(s.timezone, ''), 'Asia/Kolkata'))::date
  FROM public.pages p JOIN public.sub_accounts s ON s.id = p.sub_account_id
  WHERE p.id = p_page AND p.published_at IS NOT NULL AND s.deleted_at IS NULL AND p_visitor IS NOT NULL
  ON CONFLICT (page_id, day, visitor_id) DO UPDATE SET views = least(v.views + 1, 1000000);
$$;
--> statement-breakpoint

-- Removes page views older than 100 days (the jobs tick), at most 5000 a call.
CREATE FUNCTION app.page_visits_prune(p_limit int) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  n int;
BEGIN
  PERFORM set_config('app.pruning', 'on', true);
  WITH old AS (
    SELECT page_id, day, visitor_id FROM public.page_visits
    WHERE day < (now() AT TIME ZONE 'UTC')::date - 100 ORDER BY day LIMIT greatest(least(p_limit, 5000), 0)
  ), gone AS (
    DELETE FROM public.page_visits v USING old
    WHERE v.page_id = old.page_id AND v.day = old.day AND v.visitor_id = old.visitor_id RETURNING 1
  )
  SELECT count(*)::int INTO n FROM gone;
  PERFORM set_config('app.pruning', '', true);
  RETURN n;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.record_page_view(uuid, uuid), app.page_visits_prune(int) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.record_page_view(uuid, uuid), app.page_visits_prune(int) TO app_service;
