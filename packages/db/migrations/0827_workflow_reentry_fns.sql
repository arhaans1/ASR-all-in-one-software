-- "Allow re-entry" off (docs/AUTOMATIONS-MCP.md): a contact who already went through the automation once, whatever the
-- outcome, isn't started again. Test runs neither count nor are blocked. Every enrollment path inserts with
-- ON CONFLICT DO NOTHING RETURNING and handles no row, like app.skip_locked_enrollment (0310).
CREATE FUNCTION app.skip_repeat_enrollment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.contact_id IS NULL OR coalesce(NEW.context, '{}'::jsonb) @> '{"test":true}' THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM public.workflows w WHERE w.id = NEW.workflow_id AND NOT w.allow_reentry)
     AND EXISTS (SELECT 1 FROM public.workflow_enrollments e
                 WHERE e.workflow_id = NEW.workflow_id AND e.contact_id = NEW.contact_id
                   AND NOT (coalesce(e.context, '{}'::jsonb) @> '{"test":true}')) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.skip_repeat_enrollment() FROM public;
--> statement-breakpoint
CREATE TRIGGER skip_repeat_enrollment BEFORE INSERT ON public.workflow_enrollments FOR EACH ROW EXECUTE FUNCTION app.skip_repeat_enrollment();
