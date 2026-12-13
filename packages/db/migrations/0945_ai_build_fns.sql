-- Build with AI (docs/AI-BUILDER.md): sessions, their chat thread and version checkpoints. People with the Funnels module
-- use them, like page writing with AI; what the chat's tools change (funnels, pages, forms, calendars) is checked by
-- those tables' own rules. Messages and checkpoints are written once and never changed; they go with their session.
ALTER TABLE public.ai_build_sessions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.ai_build_messages ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.ai_build_checkpoints ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY ai_build_sessions_all ON public.ai_build_sessions FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'funnels')) WITH CHECK (app.has_module(sub_account_id, 'funnels'));
--> statement-breakpoint
CREATE POLICY ai_build_messages_select ON public.ai_build_messages FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'funnels'));
--> statement-breakpoint
CREATE POLICY ai_build_messages_insert ON public.ai_build_messages FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'funnels'));
--> statement-breakpoint
CREATE POLICY ai_build_checkpoints_select ON public.ai_build_checkpoints FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'funnels'));
--> statement-breakpoint
CREATE POLICY ai_build_checkpoints_insert ON public.ai_build_checkpoints FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'funnels'));
--> statement-breakpoint
REVOKE ALL ON public.ai_build_sessions, public.ai_build_messages, public.ai_build_checkpoints FROM anon;
--> statement-breakpoint
REVOKE UPDATE, DELETE ON public.ai_build_messages, public.ai_build_checkpoints FROM authenticated;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.ai_build_sessions FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.ai_build_sessions FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.ai_build_messages FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.ai_build_checkpoints FOR EACH ROW EXECUTE FUNCTION app.audit_row();
