-- Snippets (docs/CONVERSATIONS.md "Snippets"): saved replies shared by the client account's team. Everyone who can
-- open conversations reads them; people who can send messages add, change and delete them.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.message_snippets FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.message_snippets FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.message_snippets ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY message_snippets_select ON public.message_snippets FOR SELECT TO authenticated
  USING (app.can(sub_account_id, 'conversations.view'));
--> statement-breakpoint
CREATE POLICY message_snippets_insert ON public.message_snippets FOR INSERT TO authenticated
  WITH CHECK (app.can(sub_account_id, 'conversations.send') AND created_by = auth.uid());
--> statement-breakpoint
CREATE POLICY message_snippets_update ON public.message_snippets FOR UPDATE TO authenticated
  USING (app.can(sub_account_id, 'conversations.send'))
  WITH CHECK (app.can(sub_account_id, 'conversations.send'));
--> statement-breakpoint
CREATE POLICY message_snippets_delete ON public.message_snippets FOR DELETE TO authenticated
  USING (app.can(sub_account_id, 'conversations.send'));
--> statement-breakpoint
REVOKE ALL ON public.message_snippets FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON public.message_snippets TO authenticated;
--> statement-breakpoint
-- The account and author are fixed once written.
GRANT UPDATE (name, subject, body) ON public.message_snippets TO authenticated;
