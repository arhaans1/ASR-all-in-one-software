-- Automation version history (docs/AUTOMATIONS-MCP.md "Version history"). A save that changes a workflow's name,
-- trigger, steps or goals keeps what was there before, newest 50 per workflow. Only this trigger writes versions;
-- everyone who can open automations reads them; restoring is an ordinary save of the workflow (its own RLS).

ALTER TABLE public.workflow_versions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.workflow_versions FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.workflow_versions FROM authenticated;
--> statement-breakpoint
CREATE POLICY workflow_versions_select ON public.workflow_versions FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'automations'));
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.workflow_versions FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE FUNCTION app.keep_workflow_version() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.name IS NOT DISTINCT FROM OLD.name AND NEW.trigger IS NOT DISTINCT FROM OLD.trigger
     AND NEW.steps IS NOT DISTINCT FROM OLD.steps AND NEW.exit_on IS NOT DISTINCT FROM OLD.exit_on THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.workflow_versions (agency_id, sub_account_id, workflow_id, name, trigger, steps, exit_on, replaced_by, created_at, saved_at)
  VALUES (OLD.agency_id, OLD.sub_account_id, OLD.id, OLD.name, OLD.trigger, OLD.steps, OLD.exit_on,
          (SELECT p.id FROM public.profiles p WHERE p.id = auth.uid()), clock_timestamp(), OLD.updated_at);
  DELETE FROM public.workflow_versions v
   WHERE v.id IN (SELECT o.id FROM public.workflow_versions o WHERE o.workflow_id = OLD.id ORDER BY o.created_at DESC, o.id DESC OFFSET 50);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.keep_workflow_version() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER keep_version AFTER UPDATE OF name, trigger, steps, exit_on ON public.workflows
  FOR EACH ROW EXECUTE FUNCTION app.keep_workflow_version();
