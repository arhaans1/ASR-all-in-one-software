CREATE TABLE "team_whatsapp_sends" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"workflow_id" uuid,
	"enrollment_id" uuid,
	"step_index" integer,
	"user_id" uuid,
	"recipient" text NOT NULL,
	"phone" text NOT NULL,
	"channel" text NOT NULL,
	"messaging_channel_id" uuid,
	"template" text,
	"status" text NOT NULL,
	"provider_message_id" text,
	"error" text,
	"last_inbound_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_whatsapp_sends_channel_check" CHECK ("team_whatsapp_sends"."channel" in ('whatsapp', 'whatsapp_qr')),
	CONSTRAINT "team_whatsapp_sends_status_check" CHECK ("team_whatsapp_sends"."status" in ('sent', 'delivered', 'read', 'failed', 'skipped')),
	CONSTRAINT "team_whatsapp_sends_phone_check" CHECK ("team_whatsapp_sends"."phone" ~ '^\+[0-9]{6,15}$')
);
--> statement-breakpoint
ALTER TABLE "team_whatsapp_sends" ADD CONSTRAINT "team_whatsapp_sends_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_whatsapp_sends" ADD CONSTRAINT "team_whatsapp_sends_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "team_whatsapp_sends_provider_unique" ON "team_whatsapp_sends" USING btree ("channel","provider_message_id");--> statement-breakpoint
CREATE INDEX "team_whatsapp_sends_phone_idx" ON "team_whatsapp_sends" USING btree ("sub_account_id","phone","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "team_whatsapp_sends_user_idx" ON "team_whatsapp_sends" USING btree ("user_id");--> statement-breakpoint

-- "Notify team" on WhatsApp (docs/AUTOMATIONS.md "Notify team on WhatsApp"): messages to the account's own team. They are
-- never contacts, conversations or messages; only this log of what was sent. Phone numbers: admins only.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.team_whatsapp_sends FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.team_whatsapp_sends FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.team_whatsapp_sends ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY team_whatsapp_sends_select ON public.team_whatsapp_sends FOR SELECT TO authenticated USING (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
REVOKE ALL ON public.team_whatsapp_sends FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT ON public.team_whatsapp_sends TO authenticated;
--> statement-breakpoint

-- One message to one person, as it went (or why it didn't). Only for a run of this enrollment's own account; a channel of
-- another account is not kept.
CREATE FUNCTION app.workflow_team_whatsapp_record(p_id uuid, p_send jsonb) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; v_id uuid;
BEGIN
  SELECT en.agency_id, en.sub_account_id, en.workflow_id INTO e FROM public.workflow_enrollments en WHERE en.id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO public.team_whatsapp_sends (agency_id, sub_account_id, workflow_id, enrollment_id, step_index, user_id, recipient, phone,
    channel, messaging_channel_id, template, status, provider_message_id, error)
  VALUES (e.agency_id, e.sub_account_id, e.workflow_id, p_id, (p_send ->> 'step_index')::int,
    (SELECT p.id FROM public.profiles p WHERE p.id = nullif(p_send ->> 'user_id', '')::uuid),
    left(coalesce(nullif(p_send ->> 'recipient', ''), 'Team member'), 200), p_send ->> 'phone', p_send ->> 'channel',
    (SELECT c.id FROM public.messaging_channels c WHERE c.id = nullif(p_send ->> 'channel_id', '')::uuid AND c.sub_account_id = e.sub_account_id),
    nullif(left(p_send ->> 'template', 512), ''), p_send ->> 'status', nullif(left(p_send ->> 'provider_id', 300), ''), nullif(left(p_send ->> 'error', 500), ''))
  ON CONFLICT (channel, provider_message_id) DO NOTHING
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint

-- When this phone last wrote to the account's official WhatsApp number (null: never): their 24-hour window. Teammates
-- are found by the team messages sent to them; one who is also a contact by their conversation.
CREATE FUNCTION app.team_whatsapp_last_inbound(p_sub_account_id uuid, p_phone text) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT greatest(
    (SELECT max(s.last_inbound_at) FROM public.team_whatsapp_sends s WHERE s.sub_account_id = p_sub_account_id AND s.phone = p_phone AND s.channel = 'whatsapp'),
    (SELECT max(v.last_inbound_whatsapp_at) FROM public.contacts c JOIN public.conversations v ON v.contact_id = c.id
     WHERE c.sub_account_id = p_sub_account_id AND c.phone IS NOT NULL AND app.phone_key(c.phone) = app.phone_key(p_phone)));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_team_whatsapp_record(uuid, jsonb), app.team_whatsapp_last_inbound(uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_team_whatsapp_record(uuid, jsonb), app.team_whatsapp_last_inbound(uuid, text) TO app_service;
--> statement-breakpoint

-- Delivery updates (the WhatsApp webhook and the QR worker) also reach team messages. One that fails later (WhatsApp often
-- says so only by webhook) adds a line with the reason to the run's log. Messages: the same update as in 0030.
CREATE OR REPLACE FUNCTION app.update_message_status(p_channel text, p_provider_message_id text, p_status text, p_error text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record;
BEGIN
  UPDATE public.messages SET status = p_status, error = coalesce(left(p_error, 500), error)
  WHERE channel = p_channel AND provider_message_id = p_provider_message_id AND direction = 'outbound'
    AND p_status IN ('sent', 'delivered', 'read', 'failed')
    AND (CASE p_status WHEN 'sent' THEN 1 WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 ELSE 4 END)
      > (CASE status WHEN 'queued' THEN 0 WHEN 'sent' THEN 1 WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 ELSE 4 END);
  IF FOUND OR p_channel NOT IN ('whatsapp', 'whatsapp_qr') THEN RETURN; END IF;

  UPDATE public.team_whatsapp_sends t SET status = p_status, error = coalesce(left(p_error, 500), t.error)
  WHERE t.channel = p_channel AND t.provider_message_id = p_provider_message_id
    AND p_status IN ('delivered', 'read', 'failed')
    AND (CASE p_status WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 ELSE 4 END)
      > (CASE t.status WHEN 'sent' THEN 1 WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 ELSE 4 END)
  RETURNING t.enrollment_id, t.step_index, t.recipient, t.error INTO s;
  IF FOUND AND p_status = 'failed' THEN
    INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, step_index, kind, detail)
    SELECT e.agency_id, e.sub_account_id, e.workflow_id, e.id, e.contact_id, s.step_index, 'send_failed',
      left('Notify team: WhatsApp to ' || s.recipient || ' wasn''t delivered: ' || coalesce(s.error, 'WhatsApp gave no reason'), 1000)
    FROM public.workflow_enrollments e WHERE e.id = s.enrollment_id;
  END IF;
END; $$;
--> statement-breakpoint

-- Incoming WhatsApp: a teammate answering a team notification isn't a lead. When the number isn't a contact and got a team
-- message on this channel in the last 30 days, only the time is kept (it opens their 24-hour window): no contact, no
-- conversation, no message. Same body as 1498 otherwise; CREATE OR REPLACE keeps the grants (app_service only).
CREATE OR REPLACE FUNCTION app.record_inbound_message(p_channel_id uuid, p_from text, p_name text, p_body text, p_provider_message_id text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  ch record;
  v_digits text := regexp_replace(coalesce(p_from, ''), '\D', '', 'g');
  v_contact uuid;
  v_conv uuid;
  v_id uuid;
  v_qr uuid;
  v_owner uuid;
BEGIN
  SELECT * INTO ch FROM public.messaging_channels WHERE id = p_channel_id;
  IF NOT FOUND OR length(v_digits) < 7 THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM public.messages m WHERE m.channel = ch.kind AND m.provider_message_id = p_provider_message_id) THEN RETURN NULL; END IF;

  IF ch.kind = 'whatsapp_qr' THEN
    -- A person (not a group) with this number, however it was saved and whether or not they have an email: 9876543210
    -- is +919876543210. The same digits always give the same phone_key, so this covers both (and uses its index); an
    -- exact match wins.
    SELECT c.id INTO v_contact FROM public.contacts c
    WHERE c.sub_account_id = ch.sub_account_id AND c.wa_group_jid IS NULL AND c.phone IS NOT NULL
      AND app.phone_key(c.phone) = app.phone_key(v_digits)
    ORDER BY (regexp_replace(c.phone, '\D', '', 'g') = v_digits) DESC, c.created_at LIMIT 1;
  ELSE
    SELECT c.id INTO v_contact FROM public.contacts c
    WHERE c.sub_account_id = ch.sub_account_id AND regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') = v_digits
    ORDER BY c.created_at LIMIT 1;
  END IF;
  IF v_contact IS NULL THEN
    -- A teammate answering "Notify team": note when, for the 24-hour window, and stop.
    UPDATE public.team_whatsapp_sends t SET last_inbound_at = now()
    WHERE t.id = (SELECT x.id FROM public.team_whatsapp_sends x
      WHERE x.sub_account_id = ch.sub_account_id AND x.phone = '+' || v_digits AND x.channel = ch.kind AND x.created_at > now() - interval '30 days'
      ORDER BY x.created_at DESC LIMIT 1);
    IF FOUND THEN RETURN NULL; END IF;
    -- Unknown sender: dropped unless the number adds new people (off by default).
    IF ch.kind = 'whatsapp_qr' AND coalesce((ch.settings ->> 'createContacts')::boolean, false) IS NOT TRUE THEN RETURN NULL; END IF;
    v_contact := app.upsert_public_contact(ch.agency_id, ch.sub_account_id,
      jsonb_build_object('phone', '+' || v_digits, 'first_name', split_part(coalesce(p_name, ''), ' ', 1),
        'last_name', nullif(substr(coalesce(p_name, ''), length(split_part(coalesce(p_name, ''), ' ', 1)) + 2), '')),
      '{}', 'WhatsApp');
  END IF;
  -- Blocked (0935): stop before the conversation is touched (channel, assignee); the trigger stays as the backstop.
  IF EXISTS (SELECT 1 FROM public.contacts k WHERE k.id = v_contact AND k.messages_blocked_at IS NOT NULL) THEN RETURN NULL; END IF;

  IF ch.kind = 'whatsapp_qr' THEN
    v_qr := ch.id;
    IF ch.owner_user_id IS NOT NULL AND app.can_host_for(ch.sub_account_id, ch.owner_user_id) THEN v_owner := ch.owner_user_id; END IF;
  END IF;
  INSERT INTO public.conversations (agency_id, sub_account_id, contact_id, whatsapp_qr_channel_id, assigned_user_id)
  VALUES (ch.agency_id, ch.sub_account_id, v_contact, v_qr, v_owner)
  ON CONFLICT (contact_id) DO UPDATE SET
    status = public.conversations.status,
    whatsapp_qr_channel_id = coalesce(excluded.whatsapp_qr_channel_id, public.conversations.whatsapp_qr_channel_id),
    assigned_user_id = coalesce(excluded.assigned_user_id, public.conversations.assigned_user_id)
  RETURNING id INTO v_conv;
  INSERT INTO public.messages (agency_id, sub_account_id, conversation_id, direction, channel, body, status, provider_message_id, messaging_channel_id)
  VALUES (ch.agency_id, ch.sub_account_id, v_conv, 'inbound', ch.kind, left(coalesce(p_body, ''), 10000), 'received', left(p_provider_message_id, 300), ch.id)
  ON CONFLICT (channel, provider_message_id) DO NOTHING
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
--> statement-breakpoint

-- Team members' phone numbers (My profile → phone, user_preferences). A person has one number for the whole app, so
-- someone else may only see and change it when that person works nowhere outside their reach: every place they work in must
-- be one this admin runs. Agency staff need the agency's team rights (a client account's admin never edits them), an owner
-- another owner, and platform staff only change their own.
CREATE FUNCTION app.can_edit_member_phone(p_user_id uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF (SELECT auth.uid()) IS NULL OR p_user_id IS NULL THEN RETURN false; END IF;
  IF p_user_id = (SELECT auth.uid()) THEN RETURN true; END IF;
  IF EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = p_user_id) THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.user_id = p_user_id AND m.status = 'active') THEN RETURN false; END IF;
  RETURN NOT EXISTS (
    SELECT 1 FROM public.memberships m WHERE m.user_id = p_user_id AND m.status = 'active'
      AND NOT coalesce(CASE
        WHEN EXISTS (SELECT 1 FROM public.agency_members am WHERE am.agency_id = m.agency_id AND am.user_id = p_user_id AND am.role = 'owner') THEN app.is_agency_owner(m.agency_id)
        WHEN m.sub_account_id IS NULL OR EXISTS (SELECT 1 FROM public.agency_members am WHERE am.agency_id = m.agency_id AND am.user_id = p_user_id)
          THEN app.is_agency_owner(m.agency_id) OR app.can_agency(m.agency_id, 'team.manage')
        ELSE app.can_manage_sub_account(m.sub_account_id) OR app.is_agency_owner(m.agency_id) OR app.can_agency(m.agency_id, 'team.manage') END, false));
END; $$;
--> statement-breakpoint

-- Who on a client account's team (with agency-wide staff), or on the agency's own team when p_sub_account_id is null, has a
-- phone number. The number itself only where the caller may change it. same_as: the account's own WhatsApp numbers it is the
-- same as (a message from one of those would go from the phone to itself).
CREATE FUNCTION app.team_member_phones(p_agency_id uuid, p_sub_account_id uuid)
RETURNS TABLE (user_id uuid, has_phone boolean, phone text, can_edit boolean, same_as uuid[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_sub_account_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = p_sub_account_id AND s.agency_id = p_agency_id)
      OR NOT coalesce(app.can_manage_sub_account(p_sub_account_id) OR app.has_module(p_sub_account_id, 'automations'), false) THEN RETURN; END IF;
  ELSIF NOT coalesce(app.is_agency_owner(p_agency_id) OR app.can_agency(p_agency_id, 'team.manage'), false) THEN RETURN;
  END IF;
  RETURN QUERY
  SELECT w.uid, w.phone IS NOT NULL, CASE WHEN w.edit THEN w.phone END, w.edit,
    ARRAY(SELECT c.id FROM public.messaging_channels c WHERE c.sub_account_id = p_sub_account_id AND c.kind IN ('whatsapp', 'whatsapp_qr')
      AND app.phone_key(c.address) = app.phone_key(w.phone))
  FROM (
    SELECT x.uid, nullif(btrim(up.prefs ->> 'phone'), '') AS phone, app.can_edit_member_phone(x.uid) AS edit
    FROM (
      SELECT DISTINCT m.user_id AS uid FROM public.memberships m
      WHERE m.agency_id = p_agency_id AND m.status = 'active' AND p_sub_account_id IS NOT NULL AND (m.sub_account_id = p_sub_account_id OR m.sub_account_id IS NULL)
      UNION
      SELECT am.user_id FROM public.agency_members am WHERE am.agency_id = p_agency_id AND p_sub_account_id IS NULL
    ) x LEFT JOIN public.user_preferences up ON up.user_id = x.uid
  ) w;
END; $$;
--> statement-breakpoint

-- Adds, changes or clears ('' or null) a team member's number, in the activity log without the number itself.
CREATE FUNCTION app.set_team_member_phone(p_agency_id uuid, p_sub_account_id uuid, p_user_id uuid, p_phone text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_phone text := btrim(regexp_replace(coalesce(p_phone, ''), '\s+', ' ', 'g'));
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.team_member_phones(p_agency_id, p_sub_account_id) t WHERE t.user_id = p_user_id) THEN
    RAISE EXCEPTION 'That person isn''t on this team.' USING ERRCODE = '22023';
  END IF;
  IF NOT app.can_edit_member_phone(p_user_id) THEN
    RAISE EXCEPTION 'You can''t change this person''s number: they also work outside your team. They can add it themselves on My profile.' USING ERRCODE = '22023';
  END IF;
  IF v_phone <> '' AND (v_phone !~ '^\+?[0-9 ()-]{6,24}$' OR length(regexp_replace(v_phone, '\D', '', 'g')) NOT BETWEEN 6 AND 15) THEN
    RAISE EXCEPTION 'Enter a phone number with its country code, e.g. +91 98765 43210.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.user_preferences (user_id, prefs) VALUES (p_user_id, jsonb_build_object('phone', v_phone))
  ON CONFLICT (user_id) DO UPDATE SET prefs = coalesce(public.user_preferences.prefs, '{}'::jsonb) || jsonb_build_object('phone', v_phone);
  INSERT INTO public.audit_log (agency_id, sub_account_id, actor_user_id, impersonator_user_id, action, entity_type, entity_id, metadata)
  VALUES (p_agency_id, p_sub_account_id, (SELECT auth.uid()), app.impersonator_id(), 'update', 'team_member_phones', p_user_id,
    jsonb_build_object('changed', jsonb_build_array('phone'), 'label', (SELECT coalesce(nullif(btrim(p.full_name), ''), p.email) FROM public.profiles p WHERE p.id = p_user_id)));
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.can_edit_member_phone(uuid), app.team_member_phones(uuid, uuid), app.set_team_member_phone(uuid, uuid, uuid, text) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.can_edit_member_phone(uuid), app.team_member_phones(uuid, uuid), app.set_team_member_phone(uuid, uuid, uuid, text) TO authenticated;
