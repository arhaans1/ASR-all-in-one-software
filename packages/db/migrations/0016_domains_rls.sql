-- Custom domains for client pages.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.domains
FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE OR UPDATE OF hostname, home_page_id ON public.domains
FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.domains ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY domains_select ON public.domains FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'funnels'));
--> statement-breakpoint
-- Managers add and remove domains; the home page must be one of the same client's pages.
CREATE POLICY domains_write ON public.domains FOR ALL TO authenticated
  USING (app.can_manage_sub_account(sub_account_id))
  WITH CHECK (
    app.can_manage_sub_account(sub_account_id)
    AND (home_page_id IS NULL OR EXISTS (
      SELECT 1 FROM public.pages p WHERE p.id = home_page_id AND p.sub_account_id = domains.sub_account_id))
  );
--> statement-breakpoint

-- For visitors: which client a hostname belongs to, and its home page's address.
CREATE FUNCTION app.resolve_domain(p_hostname text)
RETURNS TABLE (sub_account_id uuid, home_slug text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT d.sub_account_id, p.slug
  FROM public.domains d
  LEFT JOIN public.pages p ON p.id = d.home_page_id
  WHERE d.hostname = lower(p_hostname);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.resolve_domain(text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.resolve_domain(text) TO anon, authenticated;
