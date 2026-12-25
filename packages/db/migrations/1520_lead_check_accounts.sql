CREATE TABLE "sub_account_lead_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"email" boolean,
	"phone" boolean,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sub_account_lead_checks_sub_account_key" UNIQUE("sub_account_id")
);
--> statement-breakpoint
ALTER TABLE "agency_mailbox_checkers" ADD COLUMN "scope" text DEFAULT 'selected' NOT NULL;--> statement-breakpoint
ALTER TABLE "agency_phone_checkers" ADD COLUMN "scope" text DEFAULT 'selected' NOT NULL;--> statement-breakpoint
ALTER TABLE "sub_account_lead_checks" ADD CONSTRAINT "sub_account_lead_checks_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sub_account_lead_checks_agency_idx" ON "sub_account_lead_checks" USING btree ("agency_id");--> statement-breakpoint
ALTER TABLE "agency_mailbox_checkers" ADD CONSTRAINT "agency_mailbox_checkers_scope_check" CHECK ("agency_mailbox_checkers"."scope" in ('selected', 'all'));--> statement-breakpoint
ALTER TABLE "agency_phone_checkers" ADD CONSTRAINT "agency_phone_checkers_scope_check" CHECK ("agency_phone_checkers"."scope" in ('selected', 'all'));--> statement-breakpoint

-- Lead validation (docs/FORMS.md "Which subaccounts use the paid checks"): the agency's paid mailbox and phone checkers
-- run only on the subaccounts it chose. Safe rollout: every checker, saved ones included, starts on "selected", where
-- the agency's own workspace (kind 'internal') is on by default and clients are off until someone switches them on.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.sub_account_lead_checks FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON public.sub_account_lead_checks FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.sub_account_lead_checks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.sub_account_lead_checks FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT ON public.sub_account_lead_checks TO authenticated;
--> statement-breakpoint
CREATE POLICY sub_account_lead_checks_select ON public.sub_account_lead_checks FOR SELECT TO authenticated USING (app.can_agency(agency_id, 'team.manage'));
--> statement-breakpoint
GRANT SELECT (scope) ON public.agency_mailbox_checkers, public.agency_phone_checkers TO authenticated;
--> statement-breakpoint

-- The one place that decides whether a subaccount's forms use a paid check ('email' or 'phone'): 'on', 'account_off'
-- (the agency has it on, not for this subaccount) or 'agency_off' (not set up, or switched off for the agency).
CREATE FUNCTION app.lead_check_state(p_sub_account_id uuid, p_check text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN NOT coalesce(c.enabled, false) THEN 'agency_off'
    WHEN c.scope = 'all' OR coalesce(CASE p_check WHEN 'email' THEN l.email WHEN 'phone' THEN l.phone END, s.kind = 'internal') THEN 'on'
    ELSE 'account_off' END
  FROM public.sub_accounts s
  LEFT JOIN public.sub_account_lead_checks l ON l.sub_account_id = s.id
  LEFT JOIN LATERAL (
    SELECT m.enabled, m.scope FROM public.agency_mailbox_checkers m WHERE p_check = 'email' AND m.agency_id = s.agency_id
    UNION ALL
    SELECT p.enabled, p.scope FROM public.agency_phone_checkers p WHERE p_check = 'phone' AND p.agency_id = s.agency_id
  ) c ON true
  WHERE s.id = p_sub_account_id;
$$;
--> statement-breakpoint

-- For the note in Form Settings → Lead quality: anyone who can edit the account's forms. can_manage: may this person
-- change it in Agency settings (team.manage)?
CREATE FUNCTION app.lead_check_status(p_sub_account_id uuid) RETURNS TABLE (email text, phone text, can_manage boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.lead_check_state(p_sub_account_id, 'email'), app.lead_check_state(p_sub_account_id, 'phone'),
    coalesce(app.can_agency((SELECT s.agency_id FROM public.sub_accounts s WHERE s.id = p_sub_account_id), 'team.manage'), false)
  WHERE app.has_module(p_sub_account_id, 'funnels');
$$;
--> statement-breakpoint

-- Choose who uses the paid checks. A null scope stays as it is; p_changes is [{"id", "email", "phone"}], where a check
-- left out or null stays as it is. All or nothing: an account that isn't this agency's refuses the whole call.
CREATE FUNCTION app.save_lead_check_accounts(p_agency_id uuid, p_email_scope text, p_phone_scope text, p_changes jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record;
BEGIN
  IF NOT coalesce(app.can_agency(p_agency_id, 'team.manage'), false) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p_email_scope NOT IN ('selected', 'all') OR p_phone_scope NOT IN ('selected', 'all') THEN
    RAISE EXCEPTION 'pick selected subaccounts or all subaccounts' USING ERRCODE = '22023';
  END IF;
  IF p_email_scope IS NOT NULL THEN
    UPDATE public.agency_mailbox_checkers SET scope = p_email_scope WHERE agency_id = p_agency_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'save an API key under Email checking first' USING ERRCODE = '22023'; END IF;
  END IF;
  IF p_phone_scope IS NOT NULL THEN
    UPDATE public.agency_phone_checkers SET scope = p_phone_scope WHERE agency_id = p_agency_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'save a Twilio account under Phone verification first' USING ERRCODE = '22023'; END IF;
  END IF;
  FOR c IN SELECT x.id, x.email, x.phone FROM jsonb_to_recordset(coalesce(p_changes, '[]'::jsonb)) AS x(id uuid, email boolean, phone boolean) LOOP
    IF NOT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = c.id AND s.agency_id = p_agency_id AND s.deleted_at IS NULL) THEN
      RAISE EXCEPTION 'that subaccount isn''t in this agency' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.sub_account_lead_checks AS l (agency_id, sub_account_id, email, phone)
    VALUES (p_agency_id, c.id, c.email, c.phone)
    ON CONFLICT (sub_account_id) DO UPDATE SET email = coalesce(excluded.email, l.email), phone = coalesce(excluded.phone, l.phone);
  END LOOP;
END; $$;
--> statement-breakpoint

-- As in 0121 and 1519, plus the subaccount's own switch. CREATE OR REPLACE keeps their rights (app_service only).
CREATE OR REPLACE FUNCTION app.form_mailbox_checker(p_form_id uuid) RETURNS TABLE (provider text, encrypted_key text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.provider, c.encrypted_key FROM public.forms f JOIN public.agency_mailbox_checkers c ON c.agency_id = f.agency_id
  WHERE f.id = p_form_id AND app.lead_check_state(f.sub_account_id, 'email') = 'on';
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.form_phone_checker(p_form_id uuid)
RETURNS TABLE (encrypted_sid text, encrypted_token text, block_non_fixed_voip boolean, block_fixed_voip boolean, block_landline boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.encrypted_sid, c.encrypted_token, c.block_non_fixed_voip, c.block_fixed_voip, c.block_landline
  FROM public.forms f JOIN public.agency_phone_checkers c ON c.agency_id = f.agency_id
  WHERE f.id = p_form_id AND app.lead_check_state(f.sub_account_id, 'phone') = 'on';
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.lead_check_state(uuid, text), app.lead_check_status(uuid), app.save_lead_check_accounts(uuid, text, text, jsonb) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.lead_check_status(uuid), app.save_lead_check_accounts(uuid, text, text, jsonb) TO authenticated;
