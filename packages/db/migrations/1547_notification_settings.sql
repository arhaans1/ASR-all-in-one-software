CREATE TABLE "notification_defaults" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"level" text NOT NULL,
	"type" text NOT NULL,
	"push" boolean,
	"email" boolean,
	"in_app" boolean,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_defaults_level_check" CHECK ("notification_defaults"."level" in ('agency', 'account'))
);
--> statement-breakpoint
CREATE TABLE "notification_preferences" (
	"user_id" uuid NOT NULL,
	"type" text NOT NULL,
	"push" boolean,
	"email" boolean,
	"in_app" boolean,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_preferences_user_id_type_pk" PRIMARY KEY("user_id","type")
);
--> statement-breakpoint
CREATE TABLE "notification_types" (
	"key" text PRIMARY KEY NOT NULL,
	"push" boolean DEFAULT true NOT NULL,
	"email" boolean DEFAULT true NOT NULL,
	"in_app" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
ALTER TABLE "team_notifications" DROP CONSTRAINT "team_notifications_kind_check";--> statement-breakpoint
ALTER TABLE "team_notifications" ADD COLUMN "type" text;--> statement-breakpoint
ALTER TABLE "team_notifications" ADD COLUMN "in_app" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_defaults" ADD CONSTRAINT "notification_defaults_type_notification_types_key_fk" FOREIGN KEY ("type") REFERENCES "public"."notification_types"("key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_defaults" ADD CONSTRAINT "notification_defaults_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_type_notification_types_key_fk" FOREIGN KEY ("type") REFERENCES "public"."notification_types"("key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "notification_defaults_key" ON "notification_defaults" USING btree ("sub_account_id","level","type");--> statement-breakpoint
ALTER TABLE "team_notifications" ADD CONSTRAINT "team_notifications_type_notification_types_key_fk" FOREIGN KEY ("type") REFERENCES "public"."notification_types"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Notification settings by type (docs/PUSH.md "Notification settings"). The list comes from
-- packages/core/src/notification-types.ts (packages/core/scripts/notification-types-seed.ts prints it).
INSERT INTO public.notification_types (key, push, email, in_app) VALUES
  ('message_whatsapp', true, false, true),
  ('message_email', true, false, true),
  ('message_social', true, false, true),
  ('message_other', true, false, true),
  ('note_mention', true, true, true),
  ('doc_mention', true, true, true),
  ('doc_comment', true, true, true),
  ('social_approval_requested', true, true, true),
  ('social_approval_decided', true, true, true),
  ('social_post_failed', true, true, true),
  ('assignment_submitted', true, true, true),
  ('community_reward', true, true, true),
  ('whatsapp_qr_unlinked', true, true, true),
  ('intake_submitted', true, false, true),
  ('onboarding_complete', true, true, true)
ON CONFLICT (key) DO UPDATE SET push = excluded.push, email = excluded.email, in_app = excluded.in_app;
--> statement-breakpoint
ALTER TABLE public.notification_types ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.notification_defaults ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.notification_preferences ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.notification_types, public.notification_defaults, public.notification_preferences FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT ON public.notification_types TO authenticated;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.notification_defaults, public.notification_preferences TO authenticated;
--> statement-breakpoint
GRANT SELECT (type, in_app) ON public.team_notifications TO authenticated;
--> statement-breakpoint
CREATE POLICY notification_types_select ON public.notification_types FOR SELECT TO authenticated USING (true);
--> statement-breakpoint
CREATE POLICY notification_preferences_own ON public.notification_preferences FOR ALL TO authenticated
  USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));
