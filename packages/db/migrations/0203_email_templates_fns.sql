-- Email templates (docs/EMAIL-TEMPLATES.md): saved email designs the team starts broadcasts and automation
-- emails from. Everyone who sends from the account (broadcasts or automations) reads them; people who can
-- send broadcasts or edit automations write them.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.email_templates FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.email_templates FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.email_templates ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY email_templates_select ON public.email_templates FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'conversations') OR app.has_module(sub_account_id, 'automations'));
--> statement-breakpoint
CREATE POLICY email_templates_insert ON public.email_templates FOR INSERT TO authenticated
  WITH CHECK (app.can(sub_account_id, 'conversations.broadcast') OR app.can(sub_account_id, 'automations.edit'));
--> statement-breakpoint
CREATE POLICY email_templates_update ON public.email_templates FOR UPDATE TO authenticated
  USING (app.can(sub_account_id, 'conversations.broadcast') OR app.can(sub_account_id, 'automations.edit'))
  WITH CHECK (app.can(sub_account_id, 'conversations.broadcast') OR app.can(sub_account_id, 'automations.edit'));
--> statement-breakpoint
CREATE POLICY email_templates_delete ON public.email_templates FOR DELETE TO authenticated
  USING (app.can(sub_account_id, 'conversations.broadcast') OR app.can(sub_account_id, 'automations.edit'));
--> statement-breakpoint
REVOKE ALL ON public.email_templates FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON public.email_templates TO authenticated;
--> statement-breakpoint
-- The account and author are fixed once written.
GRANT UPDATE (name, subject, design) ON public.email_templates TO authenticated;
