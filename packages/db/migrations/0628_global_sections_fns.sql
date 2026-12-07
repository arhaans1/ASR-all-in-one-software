-- Global sections (docs/FUNNELS.md "Global sections"): like pages, everyone with the Funnels module reads and edits
-- them (the same rule as public.pages). Changes are audited.
ALTER TABLE public.global_sections ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.global_sections FROM anon;
--> statement-breakpoint
REVOKE TRUNCATE ON public.global_sections FROM authenticated;
--> statement-breakpoint
CREATE POLICY global_sections_all ON public.global_sections FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'funnels')) WITH CHECK (app.has_module(sub_account_id, 'funnels'));
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.global_sections FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.global_sections FOR EACH ROW EXECUTE FUNCTION app.audit_row();
