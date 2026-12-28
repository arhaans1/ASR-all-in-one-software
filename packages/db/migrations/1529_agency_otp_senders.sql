CREATE TABLE "agency_otp_senders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"source" text NOT NULL,
	"channel_id" uuid,
	"encrypted_secret" text,
	"phone_number_id" text,
	"waba_id" text NOT NULL,
	"address" text,
	"verified_name" text,
	"mode" text DEFAULT 'manual' NOT NULL,
	"subscribed" boolean DEFAULT false NOT NULL,
	"registration" text DEFAULT 'done' NOT NULL,
	"registration_tries" integer DEFAULT 0 NOT NULL,
	"registration_error" text,
	"template_name" text,
	"template_lang" text,
	"template_id" text,
	"template_status" text,
	"template_reason" text,
	"template_submitted_at" timestamp with time zone,
	"checked_at" timestamp with time zone,
	"next_check_at" timestamp with time zone,
	"last_error" text,
	"last_error_at" timestamp with time zone,
	"last_test_at" timestamp with time zone,
	"connected_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agency_otp_senders_agency_id_unique" UNIQUE("agency_id"),
	CONSTRAINT "agency_otp_senders_source_check" CHECK (("agency_otp_senders"."source" = 'own' and "agency_otp_senders"."channel_id" is null and "agency_otp_senders"."encrypted_secret" is not null) or ("agency_otp_senders"."source" = 'channel' and "agency_otp_senders"."channel_id" is not null and "agency_otp_senders"."encrypted_secret" is null)),
	CONSTRAINT "agency_otp_senders_mode_check" CHECK ("agency_otp_senders"."mode" in ('manual', 'embedded')),
	CONSTRAINT "agency_otp_senders_registration_check" CHECK ("agency_otp_senders"."registration" in ('done', 'pending')),
	CONSTRAINT "agency_otp_senders_template_status_check" CHECK ("agency_otp_senders"."template_status" in ('PENDING', 'APPROVED', 'REJECTED', 'PAUSED', 'DISABLED'))
);
--> statement-breakpoint
ALTER TABLE "agency_otp_senders" ADD CONSTRAINT "agency_otp_senders_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_otp_senders" ADD CONSTRAINT "agency_otp_senders_channel_id_messaging_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."messaging_channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_otp_senders" ADD CONSTRAINT "agency_otp_senders_connected_by_profiles_id_fk" FOREIGN KEY ("connected_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agency_otp_senders_channel_idx" ON "agency_otp_senders" USING btree ("channel_id");--> statement-breakpoint
CREATE INDEX "agency_otp_senders_waba_idx" ON "agency_otp_senders" USING btree ("waba_id");--> statement-breakpoint
CREATE INDEX "agency_otp_senders_phone_idx" ON "agency_otp_senders" USING btree ("phone_number_id");--> statement-breakpoint
CREATE INDEX "agency_otp_senders_due_idx" ON "agency_otp_senders" USING btree ("next_check_at") WHERE "agency_otp_senders"."next_check_at" is not null;--> statement-breakpoint

-- An agency's own WhatsApp number for sign-in codes (docs/ARCHITECTURE.md "An agency's own WhatsApp number for codes").
-- People who manage the agency's team (owners, admins) and platform staff on a support visit or owner visit see and
-- change it; the token is never readable through the API roles. Changes go only through the functions below.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.agency_otp_senders FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE OR UPDATE OF source, channel_id, phone_number_id, waba_id, registration, template_name, template_status ON public.agency_otp_senders FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.agency_otp_senders ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.agency_otp_senders FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT (id, agency_id, source, channel_id, phone_number_id, waba_id, address, verified_name, mode, subscribed, registration, registration_tries, registration_error,
  template_name, template_lang, template_id, template_status, template_reason, template_submitted_at, checked_at, next_check_at, last_error, last_error_at, last_test_at,
  connected_by, created_at, updated_at) ON public.agency_otp_senders TO authenticated;
