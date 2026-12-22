-- 6-digit email codes to sign in to the member portal (docs/COURSES.md "Signing in"): the members' own counterpart of
-- login_otps (1478 / 1479 / 1485), which stays exactly as it was. Additive: one new table and three new functions.
--
-- Same security model as /login: server-only (app_service), only an HMAC of the code is stored, a code lasts 10 minutes,
-- works once, is replaced by the next one and locks after 5 wrong tries. Limits: one code a minute and 5 in 15 minutes
-- per email and portal, 20 in 15 minutes per IP over all portals. A row is written whether or not the email is a member's, so
-- limits, answers and wrong-try counts are the same either way.
CREATE TABLE "portal_login_otps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"email" text NOT NULL,
	"contact_id" uuid,
	"code_hash" text NOT NULL,
	"salt" text NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"ip_hash" text,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "portal_login_otps" ADD CONSTRAINT "portal_login_otps_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_login_otps" ADD CONSTRAINT "portal_login_otps_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_login_otps" ADD CONSTRAINT "portal_login_otps_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "portal_login_otps_email_idx" ON "portal_login_otps" USING btree ("portal_id","email","created_at");--> statement-breakpoint
CREATE INDEX "portal_login_otps_ip_idx" ON "portal_login_otps" USING btree ("ip_hash","created_at");--> statement-breakpoint
CREATE INDEX "portal_login_otps_created_idx" ON "portal_login_otps" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "portal_login_otps_contact_idx" ON "portal_login_otps" USING btree ("contact_id");
--> statement-breakpoint

ALTER TABLE public.portal_login_otps ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.portal_login_otps FROM anon, authenticated;
--> statement-breakpoint

