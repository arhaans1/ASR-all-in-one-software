-- Contacts › Tags › New tag (and MCP create_tag): tags listed before any contact has them. Everyone with the contacts
-- module sees the list; adding, renaming and removing a listed tag needs "Edit contacts".
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.contact_tags FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.contact_tags FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.contact_tags ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY contact_tags_select ON public.contact_tags FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'contacts'));
--> statement-breakpoint
CREATE POLICY contact_tags_write ON public.contact_tags FOR ALL TO authenticated
  USING (app.can(sub_account_id, 'contacts.edit')) WITH CHECK (app.can(sub_account_id, 'contacts.edit'));
--> statement-breakpoint
REVOKE ALL ON public.contact_tags FROM anon;
