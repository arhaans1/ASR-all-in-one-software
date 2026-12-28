ALTER TABLE "team_notifications" DROP CONSTRAINT "team_notifications_kind_check";--> statement-breakpoint
ALTER TABLE "team_notifications" ADD COLUMN "conversation_id" uuid;--> statement-breakpoint
ALTER TABLE "team_notifications" ADD COLUMN "message_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "team_notifications" ADD CONSTRAINT "team_notifications_conversation_fk" FOREIGN KEY ("conversation_id","sub_account_id") REFERENCES "public"."conversations"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "team_notifications_conversation_key" ON "team_notifications" USING btree ("conversation_id","user_id") WHERE "team_notifications"."conversation_id" is not null;--> statement-breakpoint
ALTER TABLE "team_notifications" ADD CONSTRAINT "team_notifications_conversation_check" CHECK (("team_notifications"."kind" = 'conversation_message') = ("team_notifications"."conversation_id" is not null));--> statement-breakpoint
ALTER TABLE "team_notifications" ADD CONSTRAINT "team_notifications_kind_check" CHECK ("team_notifications"."kind" in ('whatsapp_qr_unlinked', 'social_post_failed', 'social_approval_requested', 'social_approval_decided', 'note_mention', 'doc_mention', 'doc_comment', 'assignment_submitted', 'onboarding_complete', 'intake_submitted', 'community_reward', 'conversation_message'));--> statement-breakpoint

-- Contacts' messages in Conversations alert the right people, in the app and on their devices (docs/PUSH.md "Who gets a
-- contact's messages"). Replaces the "assigned to you" pushes app.push_due worked out itself (1510).

-- Conversation alerts show only while the person can still see the conversation (its own RLS: Conversations, data scope).
ALTER POLICY team_notifications_select ON public.team_notifications
  USING (user_id = auth.uid() AND app.can_access_sub_account(sub_account_id)
    AND (conversation_id IS NULL OR EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = conversation_id)));
--> statement-breakpoint
GRANT SELECT (conversation_id, message_count) ON public.team_notifications TO authenticated;
--> statement-breakpoint

-- Every message would fill the activity log (with its text), so these alerts stay out of it; the others are as before.
DROP TRIGGER audit ON public.team_notifications;
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT ON public.team_notifications FOR EACH ROW
  WHEN (NEW.kind <> 'conversation_message') EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit_delete AFTER DELETE ON public.team_notifications FOR EACH ROW
  WHEN (OLD.kind <> 'conversation_message') EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