-- A new code for an email on the portal named in this transaction (app.current_portal, set by the portal's server). The
-- server made the code, its salt and HMAC; the code itself never reaches the database. status: 'sent' (is_member false:
-- no member of this portal has that email, so no code goes out, but the answer is the same) or 'cooldown' /
-- 'rate_limited' (wait_seconds).
CREATE FUNCTION app.portal_login_otp_issue(p_sub_account_id uuid, p_email text, p_ip_hash text, p_code_hash text, p_salt text)
RETURNS TABLE (status text, is_member boolean, wait_seconds int)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_portal public.portals;
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_ip text := nullif(btrim(coalesce(p_ip_hash, '')), '');
  v_last timestamptz;
  v_first timestamptz;
  v_count int;
  v_contact uuid;
BEGIN
  SELECT p.* INTO v_portal FROM public.portals p
  WHERE p.id = app.current_portal() AND p.sub_account_id = p_sub_account_id AND p.status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION 'no such portal' USING ERRCODE = 'P0002'; END IF;
  IF length(v_email) > 320 OR v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' THEN RAISE EXCEPTION 'bad email' USING ERRCODE = '22023'; END IF;
  IF coalesce(p_code_hash, '') !~ '^[0-9a-f]{64}$' OR coalesce(p_salt, '') !~ '^[0-9a-f]{32}$' THEN RAISE EXCEPTION 'bad code hash' USING ERRCODE = '22023'; END IF;
  IF v_ip IS NOT NULL AND v_ip !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'bad ip hash' USING ERRCODE = '22023'; END IF;

  -- One request at a time per email and portal, so two quick sends can't both pass the limits.
  PERFORM pg_advisory_xact_lock(hashtext('portal_login_otp:' || v_portal.id || ':' || v_email));

  -- Old codes are of no use after a day.
  DELETE FROM public.portal_login_otps o WHERE o.created_at < now() - interval '1 day';

  SELECT max(o.created_at), min(o.created_at), count(*) INTO v_last, v_first, v_count
  FROM public.portal_login_otps o
  WHERE o.portal_id = v_portal.id AND o.email = v_email AND o.created_at > now() - interval '15 minutes';
  IF v_last > now() - interval '60 seconds' THEN
    RETURN QUERY SELECT 'cooldown'::text, false, greatest(1, ceil(60 - extract(epoch FROM now() - v_last)))::int;
    RETURN;
  END IF;
  IF v_count >= 5 THEN
    RETURN QUERY SELECT 'rate_limited'::text, false, greatest(1, ceil(900 - extract(epoch FROM now() - v_first)))::int;
    RETURN;
  END IF;
  IF v_ip IS NOT NULL THEN
    SELECT min(o.created_at), count(*) INTO v_first, v_count
    FROM public.portal_login_otps o WHERE o.ip_hash = v_ip AND o.created_at > now() - interval '15 minutes';
    IF v_count >= 20 THEN
      RETURN QUERY SELECT 'rate_limited'::text, false, greatest(1, ceil(900 - extract(epoch FROM now() - v_first)))::int;
      RETURN;
    END IF;
  END IF;

  -- The same lookup as the sign-in link and Google: members of this portal only.
  SELECT l.contact_id INTO v_contact FROM app.student_lookup(p_sub_account_id, v_email) l;

  -- Only the newest code works.
  UPDATE public.portal_login_otps o SET consumed_at = now()
  WHERE o.portal_id = v_portal.id AND o.email = v_email AND o.consumed_at IS NULL;

  INSERT INTO public.portal_login_otps (agency_id, sub_account_id, portal_id, email, contact_id, code_hash, salt, ip_hash, expires_at)
  VALUES (v_portal.agency_id, v_portal.sub_account_id, v_portal.id, v_email, v_contact, p_code_hash, p_salt, v_ip, now() + interval '10 minutes');
  RETURN QUERY SELECT 'sent'::text, v_contact IS NOT NULL, 0;
END; $$;
--> statement-breakpoint

-- The newest unused code for an email on this portal and its salt, so the server can hash what was typed.
CREATE FUNCTION app.portal_login_otp_pending(p_sub_account_id uuid, p_email text) RETURNS TABLE (otp_id uuid, salt text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT o.id, o.salt FROM public.portal_login_otps o
  WHERE o.portal_id = app.current_portal() AND o.sub_account_id = p_sub_account_id AND o.email = lower(btrim(p_email)) AND o.consumed_at IS NULL
  ORDER BY o.created_at DESC LIMIT 1;
$$;
--> statement-breakpoint

-- Checks a typed code (its HMAC) against one of this portal's codes, once, under a row lock. status: 'ok' (contact_id: the
-- member to sign in), 'wrong' (attempts_left), 'locked' (5 wrong tries), 'expired' or 'invalid' (used, replaced, another
-- portal's, or the member lost access or changed email meanwhile). A code for an email that isn't a member's never
-- matches, and counts its wrong tries the same way.
CREATE FUNCTION app.portal_login_otp_verify(p_sub_account_id uuid, p_otp uuid, p_code_hash text)
RETURNS TABLE (status text, contact_id uuid, attempts_left int)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  r public.portal_login_otps;
  v_tries int;
BEGIN
  SELECT * INTO r FROM public.portal_login_otps o
  WHERE o.id = p_otp AND o.portal_id = app.current_portal() AND o.sub_account_id = p_sub_account_id FOR UPDATE;
  IF NOT FOUND OR r.consumed_at IS NOT NULL THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, 0;
    RETURN;
  END IF;
  IF r.expires_at <= now() THEN
    UPDATE public.portal_login_otps o SET consumed_at = now() WHERE o.id = r.id;
    RETURN QUERY SELECT 'expired'::text, NULL::uuid, 0;
    RETURN;
  END IF;
  IF r.contact_id IS NULL OR coalesce(p_code_hash, '') <> r.code_hash THEN
    v_tries := r.attempts + 1;
    UPDATE public.portal_login_otps o SET attempts = v_tries, consumed_at = CASE WHEN v_tries >= 5 THEN now() END WHERE o.id = r.id;
    RETURN QUERY SELECT CASE WHEN v_tries >= 5 THEN 'locked' ELSE 'wrong' END::text, NULL::uuid, greatest(0, 5 - v_tries);
    RETURN;
  END IF;

  UPDATE public.portal_login_otps o SET consumed_at = now() WHERE o.id = r.id;
  IF NOT EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = r.contact_id AND c.sub_account_id = p_sub_account_id AND lower(c.email) = r.email)
    OR NOT app.student_has_access(p_sub_account_id, r.contact_id) THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, 0;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'ok'::text, r.contact_id, 0;
END; $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.portal_login_otp_issue(uuid, text, text, text, text), app.portal_login_otp_pending(uuid, text),
  app.portal_login_otp_verify(uuid, uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.portal_login_otp_issue(uuid, text, text, text, text), app.portal_login_otp_pending(uuid, text),
  app.portal_login_otp_verify(uuid, uuid, text) TO app_service;
