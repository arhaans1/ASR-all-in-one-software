-- Pop-up numbers (docs/FUNNELS.md "Pop-up numbers"): how often each pop-up on a published page opened, and whether the
-- visitor sent its form or booked in it, counted by the page's tracker. Rows are only removed by cascades and the
-- 100-day prune; a cascade is audited, the prune isn't (it would log every row).
CREATE TRIGGER audit AFTER DELETE ON public.page_popup_visits FOR EACH ROW
  WHEN (coalesce(current_setting('app.pruning', true), '') <> 'on') EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.page_popup_visits ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.page_popup_visits FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.page_popup_visits FROM authenticated;
--> statement-breakpoint
CREATE POLICY page_popup_visits_select ON public.page_popup_visits FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'funnels'));
--> statement-breakpoint

-- One event from a published page's tracker (the app checks the signed page token first): 'open' (the pop-up opened)
-- or 'convert' (the visitor sent its form or booked in it). Only for a pop-up the published page has: "main" (the old
-- single `popup` field, or a "main" entry) or an id in its `popups`. One row per page, pop-up, visitor and day in the
-- account's time zone; a 'convert' alone still counts one open.
CREATE FUNCTION app.record_popup_event(p_page uuid, p_popup text, p_visitor uuid, p_event text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.page_popup_visits AS v (agency_id, sub_account_id, page_id, popup_id, visitor_id, day, converted)
  SELECT pg.agency_id, pg.sub_account_id, pg.id, p_popup, p_visitor,
    (now() AT TIME ZONE coalesce(nullif(s.timezone, ''), 'Asia/Kolkata'))::date, p_event = 'convert'
  FROM public.pages pg JOIN public.sub_accounts s ON s.id = pg.sub_account_id
  WHERE pg.id = p_page AND pg.published_at IS NOT NULL AND s.deleted_at IS NULL AND p_visitor IS NOT NULL
    AND p_event IN ('open', 'convert') AND p_popup ~ '^(main|pp-[a-z0-9]{4,20})$'
    AND jsonb_typeof(pg.published_content) = 'object'
    AND (
      (p_popup = 'main' AND jsonb_typeof(pg.published_content -> 'popup') = 'object')
      OR (jsonb_typeof(pg.published_content -> 'popups') = 'array'
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(pg.published_content -> 'popups') e WHERE e ->> 'id' = p_popup))
    )
  ON CONFLICT (page_id, popup_id, day, visitor_id) DO UPDATE SET
    opens = CASE WHEN p_event = 'open' THEN least(v.opens + 1, 1000000) ELSE v.opens END,
    converted = v.converted OR excluded.converted;
$$;
--> statement-breakpoint

-- Removes pop-up numbers older than 100 days (the jobs tick), at most 5000 a call.
CREATE FUNCTION app.page_popup_visits_prune(p_limit int) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  n int;
BEGIN
  PERFORM set_config('app.pruning', 'on', true);
  WITH old AS (
    SELECT page_id, popup_id, day, visitor_id FROM public.page_popup_visits
    WHERE day < (now() AT TIME ZONE 'UTC')::date - 100 ORDER BY day LIMIT greatest(least(p_limit, 5000), 0)
  ), gone AS (
    DELETE FROM public.page_popup_visits v USING old
    WHERE v.page_id = old.page_id AND v.popup_id = old.popup_id AND v.day = old.day AND v.visitor_id = old.visitor_id RETURNING 1
  )
  SELECT count(*)::int INTO n FROM gone;
  PERFORM set_config('app.pruning', '', true);
  RETURN n;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.record_popup_event(uuid, text, uuid, text), app.page_popup_visits_prune(int) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.record_popup_event(uuid, text, uuid, text), app.page_popup_visits_prune(int) TO app_service;