--> statement-breakpoint
-- Everyone on the account sees its defaults (their own settings show what they follow). The agency's owners set the
-- agency's; whoever can change the account's settings sets the account's own.
CREATE POLICY notification_defaults_select ON public.notification_defaults FOR SELECT TO authenticated
  USING (app.can_access_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY notification_defaults_insert ON public.notification_defaults FOR INSERT TO authenticated
  WITH CHECK (CASE level WHEN 'agency' THEN app.is_agency_owner(agency_id) ELSE app.can_manage_sub_account(sub_account_id) END);
--> statement-breakpoint
CREATE POLICY notification_defaults_update ON public.notification_defaults FOR UPDATE TO authenticated
  USING (CASE level WHEN 'agency' THEN app.is_agency_owner(agency_id) ELSE app.can_manage_sub_account(sub_account_id) END)
  WITH CHECK (CASE level WHEN 'agency' THEN app.is_agency_owner(agency_id) ELSE app.can_manage_sub_account(sub_account_id) END);
--> statement-breakpoint
CREATE POLICY notification_defaults_delete ON public.notification_defaults FOR DELETE TO authenticated
  USING (CASE level WHEN 'agency' THEN app.is_agency_owner(agency_id) ELSE app.can_manage_sub_account(sub_account_id) END);
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.notification_defaults FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE OR UPDATE ON public.notification_defaults FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.notification_preferences FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
-- How one person gets one type about one account: their own choice, else the account's, else the agency's for that
-- account, else the type's default (resolveChannels in notification-types.ts is the same order).
CREATE FUNCTION app.notification_channels(p_user uuid, p_sub_account uuid, p_type text)
RETURNS TABLE (push boolean, email boolean, in_app boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $$
  SELECT coalesce(p.push, acc.push, ag.push, t.push), coalesce(p.email, acc.email, ag.email, t.email), coalesce(p.in_app, acc.in_app, ag.in_app, t.in_app)
  FROM public.notification_types t
  LEFT JOIN public.notification_preferences p ON p.user_id = p_user AND p.type = t.key
  LEFT JOIN public.notification_defaults acc ON acc.sub_account_id = p_sub_account AND acc.level = 'account' AND acc.type = t.key
  LEFT JOIN public.notification_defaults ag ON ag.sub_account_id = p_sub_account AND ag.level = 'agency' AND ag.type = t.key
  WHERE t.key = p_type;
$$;
--> statement-breakpoint
-- Every alert goes through here, whoever makes it: the settings decide how it's sent. All off: no alert at all.
CREATE FUNCTION app.team_notification_settings() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $$
DECLARE c record;
BEGIN
  NEW.type := coalesce(NEW.type, CASE NEW.kind WHEN 'conversation_message' THEN 'message_other' ELSE NEW.kind END);
  SELECT * INTO c FROM app.notification_channels(NEW.user_id, NEW.sub_account_id, NEW.type);
  IF NOT FOUND THEN RETURN NEW; END IF; -- not a known type: the foreign key refuses it
  IF NOT (c.push OR c.email OR c.in_app) THEN RETURN NULL; END IF;
  NEW.email := c.email;
  NEW.in_app := c.in_app;
  -- Nothing to push: as good as pushed already, so the claims never pick it up.
  IF NOT c.push THEN NEW.pushed_at := coalesce(NEW.pushed_at, now()); END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER notification_settings BEFORE INSERT ON public.team_notifications FOR EACH ROW EXECUTE FUNCTION app.team_notification_settings();
--> statement-breakpoint
-- Contacts' messages: the channel picks the type. An email about a conversation goes once, until the person has read it
-- (then the next message may email again).
CREATE OR REPLACE FUNCTION app.conversation_message_alert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $$
DECLARE
  v_title text;
  v_text text;
  v_type text := CASE WHEN NEW.channel IN ('whatsapp', 'whatsapp_qr') THEN 'message_whatsapp' WHEN NEW.channel = 'email' THEN 'message_email'
    WHEN NEW.channel IN ('facebook', 'instagram') THEN 'message_social' ELSE 'message_other' END;
BEGIN
  -- Old mail brought in by a sync isn't news.
  IF NEW.created_at <= now() - interval '10 minutes' THEN RETURN NULL; END IF;
  SELECT left(coalesce(nullif(trim(concat_ws(' ', ct.first_name, ct.last_name)), ''), ct.email, ct.phone, 'A contact'), 150)
    || CASE NEW.channel WHEN 'whatsapp' THEN ' · WhatsApp' WHEN 'whatsapp_qr' THEN ' · WhatsApp' WHEN 'email' THEN ' · Email' WHEN 'sms' THEN ' · SMS'
         WHEN 'chat' THEN ' · Chat' WHEN 'facebook' THEN ' · Facebook' WHEN 'instagram' THEN ' · Instagram' ELSE '' END
  INTO v_title
  FROM public.conversations cv JOIN public.contacts ct ON ct.id = cv.contact_id WHERE cv.id = NEW.conversation_id;
  v_text := left(coalesce(nullif(trim(regexp_replace(CASE WHEN NEW.channel = 'email' THEN coalesce(nullif(trim(NEW.subject), ''), NEW.body) ELSE NEW.body END, '\s+', ' ', 'g')), ''), 'Sent a file'), 200);
  INSERT INTO public.team_notifications AS n (agency_id, sub_account_id, user_id, kind, type, title, body, link, conversation_id, message_count, email)
  SELECT NEW.agency_id, NEW.sub_account_id, u.id, 'conversation_message', v_type, v_title, v_text,
    '/s/' || NEW.sub_account_id || '/conversations?c=' || NEW.conversation_id, NEW.conversation_id, 1, false
  FROM app.conversation_alert_recipients(NEW.conversation_id) AS u(id)
  ON CONFLICT (conversation_id, user_id) WHERE conversation_id IS NOT NULL DO UPDATE SET
    title = EXCLUDED.title,
    body = CASE WHEN n.read_at IS NULL THEN (n.message_count + 1) || ' new messages. Latest: ' ELSE '' END || EXCLUDED.body,
    message_count = CASE WHEN n.read_at IS NULL THEN n.message_count + 1 ELSE 1 END,
    type = EXCLUDED.type, in_app = EXCLUDED.in_app, email = EXCLUDED.email,
    emailed_at = CASE WHEN n.read_at IS NULL THEN n.emailed_at END,
    read_at = NULL, pushed_at = EXCLUDED.pushed_at, created_at = now();
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'conversation alert failed: %', SQLERRM;
  RETURN NULL;
END; $$;
--> statement-breakpoint
-- Messages are emailed only while unread, and only to someone who still gets this contact's messages.
CREATE OR REPLACE FUNCTION app.team_notifications_email_due(p_limit int)
RETURNS TABLE (id uuid, email text, full_name text, title text, body text, link text, account_name text)
LANGUAGE sql SECURITY DEFINER SET search_path TO ''
AS $$
  WITH claimed AS (
    UPDATE public.team_notifications n SET emailed_at = now()
    WHERE n.id IN (
      SELECT x.id FROM public.team_notifications x
      WHERE x.email AND x.emailed_at IS NULL AND x.created_at > now() - interval '1 day'
      ORDER BY x.created_at
      LIMIT greatest(1, least(coalesce(p_limit, 50), 200))
      FOR UPDATE SKIP LOCKED)
    RETURNING n.*)
  SELECT c.id, p.email, p.full_name, c.title, c.body, c.link, s.name
  FROM claimed c
  JOIN public.profiles p ON p.id = c.user_id
  JOIN public.sub_accounts s ON s.id = c.sub_account_id
  WHERE p.email IS NOT NULL
    AND (c.conversation_id IS NULL OR (c.read_at IS NULL AND c.user_id IN (SELECT app.conversation_alert_recipients(c.conversation_id))));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.notification_channels(uuid, uuid, text), app.team_notification_settings() FROM PUBLIC, anon, authenticated;
