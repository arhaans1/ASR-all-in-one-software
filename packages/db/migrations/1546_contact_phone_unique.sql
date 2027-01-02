CREATE TABLE "contact_emails" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"email" text NOT NULL,
	"source" text DEFAULT 'team' NOT NULL,
	"can_sign_in" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contact_emails_email_check" CHECK ("contact_emails"."email" = lower(btrim("contact_emails"."email")) and length("contact_emails"."email") between 3 and 320 and "contact_emails"."email" ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
	CONSTRAINT "contact_emails_source_check" CHECK ("contact_emails"."source" in ('form', 'merge', 'team', 'import'))
);
--> statement-breakpoint
CREATE TABLE "contact_merges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"kept_contact_id" uuid NOT NULL,
	"merged_id" uuid NOT NULL,
	"merged" jsonb NOT NULL,
	"kept_before" jsonb NOT NULL,
	"moved" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"same" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"batch" text,
	"merged_by" uuid,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"undone_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "contact_merge_rows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"merge_id" uuid NOT NULL,
	"table_name" text NOT NULL,
	"row_key" jsonb NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "contact_emails" ADD CONSTRAINT "contact_emails_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_emails" ADD CONSTRAINT "contact_emails_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_merges" ADD CONSTRAINT "contact_merges_merged_by_profiles_id_fk" FOREIGN KEY ("merged_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_merges" ADD CONSTRAINT "contact_merges_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_merges" ADD CONSTRAINT "contact_merges_kept_fk" FOREIGN KEY ("kept_contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_merge_rows" ADD CONSTRAINT "contact_merge_rows_merge_id_contact_merges_id_fk" FOREIGN KEY ("merge_id") REFERENCES "public"."contact_merges"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_merge_rows" ADD CONSTRAINT "contact_merge_rows_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "contact_merge_rows_key" ON "contact_merge_rows" USING btree ("merge_id","table_name","row_key");--> statement-breakpoint
CREATE UNIQUE INDEX "contact_emails_key" ON "contact_emails" USING btree ("sub_account_id","email");--> statement-breakpoint
CREATE INDEX "contact_emails_contact_idx" ON "contact_emails" USING btree ("contact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "contact_merges_merged_key" ON "contact_merges" USING btree ("merged_id") WHERE "contact_merges"."undone_at" is null;--> statement-breakpoint
CREATE INDEX "contact_merges_kept_idx" ON "contact_merges" USING btree ("kept_contact_id");--> statement-breakpoint
CREATE INDEX "contact_merges_sub_account_idx" ON "contact_merges" USING btree ("sub_account_id","created_at");
--> statement-breakpoint
-- ── Rules for the tables ──
ALTER TABLE public.contact_emails ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY contact_emails_select ON public.contact_emails FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'contacts') AND app.contact_in_scope(sub_account_id, contact_id));
--> statement-breakpoint
CREATE POLICY contact_emails_write ON public.contact_emails FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'contacts') AND app.can(sub_account_id, 'contacts.edit') AND app.contact_in_scope(sub_account_id, contact_id))
  WITH CHECK (app.has_module(sub_account_id, 'contacts') AND app.can(sub_account_id, 'contacts.edit') AND app.contact_in_scope(sub_account_id, contact_id));