-- Who is told about a contact's message, each person once:
--   1. the client account's own owners (role sub_owner on this very account), and
--   2. whoever the lead is assigned to (the conversation's assignee, the contact's owner or another assignee).
-- Both only while they can open Conversations here (the same rules as app.can, which only answers for the signed-in
-- person). An agency's owners and staff get nothing by default: agency-wide access alone is neither 1 nor 2.
CREATE FUNCTION app.conversation_alert_recipients(p_conversation uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT DISTINCT m.user_id
  FROM public.conversations cv
  JOIN public.sub_accounts s ON s.id = cv.sub_account_id AND s.status = 'active' AND s.deleted_at IS NULL
  JOIN public.agencies ag ON ag.id = s.agency_id AND ag.deleted_at IS NULL AND (ag.billing_paused_at IS NULL OR ag.billing_paused_at > now())
  CROSS JOIN LATERAL (SELECT array_append(coalesce(app.contact_users(cv.contact_id), '{}'::uuid[]), cv.assigned_user_id) AS ids) assigned
  JOIN public.memberships m ON m.agency_id = s.agency_id AND m.status = 'active' AND (m.sub_account_id IS NULL OR m.sub_account_id = s.id)
  JOIN public.roles r ON r.id = m.role_id
  WHERE cv.id = p_conversation
    AND (m.user_id = ANY (assigned.ids) OR (m.sub_account_id = s.id AND r.key = 'sub_owner' AND m.data_scope = 'all'))
    -- The client's own people: not while the account is paused, or locked for onboarding.
    AND (m.sub_account_id IS NULL OR (coalesce(s.billing_paused_at > now(), true)
      AND NOT (s.onboarding_lock = 'locked' AND s.kind = 'client' AND s.management = 'managed')))
    AND app.key_features_enabled(s.id, 'conversations.view', 'conversations')
    AND app.membership_grants(m.id, 'conversations.view')
    AND NOT app.client_hidden_from(s.id, m.user_id);
$$;
--> statement-breakpoint

-- Each new inbound message (every channel ends up here; blocked contacts' were already dropped) adds to one alert per
-- person and conversation. An alert that was read starts over. Never stops the message itself from being saved.
CREATE FUNCTION app.conversation_message_alert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_title text;
  v_text text;
BEGIN
  -- Old mail brought in by a sync isn't news.
  IF NEW.created_at <= now() - interval '10 minutes' THEN RETURN NULL; END IF;
  SELECT left(coalesce(nullif(trim(concat_ws(' ', ct.first_name, ct.last_name)), ''), ct.email, ct.phone, 'A contact'), 150)
    || CASE NEW.channel WHEN 'whatsapp' THEN ' · WhatsApp' WHEN 'whatsapp_qr' THEN ' · WhatsApp' WHEN 'email' THEN ' · Email' WHEN 'sms' THEN ' · SMS'
         WHEN 'chat' THEN ' · Chat' WHEN 'facebook' THEN ' · Facebook' WHEN 'instagram' THEN ' · Instagram' ELSE '' END
  INTO v_title
  FROM public.conversations cv JOIN public.contacts ct ON ct.id = cv.contact_id WHERE cv.id = NEW.conversation_id;
  v_text := left(coalesce(nullif(trim(regexp_replace(CASE WHEN NEW.channel = 'email' THEN coalesce(nullif(trim(NEW.subject), ''), NEW.body) ELSE NEW.body END, '\s+', ' ', 'g')), ''), 'Sent a file'), 200);
  INSERT INTO public.team_notifications AS n (agency_id, sub_account_id, user_id, kind, title, body, link, conversation_id, message_count, email)
  SELECT NEW.agency_id, NEW.sub_account_id, u.id, 'conversation_message', v_title, v_text,
    '/s/' || NEW.sub_account_id || '/conversations?c=' || NEW.conversation_id, NEW.conversation_id, 1, false
  FROM app.conversation_alert_recipients(NEW.conversation_id) AS u(id)
  ON CONFLICT (conversation_id, user_id) WHERE conversation_id IS NOT NULL DO UPDATE SET
    title = EXCLUDED.title,
    body = CASE WHEN n.read_at IS NULL THEN (n.message_count + 1) || ' new messages. Latest: ' ELSE '' END || EXCLUDED.body,
    message_count = CASE WHEN n.read_at IS NULL THEN n.message_count + 1 ELSE 1 END,
    read_at = NULL, pushed_at = NULL, created_at = now();
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'conversation alert failed: %', SQLERRM;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER conversation_message_alert AFTER INSERT ON public.messages FOR EACH ROW
  WHEN (NEW.direction = 'inbound') EXECUTE FUNCTION app.conversation_message_alert();
--> statement-breakpoint

-- Opening the conversation (or marking it read, or blocking the contact) clears its alerts. Unread is the team's, not
-- one person's, so it clears everyone's, like the inbox itself.
CREATE FUNCTION app.conversation_alerts_read() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.team_notifications SET read_at = now() WHERE conversation_id = NEW.id AND read_at IS NULL;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER conversation_alerts_read AFTER UPDATE OF unread_count ON public.conversations FOR EACH ROW
  WHEN (OLD.unread_count > 0 AND NEW.unread_count = 0) EXECUTE FUNCTION app.conversation_alerts_read();
--> statement-breakpoint

-- Hands out contacts' messages nobody was pushed yet and marks them sent in the same statement: right after a webhook
-- saved them (the server, in after()), and from every tick through app.push_due. Skips what was read meanwhile and
-- anyone who isn't a recipient any more.
CREATE FUNCTION app.conversation_push_claim(p_limit int)
RETURNS TABLE (kind text, user_id uuid, title text, body text, link text, tag text, subs jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  WITH claimed AS (
    UPDATE public.team_notifications n SET pushed_at = now()
    WHERE n.id IN (
      SELECT x.id FROM public.team_notifications x
      WHERE x.pushed_at IS NULL AND x.kind = 'conversation_message' AND x.created_at > now() - interval '1 hour'
      ORDER BY x.created_at
      LIMIT greatest(1, least(coalesce(p_limit, 100), 500))
      FOR UPDATE SKIP LOCKED)
    RETURNING n.*)
  SELECT 'message'::text, c.user_id, c.title, c.body, c.link, 'conv-' || c.conversation_id, app.push_targets(c.user_id)
  FROM claimed c
  WHERE c.read_at IS NULL AND app.has_push_target(c.user_id)
    AND c.user_id IN (SELECT app.conversation_alert_recipients(c.conversation_id));
END; $$;
--> statement-breakpoint

-- As it was (1510), but contacts' messages come from their alerts above instead of being read from public.messages.
CREATE OR REPLACE FUNCTION app.push_due(p_limit int)
RETURNS TABLE (kind text, user_id uuid, title text, body text, link text, tag text, subs jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_limit int := greatest(1, least(coalesce(p_limit, 100), 500));
BEGIN
  RETURN QUERY
  WITH claimed AS (
    UPDATE public.team_notifications n SET pushed_at = now()
    WHERE n.id IN (
      SELECT x.id FROM public.team_notifications x
      WHERE x.pushed_at IS NULL AND x.kind <> 'conversation_message' AND x.created_at > now() - interval '1 hour'
      ORDER BY x.created_at
      LIMIT v_limit
      FOR UPDATE SKIP LOCKED)
    RETURNING n.*)
  SELECT 'alert'::text, c.user_id, c.title, c.body, c.link, ('alert-' || c.id)::text,
    app.push_targets(c.user_id)
  FROM claimed c
  WHERE app.has_push_target(c.user_id);

  RETURN QUERY SELECT * FROM app.conversation_push_claim(v_limit);

  -- Old alerts nobody will be pushed (no device then) leave the partial index.
  UPDATE public.team_notifications SET pushed_at = now() WHERE pushed_at IS NULL AND created_at <= now() - interval '1 hour';
END; $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.conversation_alert_recipients(uuid), app.conversation_message_alert(), app.conversation_alerts_read(), app.conversation_push_claim(int)
FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.conversation_push_claim(int) TO app_service;
