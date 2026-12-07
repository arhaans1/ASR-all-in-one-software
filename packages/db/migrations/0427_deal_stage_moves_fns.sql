-- Deal stage history (docs/REPORTING.md "Pipeline"). A trigger on opportunities adds a row whenever a deal is added
-- or enters another stage or pipeline (by anyone: the board, imports, automations, the AI connector); nobody writes
-- the rows directly. People who can see the deal (opportunities module and data scope) read its history.
ALTER TABLE public.deal_stage_moves ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY deal_stage_moves_select ON public.deal_stage_moves FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'opportunities') AND EXISTS (SELECT 1 FROM public.opportunities o WHERE o.id = opportunity_id));
--> statement-breakpoint
REVOKE ALL ON public.deal_stage_moves FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.deal_stage_moves FROM authenticated;
--> statement-breakpoint
CREATE TRIGGER audit AFTER DELETE ON public.deal_stage_moves FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE FUNCTION app.opportunity_stage_move() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.stage_id IS NOT DISTINCT FROM OLD.stage_id AND NEW.pipeline_id IS NOT DISTINCT FROM OLD.pipeline_id THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.deal_stage_moves (agency_id, sub_account_id, opportunity_id, pipeline_id, from_stage_id, stage_id, moved_by)
  VALUES (NEW.agency_id, NEW.sub_account_id, NEW.id, NEW.pipeline_id,
    CASE WHEN TG_OP = 'UPDATE' AND NEW.pipeline_id = OLD.pipeline_id THEN OLD.stage_id END, NEW.stage_id,
    (SELECT p.id FROM public.profiles p WHERE p.id = auth.uid()));
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.opportunity_stage_move() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER opportunity_stage_move AFTER INSERT OR UPDATE OF stage_id, pipeline_id ON public.opportunities
  FOR EACH ROW EXECUTE FUNCTION app.opportunity_stage_move();
