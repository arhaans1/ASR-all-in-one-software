-- Help center articles (docs/SUPPORT.md). Platform records, not tenant data: everyone signed in reads published
-- agency / account articles; admin articles, drafts and every change are for platform support staff only.

-- ── Support staff ────────────────────────────────────────────────────────────────────────────────────────────────
-- platform_admins.role: owner (everything), admin (agencies and plans), support (the support inbox and articles).
ALTER TABLE public.platform_admins ADD CONSTRAINT platform_admins_role_check CHECK (role IN ('owner', 'admin', 'support')) NOT VALID;
--> statement-breakpoint
CREATE FUNCTION app.is_support_staff() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = (SELECT auth.uid()) AND a.role IN ('owner', 'admin', 'support'));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.is_support_staff() FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.is_support_staff() TO authenticated;
--> statement-breakpoint

-- ── Articles ─────────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.kb_articles ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.kb_articles FROM anon;
--> statement-breakpoint
CREATE POLICY kb_articles_select ON public.kb_articles FOR SELECT TO authenticated
  USING ((published AND audience IN ('agency', 'account')) OR app.is_support_staff());
--> statement-breakpoint
CREATE POLICY kb_articles_insert ON public.kb_articles FOR INSERT TO authenticated WITH CHECK (app.is_support_staff());
--> statement-breakpoint
CREATE POLICY kb_articles_update ON public.kb_articles FOR UPDATE TO authenticated
  USING (app.is_support_staff()) WITH CHECK (app.is_support_staff());
--> statement-breakpoint
CREATE POLICY kb_articles_delete ON public.kb_articles FOR DELETE TO authenticated USING (app.is_support_staff());
--> statement-breakpoint
-- Who wrote and last changed an article is the signed-in person, whatever the app sends.
CREATE FUNCTION app.kb_articles_before_write() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_by := coalesce(auth.uid(), NEW.created_by);
  ELSE
    NEW.created_by := OLD.created_by;
    NEW.created_at := OLD.created_at;
  END IF;
  NEW.updated_by := coalesce(auth.uid(), NEW.updated_by);
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.kb_articles_before_write() FROM public;
--> statement-breakpoint
CREATE TRIGGER kb_articles_before_write BEFORE INSERT OR UPDATE ON public.kb_articles FOR EACH ROW EXECUTE FUNCTION app.kb_articles_before_write();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.kb_articles FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.kb_articles FOR EACH ROW EXECUTE FUNCTION app.audit_row();
