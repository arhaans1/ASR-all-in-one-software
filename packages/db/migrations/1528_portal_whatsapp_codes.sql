-- 6-digit WhatsApp codes to sign in to the member portal (docs/COURSES.md "WhatsApp codes"), beside the email codes of
-- 1503, which keep working unchanged. Additive: one column with a default, one new table, new functions and one new
-- trigger; nothing is dropped, rewritten or replaced.
--
-- WhatsApp codes live in portal_login_otps too (channel 'whatsapp', the E.164 number in "email", which can never look like an
-- email), so the limit per IP counts both kinds together.
CREATE TABLE "portal_phone_holds" (
	"contact_id" uuid PRIMARY KEY NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"phone_digits" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "portal_login_otps" ADD COLUMN "channel" text DEFAULT 'email' NOT NULL;--> statement-breakpoint
ALTER TABLE "portal_phone_holds" ADD CONSTRAINT "portal_phone_holds_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_phone_holds" ADD CONSTRAINT "portal_phone_holds_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "portal_phone_holds_sub_account_idx" ON "portal_phone_holds" USING btree ("sub_account_id");--> statement-breakpoint
ALTER TABLE "portal_login_otps" ADD CONSTRAINT "portal_login_otps_channel_check" CHECK ("portal_login_otps"."channel" IN ('email', 'whatsapp'));
--> statement-breakpoint

ALTER TABLE public.portal_phone_holds ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.portal_phone_holds FROM anon, authenticated;
--> statement-breakpoint

-- A stored phone as digits with its country code, to compare two numbers exactly. "+91 98765-43210", "0091 98765 43210",
-- "919876543210", "098765 43210" and "9876543210" are all 919876543210: like everywhere in the app, a number without a
-- country code is an Indian mobile. With one, the digits are kept as they are, so numbers of two countries that share
-- their last 10 digits (which app.phone_key can't tell apart) never match. NULL when it can't be read as one number.
CREATE FUNCTION app.phone_digits(p_phone text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = '' AS $$
  SELECT CASE
    WHEN x.d !~ '^[0-9]+$' THEN NULL
    WHEN x.intl AND x.d ~ '^910[6-9][0-9]{9}$' THEN '91' || right(x.d, 10)
    WHEN x.intl THEN CASE WHEN x.d ~ '^[1-9][0-9]{6,14}$' THEN x.d END
    WHEN x.d ~ '^0?[6-9][0-9]{9}$' THEN '91' || right(x.d, 10)
    WHEN x.d ~ '^[1-9][0-9]{10,14}$' THEN x.d
  END
  FROM (SELECT r.intl, CASE WHEN r.intl THEN regexp_replace(r.d, '^00', '') ELSE r.d END AS d
        FROM (SELECT regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') AS d, coalesce(p_phone, '') ~ '^[^0-9]*([+]|00)' AS intl) r) x;
$$;
--> statement-breakpoint

-- Public forms, bookings and checkouts find a contact by email and save the phone typed with it. On a contact who already
-- has something behind the portal's sign-in (access, a paid order, a document), a number that no signed-in team member
-- entered is held: it can't be used to sign in as them. A different number entered by the team clears the hold.
CREATE FUNCTION app.hold_portal_phone() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_new text := app.phone_digits(NEW.phone);
BEGIN
  IF v_new IS NOT DISTINCT FROM app.phone_digits(OLD.phone) THEN RETURN NULL; END IF;
  IF auth.uid() IS NOT NULL THEN
    DELETE FROM public.portal_phone_holds h WHERE h.contact_id = NEW.id;
  ELSIF v_new IS NOT NULL AND (
    EXISTS (SELECT 1 FROM public.course_enrollments e WHERE e.contact_id = NEW.id)
    OR EXISTS (SELECT 1 FROM public.community_members m WHERE m.contact_id = NEW.id)
    OR EXISTS (SELECT 1 FROM public.orders o WHERE o.contact_id = NEW.id AND o.status IN ('paid', 'refunded'))
    OR EXISTS (SELECT 1 FROM public.billing_documents d WHERE d.contact_id = NEW.id)
  ) THEN
    INSERT INTO public.portal_phone_holds (contact_id, agency_id, sub_account_id, phone_digits)
    VALUES (NEW.id, NEW.agency_id, NEW.sub_account_id, v_new)
    ON CONFLICT (contact_id) DO UPDATE SET phone_digits = excluded.phone_digits, created_at = now();
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER hold_portal_phone AFTER UPDATE OF phone ON public.contacts
FOR EACH ROW WHEN (NEW.phone IS DISTINCT FROM OLD.phone) EXECUTE FUNCTION app.hold_portal_phone();
--> statement-breakpoint

-- The members of the portal named in this transaction with a phone number (E.164), oldest contact first: this account's
-- contacts only (contacts_phone_key_idx finds them, app.phone_digits decides), with the same access rule as signing in by
-- email (app.student_has_access), and not on a held number.
CREATE FUNCTION app.portal_phone_members(p_sub_account_id uuid, p_phone text) RETURNS TABLE (contact_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.id FROM public.contacts c
  WHERE c.sub_account_id = p_sub_account_id AND c.phone IS NOT NULL AND c.wa_group_jid IS NULL
    AND app.phone_key(c.phone) = app.phone_key(p_phone)
    AND app.phone_digits(c.phone) = app.phone_digits(p_phone)
    AND NOT EXISTS (SELECT 1 FROM public.portal_phone_holds h WHERE h.contact_id = c.id AND h.phone_digits = app.phone_digits(p_phone))
    AND app.current_portal() IS NOT NULL AND app.student_has_access(p_sub_account_id, c.id)
  ORDER BY c.created_at, c.id;
$$;
--> statement-breakpoint

-- app.portal_login_otp_issue for a WhatsApp number: the same rows, limits and answers. status 'sent' with is_member false: no
-- member of this portal has that number, so nothing is sent, but the answer is the same.
CREATE FUNCTION app.portal_login_phone_issue(p_sub_account_id uuid, p_phone text, p_ip_hash text, p_code_hash text, p_salt text)
RETURNS TABLE (status text, is_member boolean, wait_seconds int)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_portal public.portals;
  v_phone text := btrim(coalesce(p_phone, ''));
  v_ip text := nullif(btrim(coalesce(p_ip_hash, '')), '');
  v_last timestamptz;
  v_first timestamptz;
  v_count int;
  v_contact uuid;
BEGIN
  SELECT p.* INTO v_portal FROM public.portals p
  WHERE p.id = app.current_portal() AND p.sub_account_id = p_sub_account_id AND p.status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION 'no such portal' USING ERRCODE = 'P0002'; END IF;
  IF v_phone !~ '^\+[1-9][0-9]{6,14}$' THEN RAISE EXCEPTION 'bad phone' USING ERRCODE = '22023'; END IF;
  IF coalesce(p_code_hash, '') !~ '^[0-9a-f]{64}$' OR coalesce(p_salt, '') !~ '^[0-9a-f]{32}$' THEN RAISE EXCEPTION 'bad code hash' USING ERRCODE = '22023'; END IF;
  IF v_ip IS NOT NULL AND v_ip !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'bad ip hash' USING ERRCODE = '22023'; END IF;

  -- One request at a time per number and portal, so two quick sends can't both pass the limits.
  PERFORM pg_advisory_xact_lock(hashtext('portal_login_otp:' || v_portal.id || ':' || v_phone));

  -- Old codes are of no use after a day.
  DELETE FROM public.portal_login_otps o WHERE o.created_at < now() - interval '1 day';

  SELECT max(o.created_at), min(o.created_at), count(*) INTO v_last, v_first, v_count
  FROM public.portal_login_otps o
  WHERE o.portal_id = v_portal.id AND o.email = v_phone AND o.created_at > now() - interval '15 minutes';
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

  SELECT m.contact_id INTO v_contact FROM app.portal_phone_members(p_sub_account_id, v_phone) m LIMIT 1;

  -- Only the newest code works.
  UPDATE public.portal_login_otps o SET consumed_at = now()
  WHERE o.portal_id = v_portal.id AND o.email = v_phone AND o.consumed_at IS NULL;

  INSERT INTO public.portal_login_otps (agency_id, sub_account_id, portal_id, channel, email, contact_id, code_hash, salt, ip_hash, expires_at)
  VALUES (v_portal.agency_id, v_portal.sub_account_id, v_portal.id, 'whatsapp', v_phone, v_contact, p_code_hash, p_salt, v_ip, now() + interval '10 minutes');
  RETURN QUERY SELECT 'sent'::text, v_contact IS NOT NULL, 0;
END; $$;
--> statement-breakpoint

-- app.portal_login_otp_verify for a WhatsApp code (app.portal_login_otp_pending finds both kinds). 'invalid' also when the
-- member lost access, or no longer has that number, since asking.
CREATE FUNCTION app.portal_login_phone_verify(p_sub_account_id uuid, p_otp uuid, p_code_hash text)
RETURNS TABLE (status text, contact_id uuid, attempts_left int)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  r public.portal_login_otps;
  v_tries int;
BEGIN
  SELECT * INTO r FROM public.portal_login_otps o
  WHERE o.id = p_otp AND o.portal_id = app.current_portal() AND o.sub_account_id = p_sub_account_id AND o.channel = 'whatsapp' FOR UPDATE;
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
  IF NOT EXISTS (SELECT 1 FROM app.portal_phone_members(p_sub_account_id, r.email) m WHERE m.contact_id = r.contact_id) THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, 0;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'ok'::text, r.contact_id, 0;
END; $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.phone_digits(text), app.hold_portal_phone(), app.portal_phone_members(uuid, text),
  app.portal_login_phone_issue(uuid, text, text, text, text), app.portal_login_phone_verify(uuid, uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.portal_login_phone_issue(uuid, text, text, text, text), app.portal_login_phone_verify(uuid, uuid, text) TO app_service;