--> statement-breakpoint
CREATE POLICY agency_otp_senders_select ON public.agency_otp_senders FOR SELECT TO authenticated
  USING (app.can_agency(agency_id, 'team.manage') OR app.platform_access(agency_id, NULL));
--> statement-breakpoint

-- The WhatsApp (API) numbers of the agency's own client accounts, for picking one. No tokens. Numbers that also run in
-- the WhatsApp Business app (coexistence) are listed but can't be picked: every code would show in that phone's app.
CREATE FUNCTION app.agency_otp_channels(p_agency_id uuid)
RETURNS TABLE (id uuid, sub_account_id uuid, account_name text, address text, verified_name text, usable boolean, reason text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT coalesce(app.can_agency(p_agency_id, 'team.manage') OR app.platform_access(p_agency_id, NULL), false) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
  SELECT x.id, x.sub_account_id, x.name, x.address, x.verified, x.why IS NULL, x.why FROM (
    SELECT m.id, m.sub_account_id, s.name, m.address, m.settings ->> 'verifiedName' AS verified,
      CASE
        WHEN m.settings ->> 'coexistence' = 'true' THEN 'coexistence'
        WHEN nullif(m.settings ->> 'phoneNumberId', '') IS NULL OR m.settings ->> 'registration' = 'pending' THEN 'pending'
        WHEN nullif(m.settings ->> 'wabaId', '') IS NULL THEN 'no_waba'
      END AS why
    FROM public.messaging_channels m JOIN public.sub_accounts s ON s.id = m.sub_account_id
    WHERE m.agency_id = p_agency_id AND m.kind = 'whatsapp' AND s.deleted_at IS NULL) x
  ORDER BY x.name, x.id;
END; $$;
--> statement-breakpoint

-- Saves the agency's number, replacing the one before (a new row, so a late answer about the old one changes nothing).
-- A picked number must be one of this agency's own client accounts'; its ids come from that channel, never the caller.
CREATE FUNCTION app.save_agency_otp_sender(p_agency_id uuid, p_source text, p_channel_id uuid, p_encrypted_secret text, p_phone_number_id text, p_waba_id text,
  p_address text, p_verified_name text, p_mode text, p_registration text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE ch record; v_id uuid;
BEGIN
  IF NOT coalesce(app.can_agency(p_agency_id, 'team.manage') OR app.platform_access(p_agency_id, NULL), false) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p_source = 'channel' THEN
    SELECT m.id, m.address, m.settings INTO ch FROM public.messaging_channels m JOIN public.sub_accounts s ON s.id = m.sub_account_id
    WHERE m.id = p_channel_id AND m.agency_id = p_agency_id AND m.kind = 'whatsapp' AND s.deleted_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'pick a number of this agency' USING ERRCODE = '22023'; END IF;
    IF ch.settings ->> 'coexistence' = 'true' OR nullif(ch.settings ->> 'phoneNumberId', '') IS NULL OR nullif(ch.settings ->> 'wabaId', '') IS NULL
      OR ch.settings ->> 'registration' = 'pending' THEN RAISE EXCEPTION 'this number can''t send codes' USING ERRCODE = '22023'; END IF;
    DELETE FROM public.agency_otp_senders WHERE agency_id = p_agency_id;
    INSERT INTO public.agency_otp_senders (agency_id, source, channel_id, phone_number_id, waba_id, address, verified_name, mode, subscribed, connected_by)
    VALUES (p_agency_id, 'channel', ch.id, ch.settings ->> 'phoneNumberId', ch.settings ->> 'wabaId', ch.address, ch.settings ->> 'verifiedName',
      CASE WHEN ch.settings ->> 'mode' = 'embedded' THEN 'embedded' ELSE 'manual' END, coalesce(ch.settings ->> 'subscribed', '') = 'true', auth.uid())
    RETURNING id INTO v_id;
    RETURN v_id;
  END IF;
  IF p_source IS DISTINCT FROM 'own' OR p_encrypted_secret IS NULL OR p_encrypted_secret !~ '^v1\.' OR coalesce(p_waba_id, '') !~ '^\d{5,30}$'
    OR coalesce(p_phone_number_id, '00000') !~ '^\d{5,30}$' OR (p_phone_number_id IS NULL AND p_registration IS DISTINCT FROM 'pending') THEN
    RAISE EXCEPTION 'invalid' USING ERRCODE = '22023';
  END IF;
  DELETE FROM public.agency_otp_senders WHERE agency_id = p_agency_id;
  INSERT INTO public.agency_otp_senders (agency_id, source, encrypted_secret, phone_number_id, waba_id, address, verified_name, mode, registration, next_check_at, connected_by)
  VALUES (p_agency_id, 'own', p_encrypted_secret, p_phone_number_id, p_waba_id, left(p_address, 100), left(p_verified_name, 200), p_mode, p_registration,
    -- A number still being registered: the jobs tick picks it up if this request is cut off.
    CASE WHEN p_registration = 'pending' THEN now() + interval '2 minutes' END, auth.uid())
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint

-- Back to the platform's number.
CREATE FUNCTION app.remove_agency_otp_sender(p_agency_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT coalesce(app.can_agency(p_agency_id, 'team.manage') OR app.platform_access(p_agency_id, NULL), false) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  DELETE FROM public.agency_otp_senders WHERE agency_id = p_agency_id;
  RETURN FOUND;
END; $$;
--> statement-breakpoint

-- "Send test OTP": one every 30 seconds per agency. 0 means go ahead, else the seconds to wait.
CREATE FUNCTION app.agency_otp_test_claim(p_agency_id uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_last timestamptz;
BEGIN
  IF NOT coalesce(app.can_agency(p_agency_id, 'team.manage') OR app.platform_access(p_agency_id, NULL), false) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  SELECT s.last_test_at INTO v_last FROM public.agency_otp_senders s WHERE s.agency_id = p_agency_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'connect a number first' USING ERRCODE = '22023'; END IF;
  IF v_last > now() - interval '30 seconds' THEN RETURN greatest(1, ceil(extract(epoch FROM v_last + interval '30 seconds' - now()))::int); END IF;
  UPDATE public.agency_otp_senders SET last_test_at = now() WHERE agency_id = p_agency_id;
  RETURN 0;
END; $$;
--> statement-breakpoint

-- Server only (withService): the agency's number with its sealed token, by agency, or by one of its client accounts.
-- connected: it can send at all. A picked channel must still be the same number in the same agency, not in the WhatsApp
-- Business app, on a live client account. Sign-in codes use it only when connected and template_status is APPROVED.
CREATE FUNCTION app.agency_otp_sender(p_agency_id uuid, p_sub_account_id uuid DEFAULT NULL)
RETURNS TABLE (id uuid, agency_id uuid, source text, channel_id uuid, phone_number_id text, waba_id text, address text, mode text, subscribed boolean,
  registration text, registration_tries integer, template_name text, template_lang text, template_id text, template_status text, last_error text,
  encrypted_secret text, connected boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.id, s.agency_id, s.source, s.channel_id, s.phone_number_id, s.waba_id, s.address, s.mode, s.subscribed,
    s.registration, s.registration_tries, s.template_name, s.template_lang, s.template_id, s.template_status, s.last_error,
    CASE WHEN s.source = 'own' THEN s.encrypted_secret ELSE ch.encrypted_secret END,
    s.phone_number_id IS NOT NULL AND CASE WHEN s.source = 'own' THEN s.registration = 'done' ELSE ch.id IS NOT NULL END
  FROM public.agency_otp_senders s
  JOIN public.agencies a ON a.id = s.agency_id AND a.deleted_at IS NULL
  LEFT JOIN LATERAL (
    SELECT m.id, m.encrypted_secret FROM public.messaging_channels m JOIN public.sub_accounts sa ON sa.id = m.sub_account_id
    WHERE m.id = s.channel_id AND m.agency_id = s.agency_id AND m.kind = 'whatsapp' AND sa.deleted_at IS NULL
      AND m.settings ->> 'phoneNumberId' = s.phone_number_id AND m.settings ->> 'wabaId' = s.waba_id
      AND coalesce(m.settings ->> 'coexistence', '') <> 'true' AND coalesce(m.settings ->> 'registration', '') <> 'pending') ch ON true
  WHERE s.agency_id = coalesce(p_agency_id, (SELECT x.agency_id FROM public.sub_accounts x WHERE x.id = p_sub_account_id AND x.deleted_at IS NULL));
$$;
--> statement-breakpoint

-- Server only: whether an app sign-in code for this account may go from this agency's number. Only for people who work
-- in this agency (or one of its client accounts) and nowhere else, never platform staff: an agency's number never
-- carries a code that opens another agency.
CREATE FUNCTION app.agency_otp_user_ok(p_agency_id uuid, p_user_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.memberships m WHERE m.user_id = p_user_id AND m.agency_id = p_agency_id AND m.status = 'active')
    AND NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.user_id = p_user_id AND m.agency_id <> p_agency_id AND m.status = 'active')
    AND NOT EXISTS (SELECT 1 FROM public.platform_admins p WHERE p.user_id = p_user_id);
$$;
--> statement-breakpoint

-- Server only: the agencies whose codes go from this number (or, without a number, this WhatsApp Business Account), for
-- ASR's own webhook, and before a number is connected twice or its account's webhooks are turned off.
CREATE FUNCTION app.agency_otp_senders_for(p_phone_number_id text, p_waba_id text)
RETURNS TABLE (id uuid, agency_id uuid, source text, channel_id uuid, mode text, registration text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.id, s.agency_id, s.source, s.channel_id, s.mode, s.registration FROM public.agency_otp_senders s
  WHERE CASE WHEN nullif(p_phone_number_id, '') IS NOT NULL THEN s.phone_number_id = p_phone_number_id
    ELSE nullif(p_waba_id, '') IS NOT NULL AND s.waba_id = p_waba_id END;
$$;
--> statement-breakpoint

-- Server only: what Meta said about the number, its template or a send. Only the keys given change.
CREATE FUNCTION app.agency_otp_set_state(p_id uuid, p_patch jsonb, p_encrypted_secret text DEFAULT NULL) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.agency_otp_senders s SET
    encrypted_secret = CASE WHEN s.source = 'own' THEN coalesce(p_encrypted_secret, s.encrypted_secret) END,
    phone_number_id = CASE WHEN p_patch ? 'phone_number_id' THEN p_patch ->> 'phone_number_id' ELSE s.phone_number_id END,
    address = CASE WHEN p_patch ? 'address' THEN left(p_patch ->> 'address', 100) ELSE s.address END,
    verified_name = CASE WHEN p_patch ? 'verified_name' THEN left(p_patch ->> 'verified_name', 200) ELSE s.verified_name END,
    subscribed = CASE WHEN p_patch ? 'subscribed' THEN (p_patch ->> 'subscribed')::boolean ELSE s.subscribed END,
    registration = CASE WHEN p_patch ? 'registration' THEN p_patch ->> 'registration' ELSE s.registration END,
    registration_tries = CASE WHEN p_patch ? 'registration_tries' THEN (p_patch ->> 'registration_tries')::int ELSE s.registration_tries END,
    registration_error = CASE WHEN p_patch ? 'registration_error' THEN left(p_patch ->> 'registration_error', 500) ELSE s.registration_error END,
    template_name = CASE WHEN p_patch ? 'template_name' THEN p_patch ->> 'template_name' ELSE s.template_name END,
    template_lang = CASE WHEN p_patch ? 'template_lang' THEN p_patch ->> 'template_lang' ELSE s.template_lang END,
    template_id = CASE WHEN p_patch ? 'template_id' THEN p_patch ->> 'template_id' ELSE s.template_id END,
    template_status = CASE WHEN p_patch ? 'template_status' THEN p_patch ->> 'template_status' ELSE s.template_status END,
    template_reason = CASE WHEN p_patch ? 'template_reason' THEN left(p_patch ->> 'template_reason', 500) ELSE s.template_reason END,
    template_submitted_at = CASE WHEN p_patch ? 'template_submitted_at' THEN (p_patch ->> 'template_submitted_at')::timestamptz ELSE s.template_submitted_at END,
    checked_at = CASE WHEN p_patch ? 'checked_at' THEN (p_patch ->> 'checked_at')::timestamptz ELSE s.checked_at END,
    next_check_at = CASE WHEN p_patch ? 'next_check_at' THEN (p_patch ->> 'next_check_at')::timestamptz ELSE s.next_check_at END,
    last_error = CASE WHEN p_patch ? 'last_error' THEN left(p_patch ->> 'last_error', 500) ELSE s.last_error END,
    last_error_at = CASE WHEN p_patch ? 'last_error' THEN CASE WHEN p_patch ->> 'last_error' IS NULL THEN NULL ELSE now() END ELSE s.last_error_at END
  WHERE s.id = p_id;
$$;
--> statement-breakpoint

-- Server only: Meta's review decision for a code template, from a signed webhook. p_channel_id: the webhook of a client's
-- own Meta app speaks only for the agency number picked from that same channel. Returns how many it was for.
CREATE FUNCTION app.agency_otp_template_event(p_waba_id text, p_channel_id uuid, p_template_id text, p_name text, p_language text, p_status text, p_reason text) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_n integer;
BEGIN
  UPDATE public.agency_otp_senders s SET template_status = p_status, template_reason = left(p_reason, 500), checked_at = now(),
    template_id = coalesce(p_template_id, s.template_id), next_check_at = now() + CASE WHEN p_status = 'PENDING' THEN interval '30 minutes' ELSE interval '1 day' END
  WHERE (CASE WHEN p_channel_id IS NOT NULL THEN s.channel_id = p_channel_id ELSE s.waba_id = p_waba_id END)
    AND s.template_name = p_name AND s.template_lang = p_language;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END; $$;
--> statement-breakpoint

-- Server only (the jobs tick): numbers to ask Meta about again. Taking one moves its next check on, so two ticks don't do it twice.
CREATE FUNCTION app.agency_otp_claim_checks(p_limit integer) RETURNS TABLE (agency_id uuid)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.agency_otp_senders s SET next_check_at = now() + interval '30 minutes'
  WHERE s.id IN (SELECT d.id FROM public.agency_otp_senders d WHERE d.next_check_at <= now() ORDER BY d.next_check_at LIMIT least(greatest(coalesce(p_limit, 5), 1), 50) FOR UPDATE SKIP LOCKED)
  RETURNING s.agency_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.agency_otp_channels(uuid), app.save_agency_otp_sender(uuid, text, uuid, text, text, text, text, text, text, text), app.remove_agency_otp_sender(uuid),
  app.agency_otp_test_claim(uuid), app.agency_otp_sender(uuid, uuid), app.agency_otp_user_ok(uuid, uuid), app.agency_otp_senders_for(text, text),
  app.agency_otp_set_state(uuid, jsonb, text), app.agency_otp_template_event(text, uuid, text, text, text, text, text), app.agency_otp_claim_checks(integer) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.agency_otp_channels(uuid), app.save_agency_otp_sender(uuid, text, uuid, text, text, text, text, text, text, text), app.remove_agency_otp_sender(uuid),
  app.agency_otp_test_claim(uuid) TO authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.agency_otp_sender(uuid, uuid), app.agency_otp_user_ok(uuid, uuid), app.agency_otp_senders_for(text, text),
  app.agency_otp_set_state(uuid, jsonb, text), app.agency_otp_template_event(text, uuid, text, text, text, text, text), app.agency_otp_claim_checks(integer) TO app_service;
