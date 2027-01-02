-- "AI answer check by subaccount" in Agency settings (docs/FORMS.md "Who may use it"): people with the agency's "AI
-- settings and keys" permission see and change it too, not only team managers.
ALTER POLICY agency_ai_lead_checks_select ON public.agency_ai_lead_checks
  USING (app.can_agency(agency_id, 'ai_settings.manage') OR app.can_agency(agency_id, 'team.manage'));
--> statement-breakpoint
ALTER POLICY sub_account_lead_checks_select ON public.sub_account_lead_checks
  USING (app.can_agency(agency_id, 'ai_settings.manage') OR app.can_agency(agency_id, 'team.manage'));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.form_ai_status(p_sub uuid) RETURNS TABLE (state text, provider text, can_manage boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.form_ai_state(p_sub), (SELECT k.provider FROM app.ai_key_resolve(p_sub, NULL) k),
    coalesce((SELECT app.can_agency(s.agency_id, 'ai_settings.manage') OR app.can_agency(s.agency_id, 'team.manage') FROM public.sub_accounts s WHERE s.id = p_sub), false)
  WHERE app.has_module(p_sub, 'funnels');
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.save_ai_lead_check_accounts(p_agency uuid, p_scope text, p_changes jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record;
BEGIN
  IF NOT (coalesce(app.can_agency(p_agency, 'ai_settings.manage'), false) OR coalesce(app.can_agency(p_agency, 'team.manage'), false)) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p_scope NOT IN ('selected', 'all') THEN RAISE EXCEPTION 'pick selected subaccounts or all subaccounts' USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.agency_ai_lead_checks g WHERE g.agency_id = p_agency AND g.enabled) THEN
    RAISE EXCEPTION 'the AI answer check isn''t turned on for your agency yet' USING ERRCODE = '22023';
  END IF;
  IF p_scope IS NOT NULL THEN UPDATE public.agency_ai_lead_checks SET scope = p_scope, updated_by = auth.uid() WHERE agency_id = p_agency; END IF;
  FOR c IN SELECT x.id, x.ai FROM jsonb_to_recordset(coalesce(p_changes, '[]'::jsonb)) AS x(id uuid, ai boolean) LOOP
    IF NOT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = c.id AND s.agency_id = p_agency AND s.deleted_at IS NULL) THEN
      RAISE EXCEPTION 'that subaccount isn''t in this agency' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.sub_account_lead_checks AS l (agency_id, sub_account_id, ai) VALUES (p_agency, c.id, c.ai)
    ON CONFLICT (sub_account_id) DO UPDATE SET ai = coalesce(excluded.ai, l.ai);
  END LOOP;
END; $$;
