CREATE TABLE "agency_phone_checkers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"provider" text DEFAULT 'twilio' NOT NULL,
	"encrypted_sid" text NOT NULL,
	"sid_hint" text NOT NULL,
	"encrypted_token" text NOT NULL,
	"token_hint" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"block_non_fixed_voip" boolean DEFAULT true NOT NULL,
	"block_fixed_voip" boolean DEFAULT false NOT NULL,
	"block_landline" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agency_phone_checkers_agency_id_unique" UNIQUE("agency_id"),
	CONSTRAINT "agency_phone_checkers_provider_check" CHECK ("agency_phone_checkers"."provider" in ('twilio'))
);
--> statement-breakpoint
ALTER TABLE "agency_phone_checkers" ADD CONSTRAINT "agency_phone_checkers_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_phone_checkers" ADD CONSTRAINT "agency_phone_checkers_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint

-- Lead validation (docs/FORMS.md): an agency's optional paid phone checker (Twilio Lookup v2). Agency owners and
-- admins (team.manage) save the Twilio account and switch it on; the Account SID and Auth Token are never readable
-- through the API roles. The form submit endpoints and "Test a number" read them with the service role.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.agency_phone_checkers FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON public.agency_phone_checkers FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.agency_phone_checkers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.agency_phone_checkers FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT (id, agency_id, provider, sid_hint, token_hint, enabled, block_non_fixed_voip, block_fixed_voip, block_landline, created_by, created_at, updated_at) ON public.agency_phone_checkers TO authenticated;
--> statement-breakpoint
CREATE POLICY agency_phone_checkers_select ON public.agency_phone_checkers FOR SELECT TO authenticated USING (app.can_agency(agency_id, 'team.manage'));
--> statement-breakpoint

-- Save the account and the rules; a null p_encrypted_sid or p_encrypted_token keeps the saved one.
CREATE FUNCTION app.save_phone_checker(p_agency_id uuid, p_provider text, p_encrypted_sid text, p_sid_hint text, p_encrypted_token text, p_token_hint text,
  p_enabled boolean, p_block_non_fixed_voip boolean, p_block_fixed_voip boolean, p_block_landline boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT coalesce(app.can_agency(p_agency_id, 'team.manage'), false) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p_provider IS DISTINCT FROM 'twilio' THEN RAISE EXCEPTION 'pick Twilio' USING ERRCODE = '22023'; END IF;
  IF p_encrypted_sid !~ '^v1\.' OR p_encrypted_token !~ '^v1\.' THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  UPDATE public.agency_phone_checkers SET
    provider = p_provider,
    encrypted_sid = coalesce(p_encrypted_sid, encrypted_sid),
    sid_hint = CASE WHEN p_encrypted_sid IS NULL THEN sid_hint ELSE right(coalesce(p_sid_hint, ''), 4) END,
    encrypted_token = coalesce(p_encrypted_token, encrypted_token),
    token_hint = CASE WHEN p_encrypted_token IS NULL THEN token_hint ELSE right(coalesce(p_token_hint, ''), 4) END,
    enabled = coalesce(p_enabled, false),
    block_non_fixed_voip = coalesce(p_block_non_fixed_voip, true),
    block_fixed_voip = coalesce(p_block_fixed_voip, false),
    block_landline = coalesce(p_block_landline, false),
    created_by = CASE WHEN p_encrypted_sid IS NULL AND p_encrypted_token IS NULL THEN created_by ELSE auth.uid() END
  WHERE agency_id = p_agency_id;
  IF FOUND THEN RETURN; END IF;
  IF p_encrypted_sid IS NULL OR p_encrypted_token IS NULL THEN RAISE EXCEPTION 'add the Account SID and Auth Token first' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.agency_phone_checkers (agency_id, provider, encrypted_sid, sid_hint, encrypted_token, token_hint, enabled,
    block_non_fixed_voip, block_fixed_voip, block_landline, created_by)
  VALUES (p_agency_id, p_provider, p_encrypted_sid, right(coalesce(p_sid_hint, ''), 4), p_encrypted_token, right(coalesce(p_token_hint, ''), 4), coalesce(p_enabled, false),
    coalesce(p_block_non_fixed_voip, true), coalesce(p_block_fixed_voip, false), coalesce(p_block_landline, false), auth.uid());
END; $$;
--> statement-breakpoint

-- For the form submit endpoints (withService): the phone checker of the agency that owns this form, if switched on.
CREATE FUNCTION app.form_phone_checker(p_form_id uuid)
RETURNS TABLE (encrypted_sid text, encrypted_token text, block_non_fixed_voip boolean, block_fixed_voip boolean, block_landline boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.encrypted_sid, c.encrypted_token, c.block_non_fixed_voip, c.block_fixed_voip, c.block_landline
  FROM public.forms f JOIN public.agency_phone_checkers c ON c.agency_id = f.agency_id
  WHERE f.id = p_form_id AND c.enabled;
$$;
--> statement-breakpoint

-- For "Test a number" (withService, only after the person's own read of the row passed RLS): on or off.
CREATE FUNCTION app.agency_phone_checker(p_agency_id uuid)
RETURNS TABLE (encrypted_sid text, encrypted_token text, block_non_fixed_voip boolean, block_fixed_voip boolean, block_landline boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.encrypted_sid, c.encrypted_token, c.block_non_fixed_voip, c.block_fixed_voip, c.block_landline
  FROM public.agency_phone_checkers c WHERE c.agency_id = p_agency_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.save_phone_checker(uuid, text, text, text, text, text, boolean, boolean, boolean, boolean), app.form_phone_checker(uuid), app.agency_phone_checker(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.save_phone_checker(uuid, text, text, text, text, text, boolean, boolean, boolean, boolean) TO authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.form_phone_checker(uuid), app.agency_phone_checker(uuid) TO app_service;