--> statement-breakpoint
ALTER TABLE public.contact_merges ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY contact_merges_select ON public.contact_merges FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'contacts') AND app.contact_in_scope(sub_account_id, kept_contact_id));
--> statement-breakpoint
-- The copies hold rows of every module, so no one reads them: only the merge writes them and app.undo_merge uses them, run by hand.
-- No audit trigger: each is a copy already, and the merge itself is audited.
ALTER TABLE public.contact_merge_rows ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.contact_merge_rows FROM anon, authenticated, app_service, public;
--> statement-breakpoint
REVOKE ALL ON public.contact_emails, public.contact_merges FROM anon, public;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.contact_merges FROM authenticated;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.contact_emails TO authenticated;
--> statement-breakpoint
GRANT SELECT ON public.contact_merges TO authenticated;
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.contact_emails FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.contact_emails FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.contact_merges FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
-- ── One format for phone numbers ──
-- The dial code of the country a time zone points to, like countryFromTimeZone in phone.ts (packages/db/test/contact-phone.test.ts
-- keeps the two the same). India when the zone names no country.
CREATE FUNCTION app.zone_dial(p_zone text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = '' AS $$
  SELECT CASE
    WHEN z IN ('Asia/Dubai') THEN '971'
    WHEN z IN ('Asia/Muscat') THEN '968'
    WHEN z IN ('Asia/Qatar') THEN '974'
    WHEN z IN ('Asia/Riyadh') THEN '966'
    WHEN z IN ('Asia/Bahrain') THEN '973'
    WHEN z IN ('Asia/Kuwait') THEN '965'
    WHEN z IN ('Asia/Karachi') THEN '92'
    WHEN z IN ('Asia/Dhaka') THEN '880'
    WHEN z IN ('Asia/Kathmandu') THEN '977'
    WHEN z IN ('Asia/Colombo') THEN '94'
    WHEN z IN ('Asia/Singapore') THEN '65'
    WHEN z IN ('Asia/Kuala_Lumpur') THEN '60'
    WHEN z IN ('Asia/Bangkok') THEN '66'
    WHEN z IN ('Asia/Jakarta') THEN '62'
    WHEN z IN ('Asia/Manila') THEN '63'
    WHEN z IN ('Asia/Ho_Chi_Minh') THEN '84'
    WHEN z IN ('Asia/Hong_Kong') THEN '852'
    WHEN z IN ('Asia/Shanghai') THEN '86'
    WHEN z IN ('Asia/Tokyo') THEN '81'
    WHEN z IN ('Asia/Seoul') THEN '82'
    WHEN z IN ('Asia/Taipei') THEN '886'
    WHEN z IN ('Asia/Jerusalem', 'Asia/Tel_Aviv') THEN '972'
    WHEN z IN ('Europe/London') THEN '44'
    WHEN z IN ('Europe/Dublin') THEN '353'
    WHEN z IN ('Europe/Paris') THEN '33'
    WHEN z IN ('Europe/Berlin') THEN '49'
    WHEN z IN ('Europe/Madrid') THEN '34'
    WHEN z IN ('Europe/Rome') THEN '39'
    WHEN z IN ('Europe/Amsterdam') THEN '31'
    WHEN z IN ('Europe/Brussels') THEN '32'
    WHEN z IN ('Europe/Zurich') THEN '41'
    WHEN z IN ('Europe/Vienna') THEN '43'
    WHEN z IN ('Europe/Stockholm') THEN '46'
    WHEN z IN ('Europe/Oslo') THEN '47'
    WHEN z IN ('Europe/Copenhagen') THEN '45'
    WHEN z IN ('Europe/Helsinki') THEN '358'
    WHEN z IN ('Europe/Warsaw') THEN '48'
    WHEN z IN ('Europe/Lisbon') THEN '351'
    WHEN z IN ('Europe/Athens') THEN '30'
    WHEN z IN ('Europe/Istanbul') THEN '90'
    WHEN z IN ('Europe/Moscow') THEN '7'
    WHEN z IN ('Europe/Prague') THEN '420'
    WHEN z IN ('Africa/Johannesburg') THEN '27'
    WHEN z IN ('Africa/Lagos') THEN '234'
    WHEN z IN ('Africa/Nairobi') THEN '254'
    WHEN z IN ('Africa/Cairo') THEN '20'
    WHEN z IN ('Pacific/Auckland') THEN '64'
    WHEN z IN ('America/Sao_Paulo') THEN '55'
    WHEN z IN ('America/Mexico_City') THEN '52'
    WHEN z IN ('America/Argentina/Buenos_Aires') THEN '54'
    WHEN z IN ('America/Bogota') THEN '57'
    WHEN z IN ('America/Lima') THEN '51'
    WHEN z IN ('America/Santiago') THEN '56'
    WHEN z ~ '^(America/(Toronto|Vancouver|Edmonton|Winnipeg|Halifax|St_Johns|Regina|Montreal|New_York|Chicago|Denver|Phoenix|Los_Angeles|Anchorage|Detroit|Boise|Indiana/.+|Kentucky/.+)|Pacific/Honolulu|Canada/.+|US/.+)$' THEN '1'
    WHEN z LIKE 'Australia/%' THEN '61'
    ELSE '91' END
  FROM (SELECT btrim(coalesce(p_zone, '')) AS z) x;
$$;
--> statement-breakpoint
-- A typed number in E.164 (+919876543210): with or without the country code, spaces, dashes, brackets or a leading 0. A
-- number without a country code is read as the account's country. Exactly as typed when it can't be read.
CREATE FUNCTION app.phone_e164(p_phone text, p_zone text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = '' AS $$
  SELECT coalesce('+' || CASE
      WHEN x.intl OR x.cc = '91' THEN coalesce(app.phone_digits(p_phone), CASE WHEN NOT x.intl AND x.d ~ '^0[1-5][0-9]{9}$' THEN '91' || right(x.d, 10) END)
      WHEN x.d !~ '^[0-9]{6,15}$' THEN NULL
      WHEN left(x.d, length(x.cc)) = x.cc AND length(x.d) - length(x.cc) >= CASE WHEN x.cc = '1' THEN 10 ELSE 8 END THEN x.d
      ELSE CASE WHEN length(x.cc || x.n) BETWEEN 7 AND 15 THEN x.cc || x.n END
    END, nullif(btrim(p_phone), ''))
  FROM (SELECT y.*, CASE WHEN y.cc = '39' THEN y.d ELSE regexp_replace(y.d, '^0+', '') END AS n
        FROM (SELECT regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') AS d, coalesce(p_phone, '') ~ '^[^0-9]*([+]|00)' AS intl, app.zone_dial(p_zone) AS cc) y) x;
$$;
--> statement-breakpoint
-- ── Who a contact is ──
-- How much a contact is the one the person uses: their latest visit to the member portal, whether they bought something,
-- and how many courses they have.
CREATE FUNCTION app.contact_standing(p_contact uuid) RETURNS TABLE (last_in timestamptz, bought boolean, courses int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT greatest(
      (SELECT max(v.last_at) FROM public.portal_visits v WHERE v.contact_id = p_contact),
      (SELECT max(e.last_seen_at) FROM public.course_enrollments e WHERE e.contact_id = p_contact),
      (SELECT max(p.last_active_at) FROM public.member_profiles p WHERE p.contact_id = p_contact)),
    EXISTS (SELECT 1 FROM public.orders o WHERE o.contact_id = p_contact AND o.status IN ('paid', 'refunded'))
      OR EXISTS (SELECT 1 FROM public.subscriptions s WHERE s.contact_id = p_contact AND s.status <> 'pending'),
    (SELECT count(*)::int FROM public.course_enrollments e WHERE e.contact_id = p_contact AND e.status = 'active');
$$;
--> statement-breakpoint
-- Whether the contact has something only they should open: courses, a community, paid orders, documents, or a team login.
-- The same rule as app.hold_portal_phone.
CREATE FUNCTION app.contact_protected(p_contact uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.course_enrollments e WHERE e.contact_id = p_contact)
    OR EXISTS (SELECT 1 FROM public.community_members m WHERE m.contact_id = p_contact)
    OR EXISTS (SELECT 1 FROM public.orders o WHERE o.contact_id = p_contact AND o.status IN ('paid', 'refunded'))
    OR EXISTS (SELECT 1 FROM public.billing_documents d WHERE d.contact_id = p_contact)
    OR EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = p_contact AND c.team_user_id IS NOT NULL);
$$;
--> statement-breakpoint
-- The contact with this email: their own (primary) one first, else one of their other emails. `p_sign_in`: only emails
-- that may sign in to the member portal.
CREATE FUNCTION app.contact_by_email(p_sub_account_id uuid, p_email text, p_sign_in boolean) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(
    (SELECT c.id FROM public.contacts c WHERE c.sub_account_id = p_sub_account_id AND lower(c.email) = lower(btrim(p_email)) LIMIT 1),
    (SELECT x.contact_id FROM public.contact_emails x WHERE x.sub_account_id = p_sub_account_id AND x.email = lower(btrim(p_email)) AND (x.can_sign_in OR NOT p_sign_in) LIMIT 1));
$$;
--> statement-breakpoint
-- Where a contact is now: the one it was merged into, else itself. Links sent before a merge keep working.
CREATE FUNCTION app.merged_into(p_contact uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((SELECT m.kept_contact_id FROM public.contact_merges m WHERE m.merged_id = p_contact AND m.undone_at IS NULL), p_contact);
$$;
--> statement-breakpoint
-- Who has these numbers and emails in the account (adding, editing and importing contacts): one row per number or email that is
-- taken. Someone who may not see that contact learns only that it's taken.
CREATE FUNCTION app.contact_owners(p_sub_account_id uuid, p_phones text[], p_emails text[]) RETURNS TABLE (kind text, value text, contact_id uuid, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT f.kind, f.value, CASE WHEN f.seen THEN f.id END,
    CASE WHEN f.seen THEN (SELECT coalesce(nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), ''), c.email, c.phone, 'Contact') FROM public.contacts c WHERE c.id = f.id) END
  FROM (
    SELECT t.*, app.contact_in_scope(p_sub_account_id, t.id) AS seen
    FROM (
      SELECT 'phone' AS kind, v.value, (
          SELECT c.id FROM public.contacts c CROSS JOIN LATERAL app.contact_standing(c.id) st
          WHERE c.sub_account_id = p_sub_account_id AND c.phone IS NOT NULL AND c.wa_group_jid IS NULL
            AND app.phone_key(c.phone) = app.phone_key(v.e164) AND app.phone_digits(c.phone) = app.phone_digits(v.e164)
          ORDER BY st.last_in DESC NULLS LAST, st.bought DESC, st.courses DESC, c.created_at, c.id LIMIT 1) AS id
      FROM (SELECT p.value, app.phone_e164(p.value, s.timezone) AS e164 FROM public.sub_accounts s, unnest(p_phones[1:5000]) AS p(value) WHERE s.id = p_sub_account_id) v
      UNION ALL
      SELECT 'email', e.value, app.contact_by_email(p_sub_account_id, e.value, false) FROM unnest(p_emails[1:5000]) AS e(value)
    ) t
    WHERE t.id IS NOT NULL AND app.has_module(p_sub_account_id, 'contacts')) f;
$$;
--> statement-breakpoint
-- ── A number belongs to one contact ──
-- Every way a contact is made or changed goes through here: the number is kept in E.164, and a number (or an email that is
-- another contact's extra one) already in use is refused, naming the contact in the error's detail. Public sign-ups, bookings
-- and payments never fail on it: app.match_contact turned `app.contact_match` on, and the contact keeps what it had.
CREATE FUNCTION app.contact_identity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_digits text;
  v_other uuid;
  v_soft boolean := coalesce(current_setting('app.contact_match', true), '') = 'on' OR (TG_OP = 'UPDATE' AND auth.uid() IS NULL);
BEGIN
  -- Found by the number with an email that isn't their own (one of the family, say): they keep their name.
  IF TG_OP = 'UPDATE' AND coalesce(current_setting('app.contact_match', true), '') = 'on' AND nullif(btrim(OLD.email), '') IS NOT NULL AND nullif(btrim(OLD.first_name), '') IS NOT NULL
    AND coalesce(nullif(current_setting('app.contact_match_email', true), ''), lower(btrim(OLD.email))) <> lower(btrim(OLD.email)) THEN
    NEW.first_name := OLD.first_name;
    NEW.last_name := OLD.last_name;
  END IF;

  IF NEW.phone IS NOT NULL AND NEW.wa_group_jid IS NULL AND (TG_OP = 'INSERT' OR NEW.phone IS DISTINCT FROM OLD.phone) THEN
    NEW.phone := app.phone_e164(NEW.phone, (SELECT s.timezone FROM public.sub_accounts s WHERE s.id = NEW.sub_account_id));
    v_digits := app.phone_digits(NEW.phone);
    -- The same number written another way is no change.
    IF v_digits IS NOT NULL AND (TG_OP = 'INSERT' OR v_digits IS DISTINCT FROM app.phone_digits(OLD.phone)) THEN
      SELECT c.id INTO v_other FROM public.contacts c
      WHERE c.sub_account_id = NEW.sub_account_id AND c.phone IS NOT NULL AND c.wa_group_jid IS NULL AND c.id <> NEW.id
        AND app.phone_key(c.phone) = app.phone_key(NEW.phone) AND app.phone_digits(c.phone) = v_digits
      LIMIT 1;
      IF v_other IS NOT NULL THEN
        IF v_soft THEN
          NEW.phone := CASE WHEN TG_OP = 'UPDATE' THEN OLD.phone END;
        ELSE
          RAISE EXCEPTION 'Another contact already has this phone number.' USING ERRCODE = '23505', CONSTRAINT = 'contacts_phone_digits_key', DETAIL = v_other::text;
        END IF;
      END IF;
    END IF;
  END IF;

  IF nullif(btrim(NEW.email), '') IS NOT NULL AND (TG_OP = 'INSERT' OR lower(btrim(NEW.email)) IS DISTINCT FROM lower(btrim(OLD.email))) THEN
    SELECT x.contact_id INTO v_other FROM public.contact_emails x
    WHERE x.sub_account_id = NEW.sub_account_id AND x.email = lower(btrim(NEW.email)) AND x.contact_id <> NEW.id;
    IF v_soft AND v_other IS NULL THEN
      SELECT c.id INTO v_other FROM public.contacts c WHERE c.sub_account_id = NEW.sub_account_id AND lower(c.email) = lower(btrim(NEW.email)) AND c.id <> NEW.id;
    END IF;
    IF v_other IS NOT NULL THEN
      IF v_soft THEN
        NEW.email := CASE WHEN TG_OP = 'UPDATE' THEN OLD.email END;
      ELSE
        RAISE EXCEPTION 'Another contact already has this email.' USING ERRCODE = '23505', CONSTRAINT = 'contact_emails_key', DETAIL = v_other::text;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER contact_identity BEFORE INSERT OR UPDATE OF phone, email ON public.contacts FOR EACH ROW EXECUTE FUNCTION app.contact_identity();
--> statement-breakpoint
-- One of the contact's other emails became the primary one: the two swap places, so both keep working.
CREATE FUNCTION app.contact_email_swap() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM public.contact_emails x WHERE x.contact_id = NEW.id AND x.email = lower(btrim(NEW.email));
  IF FOUND AND lower(btrim(OLD.email)) ~ '^[^@[:space:]]+@[^@[:space:]]+$' THEN
    INSERT INTO public.contact_emails (agency_id, sub_account_id, contact_id, email, source)
    VALUES (NEW.agency_id, NEW.sub_account_id, NEW.id, lower(btrim(OLD.email)), 'team') ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER contact_email_swap AFTER UPDATE OF email ON public.contacts FOR EACH ROW WHEN (NEW.email IS NOT NULL AND NEW.email IS DISTINCT FROM OLD.email) EXECUTE FUNCTION app.contact_email_swap();
--> statement-breakpoint
-- An extra email is nobody's primary one.
CREATE FUNCTION app.contact_emails_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_other uuid;
BEGIN
  SELECT c.id INTO v_other FROM public.contacts c WHERE c.sub_account_id = NEW.sub_account_id AND lower(c.email) = NEW.email;
  IF v_other IS NULL THEN RETURN NEW; END IF;
  IF v_other = NEW.contact_id THEN
    RAISE EXCEPTION 'This is already their email.' USING ERRCODE = '23505', CONSTRAINT = 'contact_emails_primary', DETAIL = v_other::text;
  END IF;
  RAISE EXCEPTION 'Another contact already has this email.' USING ERRCODE = '23505', CONSTRAINT = 'contact_emails_key', DETAIL = v_other::text;
END; $$;
--> statement-breakpoint
CREATE TRIGGER contact_emails_guard BEFORE INSERT OR UPDATE OF email, contact_id ON public.contact_emails FOR EACH ROW EXECUTE FUNCTION app.contact_emails_guard();
--> statement-breakpoint
-- ── Finding the contact of someone who signs up, books or pays ──
-- The number decides, then the email (their own, or one of their others). A new email typed with a known number is kept as an
-- extra one: the primary email, which they sign in with, never changes. It may sign in itself unless the contact already
-- has something to protect (app.contact_protected): then the team allows it on the contact page.
-- One exception: the number is on a contact without courses or orders, and the email is another contact who has them. They
-- typed the email they sign in with, so that one is used, and a note tells the team the two may be one person.
CREATE OR REPLACE FUNCTION app.match_contact(p_sub_account_id uuid, p_email text, p_phone text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_email text := nullif(lower(btrim(p_email)), '');
  v_phone text;
  v_digits text;
  v_contact uuid;
  v_by_email uuid;
  v_lock text;
  c record;
BEGIN
  PERFORM set_config('app.contact_match', 'on', true);
  PERFORM set_config('app.contact_match_email', coalesce(v_email, ''), true);
  v_phone := app.phone_e164(p_phone, (SELECT s.timezone FROM public.sub_accounts s WHERE s.id = p_sub_account_id));
  v_digits := app.phone_digits(v_phone);
  -- Two sign-ups at once with the same number or email wait for each other (up to 2 seconds), so both find one contact.
  FOREACH v_lock IN ARRAY array_remove(ARRAY['phone:' || coalesce(v_digits, app.phone_key(v_phone)), 'email:' || v_email], NULL) LOOP
    FOR i IN 1..40 LOOP
      EXIT WHEN pg_try_advisory_xact_lock(hashtextextended('contact:' || p_sub_account_id || ':' || v_lock, 0));
      PERFORM pg_sleep(0.05);
    END LOOP;
  END LOOP;

  IF app.phone_key(v_phone) IS NOT NULL THEN
    -- More than one only for numbers shared from before this rule: the one with this email, else the one the person uses.
    SELECT x.id INTO v_contact FROM public.contacts x CROSS JOIN LATERAL app.contact_standing(x.id) st
    WHERE x.sub_account_id = p_sub_account_id AND x.phone IS NOT NULL AND x.wa_group_jid IS NULL
      AND app.phone_key(x.phone) = app.phone_key(v_phone) AND app.phone_digits(x.phone) IS NOT DISTINCT FROM v_digits
    ORDER BY (lower(x.email) IS NOT DISTINCT FROM v_email AND v_email IS NOT NULL) DESC, st.last_in DESC NULLS LAST, st.bought DESC, st.courses DESC, x.created_at, x.id
    LIMIT 1;
  END IF;
  IF v_email IS NULL THEN RETURN v_contact; END IF;
  v_by_email := app.contact_by_email(p_sub_account_id, v_email, false);
  IF v_contact IS NULL OR v_contact = v_by_email THEN RETURN v_by_email; END IF;

  IF v_by_email IS NOT NULL THEN
    IF app.contact_protected(v_by_email) AND NOT app.contact_protected(v_contact) THEN
      SELECT v_by_email, v_contact INTO v_contact, v_by_email;
    END IF;
    INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
    SELECT k.agency_id, k.sub_account_id, k.id, n.body
    FROM public.contacts k JOIN public.contacts o ON o.id = v_by_email
    CROSS JOIN LATERAL (SELECT 'Possible duplicate: they typed a phone number and an email that belong to two contacts, this one and '
      || coalesce(nullif(btrim(concat_ws(' ', o.first_name, o.last_name)), ''), o.email, o.phone, 'another one') || coalesce(' (' || coalesce(o.email, o.phone) || ')', '')
      || '. If it is the same person, merge them in Contacts, Duplicates.' AS body) n
    WHERE k.id = v_contact AND NOT EXISTS (SELECT 1 FROM public.contact_notes y WHERE y.contact_id = k.id AND y.body = n.body);
    RETURN v_contact;
  END IF;

  SELECT x.agency_id, nullif(btrim(x.email), '') AS email INTO c FROM public.contacts x WHERE x.id = v_contact;
  IF c.email IS NOT NULL AND v_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' AND length(v_email) <= 320 THEN
    INSERT INTO public.contact_emails (agency_id, sub_account_id, contact_id, email, source, can_sign_in)
    VALUES (c.agency_id, p_sub_account_id, v_contact, v_email, 'form', NOT app.contact_protected(v_contact))
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN v_contact;
END; $$;
--> statement-breakpoint
-- ── Signing in and email by any of a contact's emails ──
CREATE OR REPLACE FUNCTION app.student_lookup(p_sub_account_id uuid, p_email text)
 RETURNS TABLE(contact_id uuid, first_name text, business_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT c.id, c.first_name, s.name FROM public.contacts c
  JOIN public.sub_accounts s ON s.id = c.sub_account_id
  WHERE c.id = app.contact_by_email(p_sub_account_id, p_email, true) AND app.student_has_access(p_sub_account_id, c.id)
  LIMIT 1;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.portal_no_access(p_sub_account_id uuid, p_email text)
 RETURNS TABLE(contact_id uuid, first_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT c.id, c.first_name FROM public.contacts c
  WHERE c.id = app.contact_by_email(p_sub_account_id, p_email, false) AND c.team_user_id IS NULL
    AND c.portal_blocked_at IS NULL AND c.unsubscribed_at IS NULL
    AND app.current_portal() IS NOT NULL AND NOT app.student_has_access(p_sub_account_id, c.id)
  ORDER BY c.created_at LIMIT 1;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.portal_login_otp_verify(p_sub_account_id uuid, p_otp uuid, p_code_hash text)
 RETURNS TABLE(status text, contact_id uuid, attempts_left integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  IF app.contact_by_email(p_sub_account_id, r.email, true) IS DISTINCT FROM r.contact_id
    OR NOT app.student_has_access(p_sub_account_id, r.contact_id) THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, 0;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'ok'::text, r.contact_id, 0;
END; $function$;
--> statement-breakpoint
-- Numbers shared from before the rule: the contact the person uses comes first, not the oldest.
CREATE OR REPLACE FUNCTION app.portal_phone_members(p_sub_account_id uuid, p_phone text)
 RETURNS TABLE(contact_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT c.id FROM public.contacts c CROSS JOIN LATERAL app.contact_standing(c.id) st
  WHERE c.sub_account_id = p_sub_account_id AND c.phone IS NOT NULL AND c.wa_group_jid IS NULL
    AND app.phone_key(c.phone) = app.phone_key(p_phone)
    AND app.phone_digits(c.phone) = app.phone_digits(p_phone)
    AND NOT EXISTS (SELECT 1 FROM public.portal_phone_holds h WHERE h.contact_id = c.id AND h.phone_digits = app.phone_digits(p_phone))
    AND app.current_portal() IS NOT NULL AND app.student_has_access(p_sub_account_id, c.id)
  ORDER BY st.last_in DESC NULLS LAST, st.bought DESC, st.courses DESC, c.created_at, c.id;
$function$;
--> statement-breakpoint
-- Someone typed an email that was added to a member on a public page and that the team hasn't allowed yet: which email does sign in
-- ("l•••@gmail.com"). Null for everyone else.
CREATE FUNCTION app.portal_held_email(p_sub_account_id uuid, p_email text) RETURNS TABLE (contact_id uuid, first_name text, hint text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.id, c.first_name, left(c.email, 1) || '•••@' || split_part(c.email, '@', 2)
  FROM public.contact_emails x JOIN public.contacts c ON c.id = x.contact_id
  WHERE x.sub_account_id = p_sub_account_id AND x.email = lower(btrim(p_email)) AND NOT x.can_sign_in AND c.email IS NOT NULL
    AND app.current_portal() IS NOT NULL AND app.student_has_access(p_sub_account_id, c.id);
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.email_reply_target(p_sub_account_id uuid, p_to text)
 RETURNS TABLE(contact_id uuid, inbound_replies boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT
    app.contact_by_email(p_sub_account_id, p_to, false),
    coalesce((SELECT e.inbound_replies FROM public.email_settings e WHERE e.sub_account_id = p_sub_account_id), true);
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.record_inbound_email(p_channel_id uuid, p_from text, p_name text, p_subject text, p_body text, p_provider_message_id text, p_attachments jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  ch record;
  v_email text := lower(trim(coalesce(p_from, '')));
  v_contact uuid;
  v_conv uuid;
  v_id uuid;
BEGIN
  SELECT * INTO ch FROM public.messaging_channels WHERE id = p_channel_id AND kind = 'imap';
  IF NOT FOUND OR v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM public.messages m WHERE m.channel = 'email' AND m.provider_message_id = left(p_provider_message_id, 300)) THEN RETURN NULL; END IF;

  v_contact := app.contact_by_email(ch.sub_account_id, v_email, false);
  IF v_contact IS NULL THEN
    IF coalesce((ch.settings ->> 'createContacts')::boolean, false) IS NOT TRUE THEN RETURN NULL; END IF;
    v_contact := app.upsert_public_contact(ch.agency_id, ch.sub_account_id,
      jsonb_build_object('email', v_email, 'first_name', split_part(coalesce(p_name, ''), ' ', 1),
        'last_name', nullif(substr(coalesce(p_name, ''), length(split_part(coalesce(p_name, ''), ' ', 1)) + 2), '')),
      '{}', 'Email');
  END IF;

  INSERT INTO public.conversations (agency_id, sub_account_id, contact_id) VALUES (ch.agency_id, ch.sub_account_id, v_contact)
  ON CONFLICT (contact_id) DO UPDATE SET status = public.conversations.status
  RETURNING id INTO v_conv;
  INSERT INTO public.messages (agency_id, sub_account_id, conversation_id, direction, channel, subject, body, status, provider_message_id, attachments)
  VALUES (ch.agency_id, ch.sub_account_id, v_conv, 'inbound', 'email', left(p_subject, 200), left(coalesce(p_body, ''), 10000), 'received', left(p_provider_message_id, 300), coalesce(p_attachments, '[]'::jsonb))
  ON CONFLICT (channel, provider_message_id) DO NOTHING
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.record_ses_inbound(p_sub_account_id uuid, p_contact_id uuid, p_from text, p_name text, p_subject text, p_body text, p_message_id text, p_refs text[])
 RETURNS TABLE(message_id uuid, sub_account_id uuid, forward_to text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  s record;
  r public.email_settings;
  v_email text := lower(trim(coalesce(p_from, '')));
  v_key text;
  v_contact uuid;
  v_conv uuid;
  v_id uuid;
  v_sub uuid := p_sub_account_id;
BEGIN
  -- A contact's reply address names only the contact.
  IF p_contact_id IS NOT NULL THEN
    SELECT c.sub_account_id INTO v_sub FROM public.contacts c WHERE c.id = p_contact_id;
  END IF;
  SELECT * INTO s FROM public.sub_accounts WHERE id = v_sub;
  IF NOT FOUND OR trim(coalesce(p_message_id, '')) = '' THEN RETURN; END IF;
  r := app.ensure_email_settings(v_sub);
  v_key := left('ses:' || v_sub::text || ':' || trim(p_message_id), 300);
  IF EXISTS (SELECT 1 FROM public.messages m WHERE m.channel = 'email' AND m.provider_message_id = v_key) THEN RETURN; END IF;

  IF p_contact_id IS NOT NULL THEN
    v_contact := p_contact_id;
  ELSE
    SELECT m.conversation_id INTO v_conv
    FROM public.messages m
    WHERE m.channel = 'email' AND m.sub_account_id = v_sub AND m.direction = 'outbound'
      AND m.provider_message_id = ANY (ARRAY(SELECT left(trim(x), 300) FROM unnest(coalesce(p_refs, '{}')) x WHERE trim(x) <> '' LIMIT 100))
    ORDER BY m.created_at DESC
    LIMIT 1;
    IF v_conv IS NULL THEN
      IF v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN RETURN; END IF;
      v_contact := app.contact_by_email(v_sub, v_email, false);
      IF v_contact IS NULL THEN
        IF NOT r.inbound_create_contacts THEN RETURN; END IF;
        v_contact := app.upsert_public_contact(s.agency_id, v_sub,
          jsonb_build_object('email', v_email, 'first_name', split_part(coalesce(p_name, ''), ' ', 1),
            'last_name', nullif(substr(coalesce(p_name, ''), length(split_part(coalesce(p_name, ''), ' ', 1)) + 2), '')),
          '{}', 'Email');
      END IF;
    END IF;
  END IF;

  IF v_conv IS NULL THEN
    INSERT INTO public.conversations (agency_id, sub_account_id, contact_id) VALUES (s.agency_id, v_sub, v_contact)
    ON CONFLICT (contact_id) DO UPDATE SET status = public.conversations.status
    RETURNING id INTO v_conv;
  END IF;
  INSERT INTO public.messages (agency_id, sub_account_id, conversation_id, direction, channel, subject, body, status, provider_message_id)
  VALUES (s.agency_id, v_sub, v_conv, 'inbound', 'email', left(p_subject, 200), left(coalesce(p_body, ''), 10000), 'received', v_key)
  ON CONFLICT (channel, provider_message_id) DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN RETURN; END IF;
  RETURN QUERY SELECT v_id, v_sub, nullif(r.inbound_forward_to, '');
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.record_mailbox_sent_email(p_channel_id uuid, p_recipients text[], p_subject text, p_body text, p_message_id text, p_refs text[], p_attachments jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  ch record;
  v_mid text := left(trim(coalesce(p_message_id, '')), 250);
  v_key text;
  v_recipients text[];
  v_refs text[];
  v_conv uuid;
  v_contact uuid;
  v_id uuid;
BEGIN
  SELECT * INTO ch FROM public.messaging_channels WHERE id = p_channel_id AND kind = 'imap';
  IF NOT FOUND OR v_mid = '' THEN RETURN NULL; END IF;
  v_key := left(p_channel_id::text || ':' || v_mid, 300);
  IF EXISTS (SELECT 1 FROM public.messages m WHERE m.channel = 'email'
    AND (m.provider_message_id = v_key OR (m.provider_message_id = v_mid AND m.sub_account_id = ch.sub_account_id))) THEN
    RETURN NULL;
  END IF;

  v_recipients := ARRAY(SELECT DISTINCT lower(trim(r)) FROM unnest(coalesce(p_recipients, '{}')) r WHERE trim(r) <> '' AND lower(trim(r)) <> lower(ch.address));
  v_refs := ARRAY(SELECT left(trim(r), 250) FROM unnest(coalesce(p_refs, '{}')) r WHERE trim(r) <> '' LIMIT 50);

  -- The thread it replies to, if that thread's contact is one of the recipients.
  SELECT m.conversation_id INTO v_conv
  FROM public.messages m
  JOIN public.conversations cv ON cv.id = m.conversation_id
  JOIN public.contacts c ON c.id = cv.contact_id
  WHERE m.channel = 'email' AND m.sub_account_id = ch.sub_account_id
    AND m.provider_message_id IN (SELECT r FROM unnest(v_refs) r UNION ALL SELECT left(p_channel_id::text || ':' || r, 300) FROM unnest(v_refs) r)
    AND (lower(c.email) = ANY (v_recipients) OR EXISTS (SELECT 1 FROM public.contact_emails x WHERE x.contact_id = c.id AND x.email = ANY (v_recipients)))
  ORDER BY m.created_at DESC
  LIMIT 1;

  IF v_conv IS NULL THEN
    SELECT c.id INTO v_contact
    FROM unnest(coalesce(p_recipients, '{}')) WITH ORDINALITY AS t(addr, n)
    JOIN public.contacts c ON c.id = app.contact_by_email(ch.sub_account_id, t.addr, false)
    WHERE lower(trim(t.addr)) = ANY (v_recipients)
    ORDER BY t.n
    LIMIT 1;
    IF v_contact IS NULL THEN RETURN NULL; END IF;
    INSERT INTO public.conversations (agency_id, sub_account_id, contact_id) VALUES (ch.agency_id, ch.sub_account_id, v_contact)
    ON CONFLICT (contact_id) DO UPDATE SET status = public.conversations.status
    RETURNING id INTO v_conv;
  END IF;

  INSERT INTO public.messages (agency_id, sub_account_id, conversation_id, direction, channel, subject, body, status, provider_message_id, attachments, origin)
  VALUES (ch.agency_id, ch.sub_account_id, v_conv, 'outbound', 'email', left(p_subject, 200), left(coalesce(p_body, ''), 10000), 'sent', v_key, coalesce(p_attachments, '[]'::jsonb), 'mailbox')
  ON CONFLICT (channel, provider_message_id) DO NOTHING
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.team_portal_sync(p_sub_account_id uuid, p_user_id uuid, p_create boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_agency uuid;
  v_ok boolean;
  v_contact uuid;
  v_email text;
  v_name text;
  v_match record;
BEGIN
  IF p_sub_account_id IS NULL OR p_user_id IS NULL THEN RETURN NULL; END IF;
  SELECT s.agency_id INTO v_agency FROM public.sub_accounts s WHERE s.id = p_sub_account_id AND s.deleted_at IS NULL;
  v_ok := v_agency IS NOT NULL
    AND (app.user_can(p_sub_account_id, p_user_id, 'courses.view') OR app.user_can(p_sub_account_id, p_user_id, 'community.view'));
  SELECT c.id INTO v_contact FROM public.contacts c WHERE c.sub_account_id = p_sub_account_id AND c.team_user_id = p_user_id;
  IF NOT v_ok THEN
    IF v_contact IS NOT NULL THEN
      UPDATE public.contacts SET team_user_id = NULL, tags = array_remove(tags, 'Team') WHERE id = v_contact;
    END IF;
    RETURN NULL;
  END IF;
  IF v_contact IS NULL THEN
    IF NOT p_create THEN RETURN NULL; END IF;
    SELECT nullif(lower(btrim(p.email)), ''), nullif(btrim(p.full_name), '') INTO v_email, v_name FROM public.profiles p WHERE p.id = p_user_id;
    PERFORM set_config('app.team_sync', 'on', true);
    -- One person, one portal profile: a contact with their email is theirs.
    IF v_email IS NOT NULL THEN
      SELECT c.id, c.team_user_id INTO v_match FROM public.contacts c WHERE c.id = app.contact_by_email(p_sub_account_id, v_email, false);
      IF FOUND AND v_match.team_user_id IS NULL THEN
        UPDATE public.contacts SET team_user_id = p_user_id, tags = CASE WHEN 'Team' = ANY (tags) THEN tags ELSE array_append(tags, 'Team') END
        WHERE id = v_match.id;
        v_contact := v_match.id;
      ELSIF FOUND THEN
        v_email := NULL; -- that email is another team member's contact
      END IF;
    END IF;
    IF v_contact IS NULL THEN
      INSERT INTO public.contacts (agency_id, sub_account_id, first_name, last_name, email, tags, source, team_user_id)
      VALUES (v_agency, p_sub_account_id,
        left(coalesce(split_part(v_name, ' ', 1), split_part(v_email, '@', 1), 'Team'), 100),
        left(nullif(btrim(substr(v_name, length(split_part(v_name, ' ', 1)) + 1)), ''), 100),
        v_email, ARRAY['Team'], 'team', p_user_id)
      RETURNING id INTO v_contact;
    END IF;
    PERFORM set_config('app.team_sync', 'off', true);
  END IF;
  PERFORM app.team_contact_grant(v_contact);
  RETURN v_contact;
END $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.unsubscribe_contact(p_contact_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE c record; v_was timestamptz;
BEGIN
  -- A link sent before this contact was merged into another.
  p_contact_id := app.merged_into(p_contact_id);
  SELECT unsubscribed_at INTO v_was FROM public.contacts WHERE id = p_contact_id;
  UPDATE public.contacts SET unsubscribed_at = coalesce(unsubscribed_at, now()) WHERE id = p_contact_id RETURNING * INTO c;
  IF c IS NULL THEN RETURN NULL; END IF;
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
  SELECT c.agency_id, c.sub_account_id, c.id, 'Unsubscribed from marketing email'
  WHERE NOT EXISTS (SELECT 1 FROM public.contact_notes n WHERE n.contact_id = c.id AND n.body = 'Unsubscribed from marketing email');
  IF v_was IS NULL THEN
    PERFORM app.enroll_contact(c.sub_account_id, c.id, 'email_event',
      jsonb_build_object('event', 'unsubscribed', 'broadcastId', '', 'workflowId', '', 'stepId', '', 'templateId', '')::text, NULL);
  END IF;
  RETURN (SELECT name FROM public.sub_accounts WHERE id = c.sub_account_id);
END; $function$;
--> statement-breakpoint
-- ── Merging two contacts ──
-- Nothing is sent and no automation starts while contacts are merged.
CREATE FUNCTION app.merge_quiet() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$ BEGIN RETURN NULL; END; $$;
--> statement-breakpoint
CREATE TRIGGER a_merge_quiet BEFORE INSERT ON public.workflow_enrollments FOR EACH ROW WHEN (coalesce(current_setting('app.merging', true), '') = 'on') EXECUTE FUNCTION app.merge_quiet();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.assign_booking_lead(p_appointment_id uuid, p_previous_user uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  a record;
  c record;
  ct record;
  v_user uuid;
  v_name text;
  v_owner_name text;
  v_owner boolean := false;
  v_added int := 0;
  v_deals int := 0;
  v_parts text[] := '{}';
BEGIN
  -- A merge moves bookings as they are: nobody is assigned again.
  IF coalesce(current_setting('app.merging', true), '') = 'on' THEN RETURN; END IF;
  SELECT * INTO a FROM public.appointments WHERE id = p_appointment_id;
  IF NOT FOUND OR a.status <> 'booked' OR a.contact_id IS NULL OR a.assigned_user_id IS NULL THEN RETURN; END IF;
  SELECT * INTO c FROM public.calendars WHERE id = a.calendar_id;
  IF NOT FOUND OR c.kind <> 'round_robin' OR c.assign_lead = 'off' THEN RETURN; END IF;
  v_user := a.assigned_user_id;
  SELECT x.id, x.owner_user_id INTO ct FROM public.contacts x WHERE x.id = a.contact_id AND x.sub_account_id = a.sub_account_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  -- The contact's owner: always, or when it has none (or it was the member who had the booking before).
  IF ct.owner_user_id IS DISTINCT FROM v_user
     AND (c.assign_lead = 'always' OR ct.owner_user_id IS NULL OR ct.owner_user_id = p_previous_user) THEN
    UPDATE public.contacts SET owner_user_id = v_user WHERE id = ct.id;
    v_owner := true;
  END IF;

  -- The contact's people: the member is added (so they see the lead whoever owns it); a member who lost the booking to
  -- a move loses the place this gave them (not one given by hand).
  IF p_previous_user IS NOT NULL AND p_previous_user <> v_user THEN
    DELETE FROM public.contact_assignees WHERE contact_id = ct.id AND user_id = p_previous_user AND assignment_role = 'round_robin';
  END IF;
  INSERT INTO public.contact_assignees (contact_id, agency_id, sub_account_id, user_id, assignment_role)
  VALUES (ct.id, a.agency_id, a.sub_account_id, v_user, 'round_robin')
  ON CONFLICT (contact_id, user_id) DO NOTHING;
  GET DIAGNOSTICS v_added = ROW_COUNT;

  -- The open deal on the calendar's pipeline (any pipeline when it has none), with the same rule as the contact.
  UPDATE public.opportunities o SET owner_user_id = v_user
  WHERE o.contact_id = ct.id AND o.sub_account_id = a.sub_account_id AND o.status = 'open'
    AND (c.lead_pipeline_id IS NULL OR o.pipeline_id = c.lead_pipeline_id)
    AND o.owner_user_id IS DISTINCT FROM v_user
    AND (c.assign_lead = 'always' OR o.owner_user_id IS NULL OR o.owner_user_id = p_previous_user);
  GET DIAGNOSTICS v_deals = ROW_COUNT;

  IF NOT v_owner AND v_added = 0 AND v_deals = 0 THEN RETURN; END IF;
  SELECT coalesce(nullif(p.full_name, ''), p.email, 'A team member') INTO v_name FROM public.profiles p WHERE p.id = v_user;
  IF v_owner THEN v_parts := v_parts || 'the contact''s owner'::text;
  ELSIF v_added > 0 THEN v_parts := v_parts || 'assigned to this contact'::text;
  END IF;
  IF v_deals > 0 THEN
    v_parts := v_parts || ('the owner of ' || v_deals || ' open deal' || CASE WHEN v_deals = 1 THEN '' ELSE 's' END);
  END IF;
  IF NOT v_owner AND ct.owner_user_id IS NOT NULL THEN
    SELECT coalesce(nullif(p.full_name, ''), p.email) INTO v_owner_name FROM public.profiles p WHERE p.id = ct.owner_user_id;
  END IF;
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
  VALUES (a.agency_id, a.sub_account_id, ct.id,
    left('Round robin: ' || coalesce(v_name, 'A team member') || ' is now ' || array_to_string(v_parts, ' and ')
      || ' (booked on "' || c.name || '")'
      || CASE WHEN v_owner_name IS NOT NULL THEN '. The owner stays ' || v_owner_name ELSE '' END || '.', 4000));
END; $function$;
--> statement-breakpoint
-- Every column that holds a contact: the foreign keys to contacts, and the tables that keep the id without one.
CREATE FUNCTION app.contact_columns() RETURNS TABLE (tab text, col text, on_delete "char")
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT c.relname::text, a.attname::text, k.confdeltype
  FROM pg_catalog.pg_constraint k
  JOIN pg_catalog.pg_class c ON c.oid = k.conrelid
  JOIN LATERAL unnest(k.conkey, k.confkey) AS u(ck, fk) ON true
  JOIN pg_catalog.pg_attribute f ON f.attrelid = k.confrelid AND f.attnum = u.fk AND f.attname = 'id'
  JOIN pg_catalog.pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = u.ck
  WHERE k.contype = 'f' AND k.confrelid = 'public.contacts'::regclass
  UNION
  SELECT t.tab, 'contact_id', 'c' FROM unnest(ARRAY['appointments', 'broadcast_recipients', 'community_challenge_checkins', 'community_comment_likes', 'community_likes',
    'community_members', 'community_poll_votes', 'community_post_follows', 'course_enrollments', 'form_submissions', 'orders', 'subscription_payment_failures',
    'subscriptions', 'webinar_registrations', 'workflow_enrollments', 'workflow_events']) AS t(tab);
$$;
--> statement-breakpoint
-- Moves every row of a table from one id to another. A row that can't move, because the kept one has the same thing (two likes on one
-- post), stays behind: it's returned, and removed when `p_drop`.
CREATE FUNCTION app.merge_move(p_table text, p_column text, p_keep uuid, p_merge uuid, p_drop boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_n int;
  v_moved int := 0;
  v_same jsonb := '[]'::jsonb;
  r record;
BEGIN
  BEGIN
    EXECUTE format('UPDATE public.%I SET %I = $1 WHERE %I = $2', p_table, p_column, p_column) USING p_keep, p_merge;
    GET DIAGNOSTICS v_moved = ROW_COUNT;
    RETURN jsonb_build_object('moved', v_moved, 'same', v_same);
  EXCEPTION WHEN unique_violation OR check_violation THEN
    v_moved := 0;
  END;
  FOR r IN EXECUTE format('SELECT t.ctid AS at, to_jsonb(t) AS data FROM public.%I t WHERE %I = $1', p_table, p_column) USING p_merge LOOP
    BEGIN
      EXECUTE format('UPDATE public.%I SET %I = $1 WHERE ctid = $2', p_table, p_column) USING p_keep, r.at;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_moved := v_moved + v_n;
    EXCEPTION WHEN unique_violation OR check_violation THEN
      v_same := v_same || jsonb_build_array(r.data);
      IF p_drop THEN EXECUTE format('DELETE FROM public.%I WHERE ctid = $1', p_table) USING r.at; END IF;
    END;
  END LOOP;
  RETURN jsonb_build_object('moved', v_moved, 'same', v_same);
END; $$;
--> statement-breakpoint
-- Where both have the same thing, the kept row takes the better of the two (`k` the kept row, `m` the other).
CREATE FUNCTION app.merge_fill(p_table text, p_column text, p_keys text[], p_set text, p_keep uuid, p_merge uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  EXECUTE format('UPDATE public.%I k SET %s FROM public.%I m WHERE k.%I = $1 AND m.%I = $2', p_table, p_set, p_table, p_column, p_column)
    || coalesce((SELECT string_agg(format(' AND k.%I IS NOT DISTINCT FROM m.%I', x, x), '') FROM unnest(p_keys) x), '')
  USING p_keep, p_merge;
END; $$;
--> statement-breakpoint
-- Every row a merge of these contacts may touch: the contacts, all rows that hold them, and the rows of their enrolments,
-- conversations, chats and webinar registrations. Without generated columns, so a row can be put back as it is.
CREATE FUNCTION app.merge_rows(p_contacts uuid[]) RETURNS TABLE (tab text, row_key jsonb, data jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record;
BEGIN
  FOR r IN
    WITH own AS (SELECT c.tab, string_agg(format('t.%I = ANY ($1)', c.col), ' OR ' ORDER BY c.col) AS cond FROM app.contact_columns() c GROUP BY c.tab),
    child AS (
      SELECT x.relname::text AS tab, format('t.%I IN (SELECT t.id FROM public.%I t WHERE %s)', a.attname, o.tab, o.cond) AS cond
      FROM own o
      JOIN pg_catalog.pg_constraint k ON k.contype = 'f' AND k.confrelid = format('public.%I', o.tab)::regclass
      JOIN pg_catalog.pg_class x ON x.oid = k.conrelid
      JOIN LATERAL unnest(k.conkey, k.confkey) AS u(ck, fk) ON true
      JOIN pg_catalog.pg_attribute f ON f.attrelid = k.confrelid AND f.attnum = u.fk AND f.attname = 'id'
      JOIN pg_catalog.pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = u.ck
      WHERE o.tab IN ('course_enrollments', 'conversations', 'webinar_registrations', 'member_threads', 'member_chats'))
    SELECT s.tab, s.cond,
      (SELECT string_agg(format('%L, t.%I', a.attname, a.attname), ', ' ORDER BY a.attnum) FROM pg_catalog.pg_index i JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
       WHERE i.indrelid = format('public.%I', s.tab)::regclass AND i.indisprimary) AS pk,
      (SELECT coalesce(string_agg(format(' - %L', a.attname), ''), '') FROM pg_catalog.pg_attribute a WHERE a.attrelid = format('public.%I', s.tab)::regclass AND a.attgenerated <> '') AS less
    FROM (SELECT 'contacts' AS tab, 't.id = ANY ($1)' AS cond UNION ALL SELECT * FROM own UNION SELECT * FROM child) s
  LOOP
    RETURN QUERY EXECUTE format('SELECT %L::text, jsonb_build_object(%s), to_jsonb(t)%s FROM public.%I t WHERE %s', r.tab, r.pk, r.less, r.tab, r.cond) USING p_contacts;
  END LOOP;
END; $$;
--> statement-breakpoint
-- Keeps a copy of both contacts' rows before a merge (`p_done` false), then how the merge left each one. Rows it didn't change go.
CREATE FUNCTION app.merge_backup(p_log uuid, p_keep uuid, p_merge uuid, p_done boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; l public.contact_merges;
BEGIN
  SELECT * INTO l FROM public.contact_merges WHERE id = p_log;
  IF NOT p_done THEN
    INSERT INTO public.contact_merge_rows (agency_id, sub_account_id, merge_id, table_name, row_key, before)
    SELECT l.agency_id, l.sub_account_id, l.id, x.tab, x.row_key, x.data FROM app.merge_rows(ARRAY[p_keep, p_merge]) x
    WHERE NOT (x.tab = 'contact_merges' AND x.row_key ->> 'id' = p_log::text) ON CONFLICT DO NOTHING;
    RETURN;
  END IF;
  INSERT INTO public.contact_merge_rows (agency_id, sub_account_id, merge_id, table_name, row_key, after)
  SELECT DISTINCT ON (x.tab, x.row_key) l.agency_id, l.sub_account_id, l.id, x.tab, x.row_key, x.data FROM app.merge_rows(ARRAY[p_keep]) x
  WHERE NOT (x.tab = 'contact_merges' AND x.row_key ->> 'id' = p_log::text)
  ON CONFLICT (merge_id, table_name, row_key) DO UPDATE SET after = excluded.after;
  DELETE FROM public.contact_merge_rows b WHERE b.merge_id = p_log AND b.before = b.after;
  -- Rows that stay without a contact (a note of a click, say) aren't the kept one's: read them by their key.
  FOR r IN
    SELECT t.table_name, (SELECT string_agg(format('t.%I = k.%I', a.attname, a.attname), ' AND ') FROM pg_catalog.pg_index i JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
      WHERE i.indrelid = format('public.%I', t.table_name)::regclass AND i.indisprimary) AS pk
    FROM (SELECT DISTINCT b.table_name FROM public.contact_merge_rows b WHERE b.merge_id = p_log AND b.after IS NULL AND b.table_name <> 'contacts') t
  LOOP
    EXECUTE format('UPDATE public.contact_merge_rows b SET after = n.data FROM (SELECT x.id, to_jsonb(t) AS data FROM public.contact_merge_rows x
      CROSS JOIN LATERAL jsonb_populate_record(NULL::public.%I, x.row_key) k JOIN public.%I t ON %s WHERE x.merge_id = $1 AND x.table_name = $2 AND x.after IS NULL) n WHERE b.id = n.id', r.table_name, r.table_name, r.pk)
    USING p_log, r.table_name;
  END LOOP;
  DELETE FROM public.contact_merge_rows b WHERE b.merge_id = p_log AND b.before = b.after;
END; $$;
--> statement-breakpoint
-- Merges contact `p_merge` into `p_keep` and deletes it. Everything linked to it moves; where both have the same course,
-- community, conversation or chat, the two are combined. The kept contact's own details win and its blanks are filled; the
-- other's emails become extra ones that still sign in. Recorded in contact_merges, with both contacts as they were.
-- No one may call this directly: app.merge_contacts checks the person's rights first.
CREATE FUNCTION app.merge_contacts_core(p_keep uuid, p_merge uuid, p_batch text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  k public.contacts;
  m public.contacts;
  v_moved jsonb := '{}'::jsonb;
  v_same jsonb := '{}'::jsonb;
  v_emails jsonb;
  v_hold text;
  v_digits text;
  v_label text;
  v_log uuid;
  r record;
  x jsonb;
  y jsonb;
BEGIN
  PERFORM 1 FROM public.contacts c WHERE c.id IN (p_keep, p_merge) ORDER BY c.id FOR UPDATE;
  SELECT * INTO k FROM public.contacts WHERE id = p_keep;
  SELECT * INTO m FROM public.contacts WHERE id = p_merge;
  IF k.id IS NULL OR m.id IS NULL OR k.sub_account_id <> m.sub_account_id THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF k.id = m.id THEN RAISE EXCEPTION 'pick two different contacts' USING ERRCODE = '22023'; END IF;
  IF k.wa_group_jid IS NOT NULL OR m.wa_group_jid IS NOT NULL THEN RAISE EXCEPTION 'a group is not a person' USING ERRCODE = '22023'; END IF;
  IF k.team_user_id IS NOT NULL AND m.team_user_id IS NOT NULL THEN RAISE EXCEPTION 'two team members' USING ERRCODE = '22023'; END IF;
  PERFORM set_config('app.merging', 'on', true);
  INSERT INTO public.contact_merges (agency_id, sub_account_id, kept_contact_id, merged_id, merged, kept_before, batch, merged_by)
  VALUES (k.agency_id, k.sub_account_id, k.id, m.id, to_jsonb(m) - 'search', to_jsonb(k) - 'search', p_batch, auth.uid()) RETURNING id INTO v_log;
  PERFORM app.merge_backup(v_log, k.id, m.id, false);

  -- A number held back from WhatsApp sign-in stays held, unless the other contact had it and could sign in with it.
  v_digits := app.phone_digits(coalesce(nullif(btrim(k.phone), ''), m.phone));
  IF v_digits IS NOT NULL AND auth.uid() IS NULL THEN
    SELECT CASE WHEN bool_or(NOT h.held AND (h.id = k.id OR h.guarded OR NOT app.contact_protected(k.id))) THEN NULL ELSE v_digits END INTO v_hold
    FROM (SELECT c.id, app.contact_protected(c.id) AS guarded,
            EXISTS (SELECT 1 FROM public.portal_phone_holds p WHERE p.contact_id = c.id AND p.phone_digits = v_digits) AS held
          FROM public.contacts c WHERE c.id IN (k.id, m.id) AND app.phone_digits(c.phone) = v_digits) h;
  END IF;

  -- Live automation runs: one both are in goes on once, for the kept contact.
  FOR r IN SELECT e.id FROM public.workflow_enrollments e WHERE e.contact_id = m.id LOOP
    BEGIN
      UPDATE public.workflow_enrollments SET contact_id = k.id WHERE id = r.id;
    EXCEPTION WHEN unique_violation THEN
      UPDATE public.workflow_enrollments SET status = 'cancelled' WHERE id = r.id;
      UPDATE public.workflow_enrollments SET contact_id = k.id WHERE id = r.id;
    END;
    v_moved := jsonb_set(v_moved, '{workflow_enrollments}', to_jsonb(coalesce((v_moved ->> 'workflow_enrollments')::int, 0) + 1));
  END LOOP;

  -- The same course on both: one enrolment with the progress of the two.
  UPDATE public.course_enrollments a SET status = 'active', source = b.source, paused_subscription_id = NULL
  FROM public.course_enrollments b WHERE b.course_id = a.course_id AND b.contact_id = m.id AND a.contact_id = k.id AND a.status <> 'active' AND b.status = 'active';
  FOR r IN
    SELECT a.id AS keep, b.id AS merge, b.enrolled_at, b.last_seen_at, b.created_at
    FROM public.course_enrollments a JOIN public.course_enrollments b ON b.course_id = a.course_id AND b.contact_id = m.id WHERE a.contact_id = k.id
  LOOP
    UPDATE public.course_enrollments e SET enrolled_at = least(e.enrolled_at, r.enrolled_at), last_seen_at = greatest(e.last_seen_at, r.last_seen_at), created_at = least(e.created_at, r.created_at)
    WHERE e.id = r.keep;
    -- Points for lessons, modules and the course hang on the enrolment: the same one counts once, and they move before the
    -- lessons do (dropping a double lesson would take its module's and course's points back too).
    INSERT INTO public.community_points_ledger (agency_id, sub_account_id, portal_id, contact_id, rule_key, points, source_type, source_id, source_key, day)
    SELECT l.agency_id, l.sub_account_id, l.portal_id, l.contact_id, l.rule_key, -sum(l.points)::int, l.source_type, l.source_id, l.source_key, max(l.day) FILTER (WHERE l.points > 0)
    FROM public.community_points_ledger l
    WHERE l.source_id = r.merge AND l.source_type IN ('lesson', 'module', 'course')
      AND (SELECT coalesce(sum(o.points), 0) FROM public.community_points_ledger o
           WHERE o.source_id = r.keep AND o.source_type = l.source_type AND o.source_key IS NOT DISTINCT FROM l.source_key AND o.portal_id = l.portal_id AND o.rule_key = l.rule_key) > 0
    GROUP BY 1, 2, 3, 4, 5, 7, 8, 9 HAVING sum(l.points) > 0;
    UPDATE public.community_points_ledger SET source_id = r.keep WHERE source_id = r.merge AND source_type IN ('lesson', 'module', 'course');
    PERFORM app.merge_fill('lesson_progress', 'enrollment_id', ARRAY['lesson_id'], 'completed_at = least(k.completed_at, m.completed_at)', r.keep, r.merge);
    PERFORM app.merge_fill('lesson_video_positions', 'enrollment_id', ARRAY['lesson_id'],
      'position_seconds = CASE WHEN m.updated_at > k.updated_at THEN m.position_seconds ELSE k.position_seconds END, duration_seconds = coalesce(k.duration_seconds, m.duration_seconds)', r.keep, r.merge);
    PERFORM app.merge_fill('lesson_watch_stats', 'enrollment_id', ARRAY['lesson_id'],
      'coverage = CASE WHEN m.percent_watched > k.percent_watched THEN m.coverage ELSE k.coverage END, percent_watched = greatest(k.percent_watched, m.percent_watched), seconds_watched = k.seconds_watched + m.seconds_watched, max_position = greatest(k.max_position, m.max_position), last_position = CASE WHEN m.last_watched_at > k.last_watched_at THEN m.last_position ELSE k.last_position END, duration_seconds = coalesce(k.duration_seconds, m.duration_seconds), sessions = k.sessions + m.sessions, first_watched_at = least(k.first_watched_at, m.first_watched_at), last_watched_at = greatest(k.last_watched_at, m.last_watched_at)',
      r.keep, r.merge);
    FOREACH v_label IN ARRAY ARRAY['quiz_attempts', 'assignment_submissions', 'course_certificates', 'module_unlock_notices', 'lesson_video_positions', 'lesson_watch_stats', 'lesson_progress'] LOOP
      y := app.merge_move(v_label, 'enrollment_id', r.keep, r.merge, true);
      IF y -> 'same' <> '[]'::jsonb THEN v_same := jsonb_set(v_same, ARRAY[v_label], coalesce(v_same -> v_label, '[]'::jsonb) || (y -> 'same')); END IF;
      IF (y ->> 'moved')::int > 0 THEN v_moved := jsonb_set(v_moved, ARRAY[v_label], to_jsonb(coalesce((v_moved ->> v_label)::int, 0) + (y ->> 'moved')::int)); END IF;
    END LOOP;
  END LOOP;
  PERFORM app.merge_fill('community_members', 'contact_id', ARRAY['community_id'], 'joined_at = least(k.joined_at, m.joined_at)', k.id, m.id);
  UPDATE public.community_members a SET status = 'active', source = b.source, paused_subscription_id = NULL
  FROM public.community_members b WHERE b.community_id = a.community_id AND b.contact_id = m.id AND a.contact_id = k.id AND a.status <> 'active' AND b.status = 'active';

  -- The same webinar session, page video, event or day on both.
  PERFORM app.merge_fill('webinar_registrations', 'contact_id', ARRAY['webinar_id', 'session_at'],
    'registered_at = least(k.registered_at, m.registered_at), attended_at = least(k.attended_at, m.attended_at), last_seen_at = greatest(k.last_seen_at, m.last_seen_at), offer_clicked_at = least(k.offer_clicked_at, m.offer_clicked_at), watch_seconds = greatest(k.watch_seconds, m.watch_seconds), max_offset_seconds = greatest(k.max_offset_seconds, m.max_offset_seconds), handout_clicked_at = least(k.handout_clicked_at, m.handout_clicked_at), replay_at = least(k.replay_at, m.replay_at), reached_pitch_at = least(k.reached_pitch_at, m.reached_pitch_at), reminders_sent = ARRAY(SELECT DISTINCT unnest(k.reminders_sent || m.reminders_sent))',
    k.id, m.id);
  FOR r IN SELECT a.id AS keep, b.id AS merge FROM public.webinar_registrations a JOIN public.webinar_registrations b ON b.webinar_id = a.webinar_id AND b.session_at = a.session_at AND b.contact_id = m.id WHERE a.contact_id = k.id LOOP
    FOREACH v_label IN ARRAY ARRAY['webinar_live_messages', 'webinar_poll_votes', 'webinar_questions', 'webinar_watch_sessions'] LOOP
      y := app.merge_move(v_label, 'registration_id', r.keep, r.merge, v_label <> 'webinar_live_messages');
      IF y -> 'same' <> '[]'::jsonb THEN v_same := jsonb_set(v_same, ARRAY[v_label], coalesce(v_same -> v_label, '[]'::jsonb) || (y -> 'same')); END IF;
    END LOOP;
  END LOOP;
  PERFORM app.merge_fill('vsl_watch_progress', 'contact_id', ARRAY['page_id'], 'watched_seconds = greatest(k.watched_seconds, m.watched_seconds), position_seconds = greatest(k.position_seconds, m.position_seconds), last_beat_at = greatest(k.last_beat_at, m.last_beat_at), unlocked_at = least(k.unlocked_at, m.unlocked_at)', k.id, m.id);
  PERFORM app.merge_fill('community_event_attendance', 'contact_id', ARRAY['event_id', 'occurs_at'], 'first_seen = least(k.first_seen, m.first_seen), last_seen = greatest(k.last_seen, m.last_seen), seconds = greatest(k.seconds, m.seconds)', k.id, m.id);
  PERFORM app.merge_fill('community_event_replay_watches', 'contact_id', ARRAY['event_id'], 'first_watched_at = least(k.first_watched_at, m.first_watched_at), last_watched_at = greatest(k.last_watched_at, m.last_watched_at), seconds_watched = greatest(k.seconds_watched, m.seconds_watched), completed_at = least(k.completed_at, m.completed_at)', k.id, m.id);
  PERFORM app.merge_fill('portal_visits', 'contact_id', ARRAY['day'], 'first_at = least(k.first_at, m.first_at), last_at = greatest(k.last_at, m.last_at), page_views = k.page_views + m.page_views', k.id, m.id);
  PERFORM app.merge_fill('community_channel_reads', 'contact_id', ARRAY['channel_id'], 'last_read_at = greatest(k.last_read_at, m.last_read_at)', k.id, m.id);
  PERFORM app.merge_fill('community_leaderboard_prefs', 'contact_id', ARRAY['portal_id'], 'hide_name = k.hide_name OR m.hide_name, last_level_seen = greatest(k.last_level_seen, m.last_level_seen)', k.id, m.id);
  PERFORM app.merge_fill('community_app_state', 'contact_id', ARRAY['app_id', 'state_key'], 'value = CASE WHEN m.updated_at > k.updated_at THEN m.value ELSE k.value END, updated_at = greatest(k.updated_at, m.updated_at)', k.id, m.id);
  PERFORM app.merge_fill('member_profiles', 'contact_id', '{}', 'bio = coalesce(k.bio, m.bio), link = coalesce(k.link, m.link), headline = coalesce(k.headline, m.headline), links = coalesce(k.links, m.links), location = coalesce(k.location, m.location), avatar_url = coalesce(k.avatar_url, m.avatar_url), onboarded_at = least(k.onboarded_at, m.onboarded_at), welcomed_at = least(k.welcomed_at, m.welcomed_at), guidelines_accepted_at = least(k.guidelines_accepted_at, m.guidelines_accepted_at), checklist_closed_at = least(k.checklist_closed_at, m.checklist_closed_at), first_live_call_at = least(k.first_live_call_at, m.first_live_call_at), last_active_at = greatest(k.last_active_at, m.last_active_at), notifications_seen_at = greatest(k.notifications_seen_at, m.notifications_seen_at)', k.id, m.id);
  PERFORM app.merge_fill('community_member_streaks', 'contact_id', ARRAY['portal_id', 'kind'], 'current = CASE WHEN m.last_day > k.last_day OR k.last_day IS NULL THEN m.current ELSE k.current END, longest = greatest(k.longest, m.longest), last_day = greatest(k.last_day, m.last_day)', k.id, m.id);

  -- Challenges: the days ticked off hang on the membership, so that one comes first.
  INSERT INTO public.community_challenge_members SELECT (jsonb_populate_record(c, jsonb_build_object('contact_id', k.id))).* FROM public.community_challenge_members c WHERE c.contact_id = m.id ON CONFLICT DO NOTHING;
  PERFORM app.merge_fill('community_challenge_members', 'contact_id', ARRAY['challenge_id'], 'completed_at = least(k.completed_at, m.completed_at), created_at = least(k.created_at, m.created_at)', k.id, m.id);
  y := app.merge_move('community_challenge_checkins', 'contact_id', k.id, m.id, true);
  IF y -> 'same' <> '[]'::jsonb THEN v_same := jsonb_set(v_same, '{community_challenge_checkins}', y -> 'same'); END IF;

  -- One conversation per contact: the other's messages join the kept one's.
  FOR r IN SELECT a.id AS keep, b.id AS merge FROM public.conversations a JOIN public.conversations b ON b.contact_id = m.id WHERE a.contact_id = k.id LOOP
    y := app.merge_move('messages', 'conversation_id', r.keep, r.merge, false);
    v_moved := jsonb_set(v_moved, '{messages}', y -> 'moved');
    PERFORM app.merge_move('team_notifications', 'conversation_id', r.keep, r.merge, true);
    PERFORM app.merge_fill('conversations', 'id', '{}',
      'status = CASE WHEN m.status = ''open'' THEN m.status ELSE k.status END, unread_count = k.unread_count + m.unread_count, last_message_at = greatest(k.last_message_at, m.last_message_at), last_message_preview = CASE WHEN m.last_message_at > k.last_message_at THEN m.last_message_preview ELSE k.last_message_preview END, last_inbound_whatsapp_at = greatest(k.last_inbound_whatsapp_at, m.last_inbound_whatsapp_at), assigned_user_id = coalesce(k.assigned_user_id, m.assigned_user_id), starred = k.starred OR m.starred, whatsapp_qr_channel_id = coalesce(k.whatsapp_qr_channel_id, m.whatsapp_qr_channel_id)',
      r.keep, r.merge);
  END LOOP;

  -- Members' direct messages: one chat per pair.
  FOR r IN SELECT t.id, t.portal_id, CASE WHEN t.contact_a = m.id THEN t.contact_b ELSE t.contact_a END AS other, to_jsonb(t) AS data
           FROM public.member_threads t WHERE t.kind = 'dm' AND m.id IN (t.contact_a, t.contact_b) LOOP
    x := NULL;
    SELECT to_jsonb(t.id) INTO x FROM public.member_threads t WHERE t.kind = 'dm' AND t.portal_id = r.portal_id AND t.contact_a = least(k.id, r.other) AND t.contact_b = greatest(k.id, r.other);
    IF r.other = k.id THEN
      -- The two wrote to each other: kept in the log only.
      SELECT coalesce(jsonb_agg(to_jsonb(g)), '[]'::jsonb) INTO y FROM public.member_thread_messages g WHERE g.thread_id = r.id;
      v_same := jsonb_set(v_same, '{member_threads}', coalesce(v_same -> 'member_threads', '[]'::jsonb) || jsonb_build_array(r.data || jsonb_build_object('messages', y)));
      DELETE FROM public.member_threads WHERE id = r.id;
    ELSIF x IS NULL THEN
      UPDATE public.member_threads SET contact_a = least(k.id, r.other), contact_b = greatest(k.id, r.other) WHERE id = r.id;
    ELSE
      WITH g AS (UPDATE public.member_thread_messages SET thread_id = (x #>> '{}')::uuid WHERE thread_id = r.id)
      UPDATE public.member_message_attachments SET thread_id = (x #>> '{}')::uuid WHERE thread_id = r.id;
      UPDATE public.member_message_reports SET thread_id = (x #>> '{}')::uuid WHERE thread_id = r.id;
      UPDATE public.member_threads t SET last_message_at = greatest(t.last_message_at, (r.data ->> 'last_message_at')::timestamptz) WHERE t.id = (x #>> '{}')::uuid;
      DELETE FROM public.member_threads WHERE id = r.id;
    END IF;
  END LOOP;
  FOR r IN SELECT t.id, CASE WHEN t.contact_a = m.id THEN t.contact_b ELSE t.contact_a END AS other, CASE WHEN t.contact_a = m.id THEN t.a_read_at ELSE t.b_read_at END AS mine,
             CASE WHEN t.contact_a = m.id THEN t.b_read_at ELSE t.a_read_at END AS theirs, to_jsonb(t) AS data
           FROM public.member_chats t WHERE m.id IN (t.contact_a, t.contact_b) LOOP
    x := NULL;
    SELECT to_jsonb(t.id) INTO x FROM public.member_chats t WHERE t.contact_a = least(k.id, r.other) AND t.contact_b = greatest(k.id, r.other) AND t.id <> r.id;
    IF r.other = k.id THEN
      SELECT coalesce(jsonb_agg(to_jsonb(g)), '[]'::jsonb) INTO y FROM public.member_chat_messages g WHERE g.chat_id = r.id;
      v_same := jsonb_set(v_same, '{member_chats}', coalesce(v_same -> 'member_chats', '[]'::jsonb) || jsonb_build_array(r.data || jsonb_build_object('messages', y)));
      DELETE FROM public.member_chats WHERE id = r.id;
    ELSIF x IS NULL THEN
      UPDATE public.member_chats SET contact_a = least(k.id, r.other), contact_b = greatest(k.id, r.other),
        a_read_at = CASE WHEN k.id < r.other THEN r.mine ELSE r.theirs END, b_read_at = CASE WHEN k.id < r.other THEN r.theirs ELSE r.mine END WHERE id = r.id;
    ELSE
      UPDATE public.member_chat_messages SET chat_id = (x #>> '{}')::uuid WHERE chat_id = r.id;
      UPDATE public.member_chats t SET last_message_at = greatest(t.last_message_at, (r.data ->> 'last_message_at')::timestamptz) WHERE t.id = (x #>> '{}')::uuid;
      DELETE FROM public.member_chats WHERE id = r.id;
    END IF;
  END LOOP;

  -- Everything else, table by table: courses and communities first (marks on members check them), points last (removing a
  -- double like or lesson takes its points back).
  FOR r IN
    SELECT c.tab, c.col, c.on_delete FROM app.contact_columns() c
    WHERE c.tab NOT IN ('portal_phone_holds', 'member_chats', 'community_challenge_checkins', 'workflow_enrollments') AND NOT (c.tab = 'member_threads' AND c.col <> 'created_by_contact_id')
    ORDER BY CASE WHEN c.tab IN ('community_members', 'course_enrollments') THEN 0 WHEN c.tab LIKE 'community_points%' THEN 2 ELSE 1 END, c.tab, c.col
  LOOP
    IF r.tab = 'community_points_daily' THEN PERFORM app.merge_fill(r.tab, r.col, ARRAY['portal_id', 'day'], 'points = k.points + m.points', k.id, m.id);
    ELSIF r.tab = 'community_points_totals' THEN PERFORM app.merge_fill(r.tab, r.col, ARRAY['portal_id'], 'points = k.points + m.points', k.id, m.id);
    ELSIF r.tab = 'community_points_grandfather' THEN PERFORM app.merge_fill(r.tab, r.col, ARRAY['portal_id'], 'points = greatest(k.points, m.points), level = greatest(k.level, m.level)', k.id, m.id);
    END IF;
    y := app.merge_move(r.tab, r.col, k.id, m.id, r.on_delete <> 'n');
    v_label := CASE WHEN r.col = 'contact_id' THEN r.tab ELSE r.tab || '.' || r.col END;
    IF (y ->> 'moved')::int > 0 THEN v_moved := jsonb_set(v_moved, ARRAY[v_label], y -> 'moved'); END IF;
    IF y -> 'same' <> '[]'::jsonb THEN v_same := jsonb_set(v_same, ARRAY[v_label], y -> 'same'); END IF;
  END LOOP;

  -- Remove the other contact (frees its email and number), then fill in the kept one's blanks.
  DELETE FROM public.contacts WHERE id = m.id;
  PERFORM set_config('app.team_sync', CASE WHEN m.team_user_id IS NOT NULL THEN 'on' ELSE coalesce(current_setting('app.team_sync', true), '') END, true);
  PERFORM set_config('app.member_block', CASE WHEN m.portal_blocked_at IS NOT NULL THEN 'on' ELSE coalesce(current_setting('app.member_block', true), '') END, true);
  UPDATE public.contacts SET
    first_name = coalesce(nullif(btrim(k.first_name), ''), m.first_name),
    last_name = CASE WHEN nullif(btrim(k.last_name), '') IS NOT NULL OR lower(btrim(k.first_name)) IS DISTINCT FROM lower(btrim(coalesce(m.first_name, k.first_name))) AND nullif(btrim(k.first_name), '') IS NOT NULL THEN k.last_name ELSE m.last_name END,
    email = coalesce(nullif(btrim(k.email), ''), m.email),
    email_status = CASE WHEN nullif(btrim(k.email), '') IS NULL AND m.email IS NOT NULL THEN m.email_status ELSE k.email_status END,
    email_status_at = CASE WHEN nullif(btrim(k.email), '') IS NULL AND m.email IS NOT NULL THEN m.email_status_at ELSE k.email_status_at END,
    phone = coalesce(nullif(btrim(k.phone), ''), m.phone),
    company_id = CASE WHEN nullif(btrim(k.company_name), '') IS NULL THEN m.company_id ELSE k.company_id END,
    company_name = coalesce(nullif(btrim(k.company_name), ''), m.company_name),
    source = coalesce(nullif(btrim(k.source), ''), m.source),
    owner_user_id = coalesce(k.owner_user_id, m.owner_user_id),
    team_user_id = coalesce(k.team_user_id, m.team_user_id),
    lead_score = greatest(k.lead_score, m.lead_score),
    tags = k.tags || coalesce(array(SELECT t FROM unnest(m.tags) t WHERE NOT t = ANY (k.tags)), '{}'::text[]),
    custom_fields = coalesce(k.custom_fields, '{}'::jsonb) || coalesce(m.custom_fields, '{}'::jsonb)
      || coalesce((SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(coalesce(k.custom_fields, '{}'::jsonb)) e WHERE e.value NOT IN ('null'::jsonb, '""'::jsonb, '[]'::jsonb)), '{}'::jsonb),
    dnd_channels = ARRAY(SELECT DISTINCT d FROM unnest(k.dnd_channels || m.dnd_channels) d ORDER BY d),
    unsubscribed_at = least(k.unsubscribed_at, m.unsubscribed_at),
    portal_blocked_at = coalesce(k.portal_blocked_at, m.portal_blocked_at), portal_blocked_by = CASE WHEN k.portal_blocked_at IS NULL THEN m.portal_blocked_by ELSE k.portal_blocked_by END,
    messages_blocked_at = coalesce(k.messages_blocked_at, m.messages_blocked_at), messages_blocked_by = CASE WHEN k.messages_blocked_at IS NULL THEN m.messages_blocked_by ELSE k.messages_blocked_by END,
    created_at = least(k.created_at, m.created_at)
  WHERE id = k.id;
  PERFORM set_config('app.team_sync', 'off', true);
  PERFORM set_config('app.member_block', '', true);

  -- The other email stays theirs: messages go to the primary one, and both sign in.
  IF lower(btrim(m.email)) ~ '^[^@[:space:]]+@[^@[:space:]]+$' AND nullif(btrim(k.email), '') IS NOT NULL AND lower(btrim(m.email)) <> lower(btrim(k.email)) THEN
    INSERT INTO public.contact_emails (agency_id, sub_account_id, contact_id, email, source)
    VALUES (k.agency_id, k.sub_account_id, k.id, lower(btrim(m.email)), 'merge')
    ON CONFLICT (sub_account_id, email) DO UPDATE SET can_sign_in = true WHERE public.contact_emails.contact_id = excluded.contact_id;
  END IF;
  IF auth.uid() IS NULL THEN
    DELETE FROM public.portal_phone_holds WHERE contact_id = k.id;
    INSERT INTO public.portal_phone_holds (contact_id, agency_id, sub_account_id, phone_digits) SELECT k.id, k.agency_id, k.sub_account_id, v_hold WHERE v_hold IS NOT NULL;
  END IF;

  v_label := coalesce(nullif(btrim(concat_ws(' ', m.first_name, m.last_name)), ''), m.email, m.phone, 'a contact');
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body, author_user_id)
  VALUES (k.agency_id, k.sub_account_id, k.id,
    'Merged with ' || v_label || coalesce(' (' || nullif(concat_ws(', ', CASE WHEN m.email IS NOT NULL AND lower(m.email) IS DISTINCT FROM lower(k.email) THEN m.email END, CASE WHEN m.phone IS NOT NULL AND m.phone IS DISTINCT FROM k.phone THEN m.phone END), '') || ')', '') || '.',
    auth.uid());
  UPDATE public.contact_merges SET moved = v_moved, same = v_same WHERE id = v_log;
  PERFORM app.merge_backup(v_log, k.id, m.id, true);
  PERFORM set_config('app.merging', '', true);
  RETURN v_log;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.merge_contacts(p_keep uuid, p_merge uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE k public.contacts; m public.contacts;
BEGIN
  SELECT * INTO k FROM public.contacts WHERE id = p_keep;
  SELECT * INTO m FROM public.contacts WHERE id = p_merge;
  IF k.id IS NULL OR m.id IS NULL OR k.sub_account_id <> m.sub_account_id
    OR NOT app.can(k.sub_account_id, 'contacts.edit') OR NOT app.can(k.sub_account_id, 'contacts.delete')
    OR NOT app.contact_in_scope(k.sub_account_id, k.id) OR NOT app.contact_in_scope(m.sub_account_id, m.id) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  PERFORM app.merge_contacts_core(k.id, m.id, NULL);
  RETURN k.id;
END; $$;
--> statement-breakpoint
-- Takes a merge back from the copies: every row it moved, changed or removed is as before, and the merged contact exists again.
-- What happened since stays with the kept contact. A number belongs to one contact, so the one that comes back has none when the
-- kept one has it (a note says so). Of several merges into one contact, the newest goes first. Sends nothing, starts nothing. Run by hand.
CREATE FUNCTION app.undo_merge(p_merge uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  l public.contact_merges;
  r record;
  b record;
  v_role text := current_setting('session_replication_role');
  v_now jsonb;
  v_new jsonb;
  v_old jsonb;
  c text;
  v_n int;
BEGIN
  SELECT * INTO l FROM public.contact_merges WHERE id = p_merge FOR UPDATE;
  IF l.id IS NULL OR l.undone_at IS NOT NULL OR NOT EXISTS (SELECT 1 FROM public.contact_merge_rows x WHERE x.merge_id = l.id) THEN RAISE EXCEPTION 'nothing to undo' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM public.contact_merges n WHERE n.kept_contact_id = l.kept_contact_id AND n.undone_at IS NULL AND n.created_at > l.created_at) THEN
    RAISE EXCEPTION 'undo the newer merge into this contact first' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.contacts x WHERE x.id = l.kept_contact_id FOR UPDATE;
  -- No triggers: nothing is counted, sent or started again.
  PERFORM set_config('session_replication_role', 'replica', true);
  FOR r IN
    SELECT p.step, t.table_name AS tab,
      (SELECT string_agg(format('t.%I = k.%I', a.attname, a.attname), ' AND ') FROM pg_catalog.pg_index i JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
       WHERE i.indrelid = format('public.%I', t.table_name)::regclass AND i.indisprimary) AS pk,
      (SELECT coalesce(string_agg(format(' - %L', a.attname), ''), '') FROM pg_catalog.pg_attribute a WHERE a.attrelid = format('public.%I', t.table_name)::regclass AND a.attgenerated <> '') AS less,
      (SELECT string_agg(format('%I', a.attname), ', ' ORDER BY a.attnum) FROM pg_catalog.pg_attribute a WHERE a.attrelid = format('public.%I', t.table_name)::regclass AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = '') AS cols,
      (SELECT string_agg(format('%I', a.attname), ', ' ORDER BY a.attnum) FROM pg_catalog.pg_attribute a WHERE a.attrelid = format('public.%I', t.table_name)::regclass AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = '' AND a.attidentity = '') AS sets
    FROM (VALUES ('changed'), ('added'), ('removed')) p(step)
    CROSS JOIN (SELECT DISTINCT x.table_name FROM public.contact_merge_rows x WHERE x.merge_id = l.id) t
    ORDER BY array_position(ARRAY['changed', 'added', 'removed'], p.step), t.table_name
  LOOP
    FOR b IN SELECT x.row_key, x.before, x.after FROM public.contact_merge_rows x WHERE x.merge_id = l.id AND x.table_name = r.tab
      AND CASE r.step WHEN 'changed' THEN x.before IS NOT NULL AND x.after IS NOT NULL WHEN 'added' THEN x.before IS NULL ELSE x.after IS NULL END
    LOOP
      IF r.step = 'removed' THEN
        v_old := b.before;
        IF r.tab = 'contacts' AND EXISTS (SELECT 1 FROM public.contacts x WHERE x.sub_account_id = l.sub_account_id AND x.phone IS NOT NULL AND x.wa_group_jid IS NULL AND app.phone_digits(x.phone) = app.phone_digits(v_old ->> 'phone')) THEN
          v_old := v_old || '{"phone": null}';
        END IF;
        EXECUTE format('INSERT INTO public.%I (%s) OVERRIDING SYSTEM VALUE SELECT %s FROM jsonb_populate_record(NULL::public.%I, $1) ON CONFLICT DO NOTHING', r.tab, r.cols, r.cols, r.tab) USING v_old;
        GET DIAGNOSTICS v_n = ROW_COUNT;
        IF r.tab = 'contacts' AND v_n = 0 THEN RAISE EXCEPTION 'another contact has this email now' USING ERRCODE = '23505', DETAIL = v_old ->> 'email'; END IF;
        CONTINUE;
      END IF;
      EXECUTE format('SELECT to_jsonb(t)%s FROM public.%I t JOIN jsonb_populate_record(NULL::public.%I, $1) k ON %s', r.less, r.tab, r.tab, r.pk) INTO v_now USING b.row_key;
      CONTINUE WHEN v_now IS NULL;
      IF r.step = 'added' AND (v_now = b.after OR r.tab = 'contact_emails') THEN
        EXECUTE format('DELETE FROM public.%I t USING jsonb_populate_record(NULL::public.%I, $1) k WHERE %s', r.tab, r.tab, r.pk) USING b.row_key;
        CONTINUE;
      END IF;
      -- Only what the merge changed goes back. A count that grew since keeps what was added to it.
      v_new := v_now;
      FOR c IN SELECT key FROM jsonb_each(b.after) LOOP
        IF r.step = 'added' THEN
          IF r.tab LIKE 'community_points%' AND c = 'points' THEN v_new := jsonb_set(v_new, ARRAY[c], to_jsonb((v_now ->> c)::numeric - (b.after ->> c)::numeric)); END IF;
        ELSIF b.before -> c IS DISTINCT FROM b.after -> c THEN
          IF v_now -> c IS NOT DISTINCT FROM b.after -> c THEN v_new := jsonb_set(v_new, ARRAY[c], b.before -> c);
          ELSIF jsonb_typeof(b.before -> c) = 'number' AND jsonb_typeof(b.after -> c) = 'number' AND jsonb_typeof(v_now -> c) = 'number' THEN
            v_new := jsonb_set(v_new, ARRAY[c], to_jsonb(greatest(0, (v_now ->> c)::numeric - (b.after ->> c)::numeric + (b.before ->> c)::numeric)));
          END IF;
        END IF;
      END LOOP;
      EXECUTE format('UPDATE public.%I t SET (%s) = (SELECT %s FROM jsonb_populate_record(NULL::public.%I, $2)) FROM jsonb_populate_record(NULL::public.%I, $1) k WHERE %s', r.tab, r.sets, r.sets, r.tab, r.tab, r.pk) USING b.row_key, v_new;
    END LOOP;
  END LOOP;
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
  SELECT x.agency_id, x.sub_account_id, x.id, 'Brought back: the merge into ' || coalesce(nullif(btrim(concat_ws(' ', y.first_name, y.last_name)), ''), y.email, 'another contact') || ' was undone.'
    || CASE WHEN x.phone IS NULL AND l.merged ->> 'phone' IS NOT NULL THEN ' The number ' || coalesce(y.phone, l.merged ->> 'phone') || ' stays with them.' ELSE '' END
  FROM public.contacts x JOIN public.contacts y ON y.id = l.kept_contact_id WHERE x.id = l.merged_id;
  PERFORM set_config('session_replication_role', v_role, true);
  UPDATE public.contact_merges SET undone_at = now() WHERE id = l.id;
  RETURN l.merged_id;
END; $$;
--> statement-breakpoint
-- Which of two contacts a merge should keep: the one the person signs in with, else the one who bought, else the one with more
-- courses, else the older. For the "Merge" button, which the person's own rights were checked for by the page's read.
CREATE FUNCTION app.merge_order(p_contacts uuid[]) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.id FROM public.contacts c CROSS JOIN LATERAL app.contact_standing(c.id) st
  WHERE c.id = ANY (p_contacts[1:50]) AND app.has_module(c.sub_account_id, 'contacts') AND app.contact_in_scope(c.sub_account_id, c.id)
  ORDER BY st.last_in DESC NULLS LAST, st.bought DESC, st.courses DESC, c.created_at, c.id;
$$;
--> statement-breakpoint
-- ── Numbers shared from before the rule ──
-- One row per number with more than one contact, the contact to keep first. Run by hand; no one else may call these.
CREATE FUNCTION app.phone_duplicates(p_sub_account_id uuid, p_skip text[]) RETURNS TABLE (digits text, contact_ids uuid[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT d.digits, array_agg(c.id ORDER BY st.last_in DESC NULLS LAST, st.bought DESC, st.courses DESC, c.created_at, c.id)
  FROM (SELECT app.phone_digits(p.phone) AS digits FROM public.contacts p
        WHERE p.sub_account_id = p_sub_account_id AND p.phone IS NOT NULL AND p.wa_group_jid IS NULL AND app.phone_digits(p.phone) IS NOT NULL
        GROUP BY 1 HAVING count(*) > 1) d
  JOIN public.contacts c ON c.sub_account_id = p_sub_account_id AND c.phone IS NOT NULL AND c.wa_group_jid IS NULL AND app.phone_digits(c.phone) = d.digits
  CROSS JOIN LATERAL app.contact_standing(c.id) st
  WHERE NOT d.digits = ANY (coalesce(p_skip, '{}'))
  GROUP BY d.digits;
$$;
--> statement-breakpoint
-- Merges them, `p_limit` numbers at a time. Stops with nothing changed if a merge would have sent or started anything.
CREATE FUNCTION app.merge_phone_duplicates(p_sub_account_id uuid, p_skip text[], p_batch text, p_limit int) RETURNS TABLE (numbers int, merged int)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE g record; v_numbers int := 0; v_merged int := 0; i int;
BEGIN
  IF coalesce(btrim(p_batch), '') = '' THEN RAISE EXCEPTION 'name the batch' USING ERRCODE = '22023'; END IF;
  -- The account whose contacts stay exactly as they are (the index leaves it out too).
  IF p_sub_account_id = '9616a0ab-dee7-4fc5-ab0a-eb29ac2af6c9' THEN RAISE EXCEPTION 'this account is never merged' USING ERRCODE = '42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('merge_phone_duplicates:' || p_sub_account_id, 0));
  FOR g IN SELECT * FROM app.phone_duplicates(p_sub_account_id, p_skip) d ORDER BY d.digits LIMIT p_limit LOOP
    FOR i IN 2..cardinality(g.contact_ids) LOOP
      PERFORM app.merge_contacts_core(g.contact_ids[1], g.contact_ids[i], p_batch);
      v_merged := v_merged + 1;
    END LOOP;
    v_numbers := v_numbers + 1;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.messages x WHERE x.sub_account_id = p_sub_account_id AND x.created_at = now())
    OR EXISTS (SELECT 1 FROM public.workflow_enrollments x WHERE x.sub_account_id = p_sub_account_id AND x.enrolled_at = now())
    OR EXISTS (SELECT 1 FROM public.workflow_events x WHERE x.sub_account_id = p_sub_account_id AND x.created_at = now())
    OR EXISTS (SELECT 1 FROM public.meta_event_queue x WHERE x.sub_account_id = p_sub_account_id AND x.created_at = now())
    OR EXISTS (SELECT 1 FROM public.team_notifications x WHERE x.sub_account_id = p_sub_account_id AND x.created_at = now()) THEN
    RAISE EXCEPTION 'a merge would have sent or started something';
  END IF;
  RETURN QUERY SELECT v_numbers, v_merged;
END; $$;
--> statement-breakpoint
-- ── Who may call what ──
REVOKE ALL ON FUNCTION app.zone_dial(text), app.phone_e164(text, text), app.contact_standing(uuid), app.contact_protected(uuid), app.contact_by_email(uuid, text, boolean), app.merged_into(uuid), app.contact_owners(uuid, text[], text[]),
  app.contact_identity(), app.contact_email_swap(), app.contact_emails_guard(), app.portal_held_email(uuid, text), app.merge_quiet(), app.contact_columns(),
  app.merge_move(text, text, uuid, uuid, boolean), app.merge_fill(text, text, text[], text, uuid, uuid), app.merge_contacts_core(uuid, uuid, text), app.merge_order(uuid[]),
  app.merge_rows(uuid[]), app.merge_backup(uuid, uuid, uuid, boolean), app.undo_merge(uuid), app.phone_duplicates(uuid, text[]), app.merge_phone_duplicates(uuid, text[], text, int), app.match_contact(uuid, text, text) FROM PUBLIC, anon, authenticated, app_service;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.contact_owners(uuid, text[], text[]), app.merge_order(uuid[]) TO authenticated;
--> statement-breakpoint
-- Indexes and the importer work out the digits as the person.
GRANT EXECUTE ON FUNCTION app.zone_dial(text), app.phone_e164(text, text), app.phone_digits(text) TO authenticated, app_service;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.portal_held_email(uuid, text), app.merged_into(uuid) TO app_service;
