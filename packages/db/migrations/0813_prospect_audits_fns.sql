-- Prospecting (docs/PROSPECTING.md): website audits an agency runs on businesses it wants to win. Agency-level rows:
-- every member of the agency sees them and can add their own; the person who ran one, or an admin who manages the
-- agency's team, deletes it. Nothing changes a saved audit (no UPDATE).
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.prospect_audits FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.prospect_audits ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.prospect_audits FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON public.prospect_audits TO authenticated;
--> statement-breakpoint
CREATE POLICY prospect_audits_select ON public.prospect_audits FOR SELECT TO authenticated
  USING (app.is_agency_member(agency_id));
--> statement-breakpoint
CREATE POLICY prospect_audits_insert ON public.prospect_audits FOR INSERT TO authenticated
  WITH CHECK (app.is_agency_member(agency_id) AND created_by = (select auth.uid()));
--> statement-breakpoint
CREATE POLICY prospect_audits_delete ON public.prospect_audits FOR DELETE TO authenticated
  USING (app.is_agency_member(agency_id) AND (created_by = (select auth.uid()) OR app.can_agency(agency_id, 'team.manage')));
