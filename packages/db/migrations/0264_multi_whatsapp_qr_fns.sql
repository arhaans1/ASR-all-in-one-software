-- Several WhatsApp (QR) numbers per client account (docs/CONVERSATIONS.md "WhatsApp (QR) numbers"). People link their
-- own number; admins link and unlink anyone's, give a number to a team member and choose the account's one default.
-- A message goes from the first linked number that fits (routing below), and falls back to the default when that
-- number is down or the send fails. Replies land on the contact's one thread, which "sticks" to the number and is
-- assigned to its owner. When a number is unlinked or stays disconnected, its owner and the account's admins get an
-- alert in the app and by email.

-- The account's existing line becomes its default number.
UPDATE public.messaging_channels SET is_default = true WHERE kind = 'whatsapp_qr';
--> statement-breakpoint

-- The number a thread sticks to, and the number a message used, belong to the same account. Removing a number keeps
-- the thread and its messages.
ALTER TABLE public.conversations ADD CONSTRAINT conversations_qr_channel_fk FOREIGN KEY (whatsapp_qr_channel_id, sub_account_id)
  REFERENCES public.messaging_channels (id, sub_account_id) ON DELETE SET NULL (whatsapp_qr_channel_id);
--> statement-breakpoint
ALTER TABLE public.messages ADD CONSTRAINT messages_channel_fk FOREIGN KEY (messaging_channel_id, sub_account_id)
  REFERENCES public.messaging_channels (id, sub_account_id) ON DELETE SET NULL (messaging_channel_id);
--> statement-breakpoint


-- ── Who may add and remove numbers ───────────────────────────────────────────────────────

-- Admins manage every channel (messaging_channels_write). Anyone who may send messages adds and removes their own
-- WhatsApp (QR) number.
CREATE POLICY messaging_channels_own_qr_insert ON public.messaging_channels FOR INSERT TO authenticated
  WITH CHECK (kind = 'whatsapp_qr' AND owner_user_id = auth.uid() AND app.can(sub_account_id, 'conversations.send'));
--> statement-breakpoint
CREATE POLICY messaging_channels_own_qr_delete ON public.messaging_channels FOR DELETE TO authenticated
  USING (kind = 'whatsapp_qr' AND owner_user_id = auth.uid() AND app.can(sub_account_id, 'conversations.send'));
--> statement-breakpoint
GRANT SELECT (owner_user_id, is_default) ON public.messaging_channels TO authenticated;
--> statement-breakpoint

-- Numbers per account (more linked numbers need a bigger WhatsApp server: apps/worker/README.md).
CREATE FUNCTION app.whatsapp_qr_limit() RETURNS int LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT 5 $$;
--> statement-breakpoint

-- WhatsApp (QR) rules: the owner works in the account; the first number is the default; only admins choose the default;
-- at most app.whatsapp_qr_limit() numbers per account.
CREATE FUNCTION app.messaging_channel_qr_rules() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.kind <> 'whatsapp_qr' THEN RETURN NEW; END IF;
  IF NEW.owner_user_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id)
     AND NOT app.can_host_for(NEW.sub_account_id, NEW.owner_user_id) THEN
    RAISE EXCEPTION 'the number''s owner must be on this account''s team' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('whatsapp_qr:' || NEW.sub_account_id::text, 0));
    IF (SELECT count(*) FROM public.messaging_channels q WHERE q.sub_account_id = NEW.sub_account_id AND q.kind = 'whatsapp_qr') >= app.whatsapp_qr_limit() THEN
      RAISE EXCEPTION 'whatsapp_qr_limit' USING ERRCODE = '54000';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.messaging_channels q WHERE q.sub_account_id = NEW.sub_account_id AND q.kind = 'whatsapp_qr' AND q.is_default) THEN
      NEW.is_default := true;
    ELSIF NEW.is_default AND auth.uid() IS NOT NULL AND NOT app.can_manage_sub_account(NEW.sub_account_id) THEN
      NEW.is_default := false;
    END IF;
  ELSIF NEW.is_default IS DISTINCT FROM OLD.is_default AND auth.uid() IS NOT NULL AND NOT app.can_manage_sub_account(NEW.sub_account_id) THEN
    RAISE EXCEPTION 'only admins choose the default number' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.messaging_channel_qr_rules() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER messaging_channel_qr_rules BEFORE INSERT OR UPDATE OF is_default, owner_user_id ON public.messaging_channels
  FOR EACH ROW EXECUTE FUNCTION app.messaging_channel_qr_rules();
--> statement-breakpoint


-- ── Alerts for the team ───────────────────────────────────────────────────────────────────

