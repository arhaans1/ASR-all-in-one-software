-- Old web addresses of pages (funnel editor, T1). Changing a page's slug records the old one, and
-- visitors to it are sent on with a 308 to the page's current address.

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.page_slug_history FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.page_slug_history FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.page_slug_history ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- People who can open pages can see a page's old addresses. Rows are written only by the trigger below.
CREATE POLICY page_slug_history_select ON public.page_slug_history FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'funnels'));
--> statement-breakpoint
REVOKE ALL ON public.page_slug_history FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT ON public.page_slug_history TO authenticated;
--> statement-breakpoint

-- Records the old slug whenever a page's slug changes (whoever changes it: page editor, funnel
-- editor, MCP). An old address reused later points at the page that most recently left it.
CREATE OR REPLACE FUNCTION app.record_page_slug() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.slug IS DISTINCT FROM OLD.slug THEN
    INSERT INTO public.page_slug_history (agency_id, sub_account_id, page_id, old_slug)
    VALUES (OLD.agency_id, OLD.sub_account_id, OLD.id, OLD.slug)
    ON CONFLICT (sub_account_id, old_slug) DO UPDATE SET page_id = EXCLUDED.page_id;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.record_page_slug() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER record_page_slug AFTER UPDATE OF slug ON public.pages FOR EACH ROW EXECUTE FUNCTION app.record_page_slug();
--> statement-breakpoint

-- For visitors: where an old address of a published page lives now (its current slug), or NULL.
-- Nothing is redirected while a published page holds that address itself.
CREATE OR REPLACE FUNCTION app.page_slug_redirect(p_sub_account_id uuid, p_slug text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.slug
  FROM public.page_slug_history h JOIN public.pages p ON p.id = h.page_id
  WHERE h.sub_account_id = p_sub_account_id AND h.old_slug = p_slug
    AND p.published_content IS NOT NULL AND p.slug <> p_slug
    AND NOT EXISTS (SELECT 1 FROM public.pages x WHERE x.sub_account_id = p_sub_account_id AND x.slug = p_slug AND x.published_content IS NOT NULL)
  LIMIT 1;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.page_slug_redirect(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.page_slug_redirect(uuid, text) TO anon, authenticated;