ALTER TABLE public.team_notifications ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.team_notifications FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE POLICY team_notifications_select ON public.team_notifications FOR SELECT TO authenticated
  USING (user_id = auth.uid() AND app.can_access_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY team_notifications_update ON public.team_notifications FOR UPDATE TO authenticated
  USING (user_id = auth.uid() AND app.can_access_sub_account(sub_account_id))
  WITH CHECK (user_id = auth.uid() AND app.can_access_sub_account(sub_account_id));
--> statement-breakpoint
REVOKE ALL ON public.team_notifications FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT (id, agency_id, sub_account_id, user_id, kind, title, body, link, read_at, created_at), UPDATE (read_at)
  ON public.team_notifications TO authenticated;
--> statement-breakpoint

-- Tells a number's owner and the account's admins (people with settings.edit there) that it was unlinked
-- (p_reason 'removed': unlinked in the app; 'logged_out': unlinked from the phone; 'down': disconnected for a while).
-- The person who did it isn't told. Returns how many were told.
CREATE FUNCTION app.notify_whatsapp_qr(p_sub_account_id uuid, p_owner uuid, p_address text, p_reason text) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  s record;
  v_owner_name text;
  v_what text;
  v_n int;
BEGIN
  SELECT x.id, x.agency_id, x.name INTO s FROM public.sub_accounts x WHERE x.id = p_sub_account_id AND x.status = 'active';
  IF NOT FOUND THEN RETURN 0; END IF;
  SELECT coalesce(nullif(p.full_name, ''), p.email) INTO v_owner_name FROM public.profiles p WHERE p.id = p_owner;
  v_what := CASE WHEN v_owner_name IS NULL THEN 'The shared WhatsApp (QR) number ' ELSE v_owner_name || '''s WhatsApp (QR) number ' END
    || coalesce(nullif(p_address, ''), '') || ' in ' || s.name
    || CASE p_reason WHEN 'removed' THEN ' was unlinked and removed from the app'
                     WHEN 'logged_out' THEN ' was unlinked from the phone'
                     ELSE ' has been disconnected for a while' END;
  INSERT INTO public.team_notifications (agency_id, sub_account_id, user_id, kind, title, body, link)
  SELECT s.agency_id, s.id, u.id, 'whatsapp_qr_unlinked',
    left('WhatsApp number ' || CASE WHEN p_reason = 'down' THEN 'disconnected' ELSE 'unlinked' END
      || CASE WHEN coalesce(p_address, '') ~ '\d' THEN ': ' || p_address ELSE '' END, 200),
    left(v_what || '. Until it''s linked again, its messages go from the account''s default number (when that one is linked). '
      || 'Open Conversations → Channels and scan the QR code to reconnect it.', 2000),
    '/s/' || s.id || '/conversations/channels'
  FROM (
    SELECT p_owner AS id WHERE p_owner IS NOT NULL AND app.can_host_for(s.id, p_owner)
    UNION
    SELECT m.user_id FROM public.memberships m
    WHERE m.agency_id = s.agency_id AND m.status = 'active' AND (m.sub_account_id IS NULL OR m.sub_account_id = s.id)
      AND app.membership_grants(m.id, 'settings.edit')
  ) u
  WHERE u.id IS DISTINCT FROM auth.uid();
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.notify_whatsapp_qr(uuid, uuid, text, text) FROM public, anon, authenticated;
--> statement-breakpoint

-- A number goes: the default passes to another number (a linked one first), and a linked number's owner and the admins
-- are told. Never stops the delete.
CREATE FUNCTION app.on_messaging_channel_qr_removed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF OLD.kind <> 'whatsapp_qr' THEN RETURN NULL; END IF;
  BEGIN
    IF OLD.is_default THEN
      UPDATE public.messaging_channels SET is_default = true
      WHERE id = (SELECT q.id FROM public.messaging_channels q
                  WHERE q.sub_account_id = OLD.sub_account_id AND q.kind = 'whatsapp_qr' AND q.id <> OLD.id
                  ORDER BY (q.settings ->> 'status' = 'connected') DESC, q.created_at LIMIT 1);
    END IF;
    IF coalesce(OLD.settings ->> 'status', '') = 'connected' THEN
      PERFORM app.notify_whatsapp_qr(OLD.sub_account_id, OLD.owner_user_id, OLD.address, 'removed');
    END IF;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'after removing WhatsApp (QR) number %: %', OLD.id, SQLERRM;
  END;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_messaging_channel_qr_removed() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER messaging_channel_qr_removed AFTER DELETE ON public.messaging_channels
  FOR EACH ROW EXECUTE FUNCTION app.on_messaging_channel_qr_removed();
--> statement-breakpoint

-- The worker reports the connection (connecting / qr / connected / disconnected, the phone number, a problem). Now also:
-- one line per phone number in an account; when a linked number drops, downSince is kept; unlinked from the phone
-- (the worker gives the reason) alerts the owner and admins straight away.
CREATE OR REPLACE FUNCTION app.wa_qr_set_state(p_channel_id uuid, p_status text, p_address text, p_error text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  ch record;
  v_status text := p_status;
  v_error text := p_error;
  v_address text;
  v_settings jsonb;
  v_alert boolean := false;
BEGIN
  IF p_status NOT IN ('connecting', 'qr', 'connected', 'disconnected') THEN RETURN; END IF;
  SELECT * INTO ch FROM public.messaging_channels WHERE id = p_channel_id AND kind = 'whatsapp_qr' FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  v_address := coalesce(nullif(p_address, ''), ch.address);
  IF p_status = 'connected' AND EXISTS (
    SELECT 1 FROM public.messaging_channels q
    WHERE q.sub_account_id = ch.sub_account_id AND q.kind = 'whatsapp_qr' AND q.id <> ch.id
      AND regexp_replace(q.address, '\D', '', 'g') = regexp_replace(v_address, '\D', '', 'g') AND v_address ~ '\d'
      AND q.settings ->> 'status' = 'connected') THEN
    v_status := 'disconnected';
    v_error := 'This WhatsApp number is already linked on another line of this account. Remove this line, or unlink the other one first.';
  END IF;
  v_settings := ch.settings || jsonb_build_object('status', v_status, 'statusAt', now());
  IF v_status = 'connected' THEN
    v_settings := (v_settings - 'downSince' - 'alertedAt') || jsonb_build_object('connectedAt', now());
  ELSIF ch.settings ->> 'status' = 'connected' OR ch.settings ? 'downSince' THEN
    v_settings := v_settings || jsonb_build_object('downSince', coalesce(ch.settings -> 'downSince', to_jsonb(now())));
  END IF;
  IF p_status = 'disconnected' AND p_error IS NOT NULL AND v_settings ? 'downSince' AND NOT ch.settings ? 'alertedAt' THEN
    v_settings := v_settings || jsonb_build_object('alertedAt', now());
    v_alert := true;
  END IF;
  UPDATE public.messaging_channels SET settings = v_settings, address = v_address, last_error = v_error WHERE id = ch.id;
  IF v_alert THEN
    BEGIN
      PERFORM app.notify_whatsapp_qr(ch.sub_account_id, ch.owner_user_id, v_address, 'logged_out');
    EXCEPTION WHEN others THEN
      RAISE WARNING 'WhatsApp (QR) alert for % not sent: %', ch.id, SQLERRM;
    END;
  END IF;
END; $$;
--> statement-breakpoint

-- Linked numbers that have been disconnected for p_minutes (the worker keeps retrying) alert their owner and the
-- admins once (every-minute tick). Returns how many people were told.
CREATE FUNCTION app.whatsapp_qr_down_alerts(p_minutes int) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  ch record;
  v_n int := 0;
BEGIN
  FOR ch IN
    SELECT q.id, q.sub_account_id, q.owner_user_id, q.address FROM public.messaging_channels q
    WHERE q.kind = 'whatsapp_qr' AND q.settings ? 'downSince' AND NOT q.settings ? 'alertedAt'
      AND coalesce(q.settings ->> 'status', '') <> 'connected'
      AND (q.settings ->> 'downSince')::timestamptz < now() - make_interval(mins => greatest(coalesce(p_minutes, 15), 5))
    ORDER BY q.id LIMIT 50
    FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.messaging_channels SET settings = settings || jsonb_build_object('alertedAt', now()) WHERE id = ch.id;
    v_n := v_n + app.notify_whatsapp_qr(ch.sub_account_id, ch.owner_user_id, ch.address, 'down');
  END LOOP;
  RETURN v_n;
END; $$;
--> statement-breakpoint

-- Alerts to email (each once, within a day): claimed here, sent by the tick.
CREATE FUNCTION app.team_notifications_email_due(p_limit int)
RETURNS TABLE (id uuid, email text, full_name text, title text, body text, link text, account_name text)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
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
  WHERE p.email IS NOT NULL;
$$;
--> statement-breakpoint


-- ── Routing ───────────────────────────────────────────────────────────────────────────────

-- Which number an outbound WhatsApp (QR) message goes from: the first linked number of
--   1. the number picked for it (p_channel_id, or the one saved on the message: the inbox's picker, a step's "this number");
--   2. the contact owner's (p_owner_first: a step's "contact owner's number");
--   3. p_user_id's (a booking confirmation or reminder: the booked team member);
--   4. the one the conversation sticks to (the contact last wrote to, or was written from);
--   5. the contact owner's;
--   6. the person sending it (sent from the app);
--   7. the account's default.
-- Also returns the default (to fall back on when the send fails) and whether it's linked.
CREATE FUNCTION app.whatsapp_qr_route(p_message_id uuid, p_channel_id uuid, p_user_id uuid, p_owner_first boolean)
RETURNS TABLE (channel_id uuid, default_id uuid, default_linked boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  m record;
  v_default uuid;
  v_linked boolean;
BEGIN
  SELECT x.sub_account_id, x.sent_by, x.messaging_channel_id AS picked, c.whatsapp_qr_channel_id AS sticky, ct.owner_user_id AS contact_owner
  INTO m
  FROM public.messages x
  JOIN public.conversations c ON c.id = x.conversation_id
  LEFT JOIN public.contacts ct ON ct.id = c.contact_id
  WHERE x.id = p_message_id;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT q.id, coalesce(q.settings ->> 'status' = 'connected', false) INTO v_default, v_linked
  FROM public.messaging_channels q WHERE q.sub_account_id = m.sub_account_id AND q.kind = 'whatsapp_qr' AND q.is_default;
  RETURN QUERY
  SELECT (
    SELECT q.id
    FROM (VALUES (1, coalesce(p_channel_id, m.picked), NULL::uuid),
                 (2, NULL::uuid, CASE WHEN p_owner_first THEN m.contact_owner END),
                 (3, NULL::uuid, p_user_id),
                 (4, m.sticky, NULL::uuid),
                 (5, NULL::uuid, m.contact_owner),
                 (6, NULL::uuid, m.sent_by),
                 (7, v_default, NULL::uuid)) AS c(ord, ch, usr)
    JOIN public.messaging_channels q
      ON q.sub_account_id = m.sub_account_id AND q.kind = 'whatsapp_qr' AND q.settings ->> 'status' = 'connected'
     AND (q.id = c.ch OR (c.ch IS NULL AND c.usr IS NOT NULL AND q.owner_user_id = c.usr))
    ORDER BY c.ord
    LIMIT 1), v_default, coalesce(v_linked, false);
END; $$;
--> statement-breakpoint

-- The number a WhatsApp (QR) message went from (or was tried on). A sent message makes the conversation stick to it.
CREATE FUNCTION app.whatsapp_qr_used(p_message_id uuid, p_channel_id uuid, p_sent boolean) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  WITH m AS (
    UPDATE public.messages x SET messaging_channel_id = p_channel_id
    WHERE x.id = p_message_id AND x.channel = 'whatsapp_qr' AND x.direction = 'outbound'
      AND EXISTS (SELECT 1 FROM public.messaging_channels q WHERE q.id = p_channel_id AND q.sub_account_id = x.sub_account_id AND q.kind = 'whatsapp_qr')
    RETURNING x.conversation_id)
  UPDATE public.conversations c SET whatsapp_qr_channel_id = p_channel_id FROM m WHERE c.id = m.conversation_id AND p_sent;
$$;
--> statement-breakpoint

-- A channel by id, or an account's channel of a kind. For WhatsApp (QR): its default number (else a linked one).
CREATE OR REPLACE FUNCTION app.get_messaging_channel(p_channel_id uuid, p_sub_account_id uuid DEFAULT NULL, p_kind text DEFAULT NULL)
RETURNS TABLE (id uuid, agency_id uuid, sub_account_id uuid, kind text, address text, display_name text, settings jsonb, encrypted_secret text, verify_token text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.id, m.agency_id, m.sub_account_id, m.kind, m.address, m.display_name, m.settings, m.encrypted_secret, m.verify_token
  FROM public.messaging_channels m
  WHERE (p_channel_id IS NOT NULL AND m.id = p_channel_id)
     OR (p_channel_id IS NULL AND m.sub_account_id = p_sub_account_id AND m.kind = p_kind)
  ORDER BY m.is_default DESC, (m.settings ->> 'status' = 'connected') DESC NULLS LAST, m.created_at
  LIMIT CASE WHEN p_channel_id IS NULL THEN 1 END;
$$;
--> statement-breakpoint


-- ── Incoming ──────────────────────────────────────────────────────────────────────────────

-- An incoming WhatsApp message: finds the contact by phone digits (or creates one), opens the thread and stores the
-- message once (repeat deliveries are ignored). WhatsApp (QR): the thread sticks to the number it came in on and is
-- assigned to that number's owner (the contact's owner stays as it is).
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

  SELECT c.id INTO v_contact FROM public.contacts c
  WHERE c.sub_account_id = ch.sub_account_id AND regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') = v_digits
  ORDER BY c.created_at LIMIT 1;
  IF v_contact IS NULL THEN
    v_contact := app.upsert_public_contact(ch.agency_id, ch.sub_account_id,
      jsonb_build_object('phone', '+' || v_digits, 'first_name', split_part(coalesce(p_name, ''), ' ', 1),
        'last_name', nullif(substr(coalesce(p_name, ''), length(split_part(coalesce(p_name, ''), ' ', 1)) + 2), '')),
      '{}', 'WhatsApp');
  END IF;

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


-- ── Booking messages go from the booked team member's number ─────────────────────────────

DROP FUNCTION app.appointment_due_reminders(int);
--> statement-breakpoint
CREATE FUNCTION app.appointment_due_reminders(p_limit int)
RETURNS TABLE (appointment_id uuid, agency_id uuid, sub_account_id uuid, contact_id uuid, kind text, email text, phone text, first_name text,
  unsubscribed boolean, calendar_name text, starts_at timestamptz, ends_at timestamptz, timezone text, location text, origin text,
  notifications jsonb, business_name text, plan text, meeting_url text, host_name text, host_user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.id, a.agency_id, a.sub_account_id, a.contact_id, k.kind, ct.email, ct.phone, ct.first_name, ct.unsubscribed_at IS NOT NULL,
    c.name, a.starts_at, a.ends_at, c.timezone, c.location, a.origin, c.notifications, s.name, ag.plan, a.meeting_url,
    (SELECT coalesce(nullif(p.full_name, ''), p.email) FROM public.profiles p
     WHERE p.id = CASE WHEN c.kind = 'round_robin' THEN a.assigned_user_id ELSE c.owner_user_id END),
    CASE WHEN c.kind = 'round_robin' THEN a.assigned_user_id ELSE coalesce(a.assigned_user_id, c.owner_user_id) END
  FROM public.appointments a
  JOIN public.calendars c ON c.id = a.calendar_id
  JOIN public.contacts ct ON ct.id = a.contact_id
  JOIN public.sub_accounts s ON s.id = a.sub_account_id
  JOIN public.agencies ag ON ag.id = a.agency_id
  CROSS JOIN LATERAL (
    SELECT 'confirmation'::text AS kind, NULL::int AS mins WHERE c.notifications -> 'confirmation' IS DISTINCT FROM 'false'::jsonb
    UNION ALL
    SELECT 'r:' || r.m, r.m::int
    FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(c.notifications -> 'reminders') = 'array' THEN c.notifications -> 'reminders' ELSE '[1440, 60]'::jsonb END) r(m)
    WHERE r.m ~ '^[0-9]{1,5}$' AND r.m::int BETWEEN 15 AND 20160
  ) k
  WHERE a.status = 'booked' AND a.starts_at > now()
    AND (c.notifications -> 'email' = 'true'::jsonb OR c.notifications ->> 'whatsapp' IN ('qr', 'api'))
    AND NOT (k.kind = ANY (a.reminders_sent))
    AND CASE WHEN k.mins IS NULL THEN coalesce(a.rescheduled_at, a.created_at) > now() - interval '1 day'
      ELSE now() BETWEEN a.starts_at - make_interval(mins => k.mins) AND a.starts_at - make_interval(mins => k.mins / 4)
        AND coalesce(a.rescheduled_at, a.created_at) < a.starts_at - make_interval(mins => k.mins) END
  ORDER BY a.starts_at
  LIMIT least(greatest(p_limit, 1), 200);
$$;
--> statement-breakpoint


REVOKE ALL ON FUNCTION app.whatsapp_qr_limit(), app.wa_qr_set_state(uuid, text, text, text), app.whatsapp_qr_down_alerts(int),
  app.team_notifications_email_due(int), app.whatsapp_qr_route(uuid, uuid, uuid, boolean), app.whatsapp_qr_used(uuid, uuid, boolean),
  app.appointment_due_reminders(int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.whatsapp_qr_limit() TO authenticated, app_service;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.wa_qr_set_state(uuid, text, text, text), app.whatsapp_qr_down_alerts(int), app.team_notifications_email_due(int),
  app.whatsapp_qr_route(uuid, uuid, uuid, boolean), app.whatsapp_qr_used(uuid, uuid, boolean), app.appointment_due_reminders(int) TO app_service;
