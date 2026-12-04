-- Social planner stage 2 (docs/SOCIAL.md): Facebook and Instagram comments and DMs in Conversations, workflow
-- triggers and steps for them, and insights. Webhooks are recorded by the server (app_service) only; people read the
-- new tables under RLS and reply through Conversations (the server checks Meta's rules before sending).

-- ── New tables: triggers, RLS ─────────────────────────────────────────────────────────────────────────────────
CREATE TRIGGER audit AFTER INSERT OR UPDATE OF contact_id OR DELETE ON public.social_identities FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.social_identities FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OF contact_id, private_reply_message_id OR DELETE ON public.social_comments FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.social_comments FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
ALTER TABLE public.social_identities ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.social_comments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.social_identities, public.social_comments FROM anon, authenticated;
--> statement-breakpoint
-- Read-only for people (the webhook and the sender write them).
GRANT SELECT ON public.social_identities, public.social_comments TO authenticated;
--> statement-breakpoint
CREATE POLICY social_identities_select ON public.social_identities FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'conversations') AND app.contact_in_scope(sub_account_id, contact_id));
--> statement-breakpoint
CREATE POLICY social_comments_select ON public.social_comments FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'conversations') AND app.contact_in_scope(sub_account_id, contact_id));
--> statement-breakpoint

-- The inbox shows which Page or Instagram account a comment or DM came in on: people with Conversations can see the
-- connected accounts too (names and pictures; the token column was never readable).
ALTER POLICY social_accounts_select ON public.social_accounts
  USING (app.has_module(sub_account_id, 'social') OR app.has_module(sub_account_id, 'conversations'));
--> statement-breakpoint
-- New columns people can read (the server writes them).
GRANT SELECT (followers_count, followers_at, webhooks_status, webhooks_error) ON public.social_accounts TO authenticated;
--> statement-breakpoint
GRANT SELECT (insights, insights_at) ON public.social_post_targets TO authenticated;
--> statement-breakpoint
-- Inserts name every column: what only the server sets starts empty when a person inserts.
CREATE FUNCTION app.social_server_columns() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'social_accounts' THEN
    NEW.followers_count := NULL; NEW.followers_at := NULL; NEW.webhooks_status := NULL; NEW.webhooks_error := NULL;
  ELSE
    NEW.insights := NULL; NEW.insights_at := NULL;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.social_server_columns() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER social_server_columns BEFORE INSERT ON public.social_accounts FOR EACH ROW EXECUTE FUNCTION app.social_server_columns();
--> statement-breakpoint
CREATE TRIGGER social_server_columns BEFORE INSERT ON public.social_post_targets FOR EACH ROW EXECUTE FUNCTION app.social_server_columns();
--> statement-breakpoint

-- A uuid from text, or null (ids inside jsonb that may not be well formed).
CREATE FUNCTION app.social_uuid(p text) RETURNS uuid
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN p ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN p::uuid END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.social_uuid(text) FROM public;
--> statement-breakpoint

-- ── Workflow triggers ─────────────────────────────────────────────────────────────────────────────────────────
-- Does a social trigger match this event? p_ctx: { platform, account_id, post_id, kind, text }.
--   platform / accountId: empty = any. postIds: the post (or Instagram media) ids; empty = any post. A Facebook
--   comment's post id is "<page>_<post>", so either form matches.
--   social_comment_keyword: one of `keywords` appears in the comment (case-insensitive).
--   instagram_story: `kind` story_reply / story_mention, empty = either.
CREATE FUNCTION app.social_trigger_ok(p_trigger jsonb, p_ctx jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(p_trigger ->> 'platform', '') IN ('', p_ctx ->> 'platform')
    AND coalesce(p_trigger ->> 'accountId', '') IN ('', p_ctx ->> 'account_id')
    AND (jsonb_typeof(p_trigger -> 'postIds') IS DISTINCT FROM 'array' OR jsonb_array_length(p_trigger -> 'postIds') = 0
      OR (p_ctx ->> 'post_id') IS NOT NULL AND (p_trigger -> 'postIds' ? (p_ctx ->> 'post_id')
        OR p_trigger -> 'postIds' ? split_part(p_ctx ->> 'post_id', '_', 2)))
    AND (p_trigger ->> 'type' IS DISTINCT FROM 'social_comment_keyword' OR EXISTS (
      SELECT 1 FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(p_trigger -> 'keywords') = 'array' THEN p_trigger -> 'keywords' ELSE '[]'::jsonb END) k
      WHERE length(btrim(k)) > 0 AND strpos(lower(coalesce(p_ctx ->> 'text', '')), lower(btrim(k))) > 0))
    AND (p_trigger ->> 'type' IS DISTINCT FROM 'instagram_story' OR coalesce(p_trigger ->> 'kind', '') IN ('', p_ctx ->> 'kind'));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.social_trigger_ok(jsonb, jsonb) FROM public;
--> statement-breakpoint
-- Starts the matching workflows for a social event; the run keeps the event (context.social) for its steps.
CREATE FUNCTION app.enroll_social(p_sub_account_id uuid, p_contact_id uuid, p_type text, p_ctx jsonb) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; n int := 0; v_id uuid;
BEGIN
  FOR r IN
    SELECT w.id, w.agency_id FROM public.workflows w
    WHERE w.sub_account_id = p_sub_account_id AND w.status = 'active' AND w.trigger ->> 'type' = p_type AND app.social_trigger_ok(w.trigger, p_ctx)
  LOOP
    v_id := NULL;
    INSERT INTO public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id, context)
    VALUES (r.agency_id, p_sub_account_id, r.id, p_contact_id, jsonb_build_object('social', p_ctx))
    ON CONFLICT (workflow_id, contact_id) WHERE status = 'active' DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NOT NULL THEN
      INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, kind, detail)
      VALUES (r.agency_id, p_sub_account_id, r.id, v_id, p_contact_id, 'enrolled', p_type);
      n := n + 1;
    END IF;
  END LOOP;
  RETURN n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.enroll_social(uuid, uuid, text, jsonb) FROM public, anon, authenticated;
--> statement-breakpoint
-- A public comment isn't a reply to your messages: only DMs end runs with the "they reply" goal.
CREATE OR REPLACE FUNCTION app.on_inbound_message() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_contact uuid;
BEGIN
  IF NEW.direction = 'inbound' THEN
    IF NEW.channel IN ('facebook', 'instagram') AND NEW.social ->> 'kind' = 'comment' THEN RETURN NULL; END IF;
    SELECT contact_id INTO v_contact FROM public.conversations WHERE id = NEW.conversation_id;
    IF v_contact IS NOT NULL THEN
      PERFORM app.exit_workflows(NEW.sub_account_id, v_contact, 'replied', NULL);
      IF NEW.channel IN ('email', 'whatsapp', 'whatsapp_qr') THEN
        PERFORM app.enroll_contact(NEW.sub_account_id, v_contact, 'customer_replied', CASE WHEN NEW.channel = 'email' THEN 'email' ELSE 'whatsapp' END, NULL);
      END IF;
    END IF;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_inbound_message() FROM public, anon, authenticated;
--> statement-breakpoint

-- ── Webhooks (server) ─────────────────────────────────────────────────────────────────────────────────────────
-- The connected accounts a webhook entry belongs to (a Page id for "page", an Instagram id for "instagram"); the
-- same Page may be connected in more than one client account. Returns the sealed Page token (for name look-ups).
CREATE FUNCTION app.social_route(p_platform text, p_external_id text)
RETURNS TABLE (account_id uuid, agency_id uuid, sub_account_id uuid, platform text, external_id text, page_id text, encrypted_token text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.id, a.agency_id, a.sub_account_id, a.platform, a.external_id, a.page_id, a.encrypted_token
  FROM public.social_accounts a
  JOIN public.sub_accounts s ON s.id = a.sub_account_id AND s.status = 'active'
  WHERE a.platform = p_platform AND a.external_id = p_external_id
  ORDER BY a.created_at
  LIMIT 20;
$$;
--> statement-breakpoint
-- The name we already have for this person (null: new, so the webhook looks it up on Meta first).
CREATE FUNCTION app.social_identity_name(p_account_id uuid, p_user_id text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(nullif(i.name, ''), '@' || nullif(i.username, ''), '') FROM public.social_identities i
  WHERE i.account_id = p_account_id AND i.external_user_id = p_user_id;
$$;
--> statement-breakpoint
-- Records one comment, DM, story reply or story mention (p: kind, user_id, name, username, text, mid (DMs) or
-- comment_id, post_id, parent_id (comments), permalink, media_url, at). Finds the person (or creates the contact),
-- opens the thread, stores the message once (repeat deliveries are ignored) and starts the matching workflows.
-- Our own comments and messages (the Page or Instagram account itself) are skipped.
CREATE FUNCTION app.social_record_inbound(p_account_id uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  a public.social_accounts;
  v_ident public.social_identities;
  v_kind text := p ->> 'kind';
  v_user text := p ->> 'user_id';
  v_name text := left(nullif(btrim(p ->> 'name'), ''), 200);
  v_username text := left(nullif(btrim(ltrim(coalesce(p ->> 'username', ''), '@')), ''), 100);
  v_text text := left(coalesce(p ->> 'text', ''), 10000);
  v_ref text := CASE WHEN p ->> 'kind' = 'comment' THEN p ->> 'comment_id' ELSE p ->> 'mid' END;
  v_post text := nullif(p ->> 'post_id', '');
  v_parent text := nullif(p ->> 'parent_id', '');
  v_permalink text := CASE WHEN p ->> 'permalink' ~ '^https://' THEN left(p ->> 'permalink', 2000) END;
  v_media text := CASE WHEN p ->> 'media_url' ~ '^https://' THEN left(p ->> 'media_url', 1500) END;
  v_at timestamptz;
  v_label text;
  v_contact uuid;
  v_conv uuid;
  v_msg uuid;
  v_comment uuid;
  v_ctx jsonb;
  v_body text;
BEGIN
  IF v_kind NOT IN ('comment', 'dm', 'story_reply', 'story_mention') THEN RAISE EXCEPTION 'unknown kind %', v_kind USING ERRCODE = '22023'; END IF;
  SELECT * INTO a FROM public.social_accounts WHERE id = p_account_id;
  IF NOT FOUND OR v_user IS NULL OR v_user !~ '^[0-9]{1,40}$' OR v_ref IS NULL OR v_ref !~ '^[A-Za-z0-9_.:=+/-]{1,250}$' THEN RETURN NULL; END IF;
  IF v_user IN (a.external_id, a.page_id) THEN RETURN NULL; END IF;
  IF v_kind = 'comment' AND (v_ref !~ '^[0-9_]{1,100}$' OR (v_post IS NOT NULL AND v_post !~ '^[0-9_]{1,100}$') OR (v_parent IS NOT NULL AND v_parent !~ '^[0-9_]{1,100}$')) THEN RETURN NULL; END IF;
  BEGIN
    v_at := least(coalesce((p ->> 'at')::timestamptz, now()), now());
  EXCEPTION WHEN others THEN v_at := now();
  END;
  -- Already recorded (Meta retries webhooks)?
  IF EXISTS (SELECT 1 FROM public.messages m WHERE m.channel = a.platform AND m.provider_message_id = a.id::text || ':' || v_ref) THEN
    RETURN jsonb_build_object('duplicate', true);
  END IF;

  SELECT * INTO v_ident FROM public.social_identities WHERE account_id = a.id AND external_user_id = v_user;
  IF NOT FOUND THEN
    v_label := coalesce(v_name, '@' || v_username, CASE a.platform WHEN 'facebook' THEN 'Facebook user' ELSE 'Instagram user' END);
    v_contact := app.upsert_public_contact(a.agency_id, a.sub_account_id,
      jsonb_build_object('first_name', split_part(v_label, ' ', 1), 'last_name', nullif(substr(v_label, length(split_part(v_label, ' ', 1)) + 2), '')),
      '{}', CASE a.platform WHEN 'facebook' THEN 'Facebook' ELSE 'Instagram' END);
    INSERT INTO public.social_identities (agency_id, sub_account_id, account_id, external_user_id, contact_id, name, username)
    VALUES (a.agency_id, a.sub_account_id, a.id, v_user, v_contact, v_name, v_username)
    ON CONFLICT (account_id, external_user_id) DO UPDATE SET name = coalesce(excluded.name, public.social_identities.name)
    RETURNING * INTO v_ident;
  END IF;
  v_contact := v_ident.contact_id;
  UPDATE public.social_identities SET
    name = coalesce(v_name, name),
    username = coalesce(v_username, username),
    last_inbound_dm_at = CASE WHEN v_kind <> 'comment' THEN greatest(coalesce(last_inbound_dm_at, v_at), v_at) ELSE last_inbound_dm_at END
  WHERE id = v_ident.id;

  IF v_kind = 'comment' THEN
    INSERT INTO public.social_comments (agency_id, sub_account_id, account_id, identity_id, contact_id, external_id, post_external_id, parent_external_id, body, permalink, commented_at)
    VALUES (a.agency_id, a.sub_account_id, a.id, v_ident.id, v_contact, v_ref, v_post, v_parent, v_text, v_permalink, v_at)
    ON CONFLICT (account_id, external_id) DO NOTHING
    RETURNING id INTO v_comment;
    IF v_comment IS NULL THEN RETURN jsonb_build_object('duplicate', true); END IF;
  END IF;

  INSERT INTO public.conversations (agency_id, sub_account_id, contact_id)
  VALUES (a.agency_id, a.sub_account_id, v_contact)
  ON CONFLICT (contact_id) DO UPDATE SET status = public.conversations.status
  RETURNING id INTO v_conv;
  v_body := CASE
    WHEN v_text <> '' THEN v_text
    WHEN v_kind = 'story_mention' THEN '(mentioned you in their story)'
    WHEN v_kind = 'story_reply' THEN '(replied to your story)'
    WHEN v_media IS NOT NULL THEN '(sent an attachment)'
    ELSE '(no text)' END;
  INSERT INTO public.messages (agency_id, sub_account_id, conversation_id, direction, channel, body, status, provider_message_id, social, created_at)
  VALUES (a.agency_id, a.sub_account_id, v_conv, 'inbound', a.platform, v_body, 'received', left(a.id::text || ':' || v_ref, 300),
    jsonb_strip_nulls(jsonb_build_object('kind', v_kind, 'accountId', a.id, 'commentId', v_comment, 'postExternalId', v_post, 'permalink', v_permalink, 'mediaUrl', v_media)),
    now())
  ON CONFLICT (channel, provider_message_id) DO NOTHING
  RETURNING id INTO v_msg;
  IF v_msg IS NULL THEN RETURN jsonb_build_object('duplicate', true); END IF;
  IF v_comment IS NOT NULL THEN UPDATE public.social_comments SET message_id = v_msg WHERE id = v_comment; END IF;

  v_ctx := jsonb_strip_nulls(jsonb_build_object('platform', a.platform, 'account_id', a.id, 'identity_id', v_ident.id, 'comment_id', v_comment,
    'post_id', v_post, 'kind', v_kind, 'text', left(v_text, 500)));
  IF v_kind = 'comment' THEN
    PERFORM app.enroll_social(a.sub_account_id, v_contact, 'social_comment', v_ctx);
    PERFORM app.enroll_social(a.sub_account_id, v_contact, 'social_comment_keyword', v_ctx);
  ELSIF v_kind = 'dm' THEN
    PERFORM app.enroll_social(a.sub_account_id, v_contact, 'social_dm', v_ctx);
  ELSE
    PERFORM app.enroll_social(a.sub_account_id, v_contact, 'instagram_story', v_ctx);
  END IF;
  RETURN jsonb_strip_nulls(jsonb_build_object('message_id', v_msg, 'contact_id', v_contact, 'conversation_id', v_conv, 'comment_id', v_comment, 'identity_id', v_ident.id));
END; $$;
--> statement-breakpoint

-- ── Sending (server): replies, private replies and DMs ───────────────────────────────────────────────────────
-- What a queued Facebook / Instagram message needs to go out, after Meta's rules are checked here:
--   comment_reply: the comment is this contact's, on this account;
--   private_reply: also within 7 days of the comment, and only once per comment (claimed for this message);
--   dm: the contact messaged this account within the last 24 hours (no cold DMs).
-- Also leases the message for 2 minutes so the retry pass doesn't send it at the same time.
-- Returns { ok, kind, platform, page_id, account_external_id, token, comment_external_id, recipient_id, tries, body } or { error }.
CREATE FUNCTION app.social_send_context(p_message_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  m public.messages;
  a public.social_accounts;
  c public.social_comments;
  v_contact uuid;
  v_kind text;
  v_recipient text;
BEGIN
  SELECT * INTO m FROM public.messages WHERE id = p_message_id FOR UPDATE;
  IF NOT FOUND OR m.direction <> 'outbound' OR m.channel NOT IN ('facebook', 'instagram') OR m.status <> 'queued' THEN
    RETURN jsonb_build_object('error', 'Nothing to send.', 'final', false, 'gone', true);
  END IF;
  v_kind := m.social ->> 'kind';
  SELECT contact_id INTO v_contact FROM public.conversations WHERE id = m.conversation_id;
  SELECT * INTO a FROM public.social_accounts WHERE id = app.social_uuid(m.social ->> 'accountId') AND sub_account_id = m.sub_account_id AND platform = m.channel;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'That Facebook / Instagram account isn''t connected any more.', 'final', true); END IF;
  IF a.status <> 'connected' THEN RETURN jsonb_build_object('error', 'Reconnect this account in Social planner → Accounts.', 'final', true); END IF;
  IF v_kind IN ('comment_reply', 'private_reply') THEN
    SELECT * INTO c FROM public.social_comments
    WHERE id = app.social_uuid(m.social ->> 'commentId') AND sub_account_id = m.sub_account_id AND account_id = a.id AND contact_id = v_contact;
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'That comment isn''t in this conversation.', 'final', true); END IF;
    IF v_kind = 'private_reply' THEN
      IF c.commented_at < now() - interval '7 days' THEN
        RETURN jsonb_build_object('error', 'Private replies can only be sent within 7 days of the comment.', 'final', true);
      END IF;
      IF c.private_reply_message_id IS NOT NULL AND c.private_reply_message_id <> m.id THEN
        RETURN jsonb_build_object('error', 'A private reply was already sent for this comment (Meta allows one).', 'final', true);
      END IF;
      UPDATE public.social_comments SET private_reply_message_id = m.id WHERE id = c.id;
    END IF;
  ELSIF v_kind = 'dm' THEN
    SELECT i.external_user_id INTO v_recipient FROM public.social_identities i
    WHERE i.account_id = a.id AND i.contact_id = v_contact AND i.last_inbound_dm_at > now() - interval '24 hours'
    ORDER BY i.last_inbound_dm_at DESC LIMIT 1;
    IF v_recipient IS NULL THEN
      RETURN jsonb_build_object('error', 'Messages can only be sent within 24 hours of the person''s last message to you.', 'final', true);
    END IF;
  ELSE
    RETURN jsonb_build_object('error', 'Unknown message kind.', 'final', true);
  END IF;
  UPDATE public.messages SET social = social || jsonb_build_object('nextAt', now() + interval '2 minutes') WHERE id = m.id;
  RETURN jsonb_strip_nulls(jsonb_build_object('ok', true, 'kind', v_kind, 'platform', a.platform, 'page_id', a.page_id, 'account_external_id', a.external_id,
    'token', a.encrypted_token, 'comment_external_id', c.external_id, 'recipient_id', v_recipient, 'tries', coalesce((m.social ->> 'tries')::int, 0), 'body', m.body));
END; $$;
--> statement-breakpoint
-- The outcome of a send: sent (p_provider_id; a private reply also links the person's Messenger / Instagram id from
-- p_recipient_id to the contact, so their answer lands in the same thread), retry (Meta was busy or rate-limited: the
-- every-minute pass tries again after p_delay_seconds, up to 4 tries) or failed. p_account_error: the token stopped working.
CREATE FUNCTION app.social_send_result(p_message_id uuid, p_outcome text, p_provider_id text, p_recipient_id text, p_error text, p_delay_seconds int, p_account_error boolean)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  m public.messages;
  v_tries int;
  v_outcome text := p_outcome;
  v_contact uuid;
  a public.social_accounts;
BEGIN
  IF p_outcome NOT IN ('sent', 'retry', 'failed') THEN RAISE EXCEPTION 'unknown outcome %', p_outcome USING ERRCODE = '22023'; END IF;
  SELECT * INTO m FROM public.messages WHERE id = p_message_id AND direction = 'outbound' AND channel IN ('facebook', 'instagram') FOR UPDATE;
  IF NOT FOUND OR m.status <> 'queued' THEN RETURN NULL; END IF;
  v_tries := coalesce((m.social ->> 'tries')::int, 0) + 1;
  IF v_outcome = 'retry' AND v_tries >= 4 THEN v_outcome := 'failed'; END IF;
  SELECT * INTO a FROM public.social_accounts WHERE id = app.social_uuid(m.social ->> 'accountId') AND sub_account_id = m.sub_account_id;
  IF v_outcome = 'sent' THEN
    UPDATE public.messages SET status = 'sent', error = NULL,
      provider_message_id = CASE WHEN p_provider_id ~ '^[A-Za-z0-9_.:=+/-]{1,250}$' THEN left(a.id::text || ':' || p_provider_id, 300) ELSE provider_message_id END,
      social = (social - 'nextAt') || jsonb_build_object('tries', v_tries)
    WHERE id = m.id;
    IF m.social ->> 'kind' = 'comment_reply' THEN
      UPDATE public.social_comments SET replied_at = now() WHERE id = app.social_uuid(m.social ->> 'commentId');
    ELSIF m.social ->> 'kind' = 'private_reply' THEN
      UPDATE public.social_comments SET private_replied_at = now(), private_reply_message_id = m.id WHERE id = app.social_uuid(m.social ->> 'commentId');
      IF p_recipient_id ~ '^[0-9]{1,40}$' AND a.id IS NOT NULL THEN
        SELECT contact_id INTO v_contact FROM public.conversations WHERE id = m.conversation_id;
        INSERT INTO public.social_identities (agency_id, sub_account_id, account_id, external_user_id, contact_id)
        VALUES (m.agency_id, m.sub_account_id, a.id, p_recipient_id, v_contact)
        ON CONFLICT (account_id, external_user_id) DO NOTHING;
      END IF;
    END IF;
    IF a.id IS NOT NULL AND a.status <> 'connected' THEN UPDATE public.social_accounts SET status = 'connected', last_error = NULL WHERE id = a.id; END IF;
  ELSIF v_outcome = 'retry' THEN
    UPDATE public.messages SET error = left(p_error, 500),
      social = social || jsonb_build_object('tries', v_tries, 'nextAt', now() + make_interval(secs => greatest(30, least(coalesce(p_delay_seconds, 60), 3600))))
    WHERE id = m.id;
  ELSE
    UPDATE public.messages SET status = 'failed', error = left(coalesce(p_error, 'Couldn''t send.'), 500), social = (social - 'nextAt') || jsonb_build_object('tries', v_tries)
    WHERE id = m.id;
    -- A private reply that didn't go out can be tried again.
    UPDATE public.social_comments SET private_reply_message_id = NULL WHERE private_reply_message_id = m.id AND private_replied_at IS NULL;
  END IF;
  IF p_account_error AND a.id IS NOT NULL THEN
    UPDATE public.social_accounts SET status = 'error', last_error = left(coalesce(p_error, 'Reconnect this account.'), 500) WHERE id = a.id;
  END IF;
  RETURN v_outcome;
END; $$;
--> statement-breakpoint
-- The every-minute pass: queued Facebook / Instagram messages whose retry time has come (new ones get 2 minutes for the
-- request that queued them). Messages still queued after a day are given up.
CREATE FUNCTION app.social_outbox_due(p_limit int) RETURNS SETOF uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.messages SET status = 'failed', error = coalesce(error, 'Couldn''t send within a day.')
  WHERE status = 'queued' AND direction = 'outbound' AND channel IN ('facebook', 'instagram') AND created_at < now() - interval '1 day';
  UPDATE public.social_comments c SET private_reply_message_id = NULL
  FROM public.messages m WHERE m.id = c.private_reply_message_id AND m.status = 'failed' AND c.private_replied_at IS NULL;
  RETURN QUERY
  WITH due AS (
    SELECT m.id FROM public.messages m
    WHERE m.status = 'queued' AND m.direction = 'outbound' AND m.channel IN ('facebook', 'instagram')
      AND coalesce((m.social ->> 'nextAt')::timestamptz, m.created_at + interval '2 minutes') <= now()
    ORDER BY m.created_at
    LIMIT greatest(1, least(coalesce(p_limit, 20), 100))
    FOR UPDATE SKIP LOCKED)
  SELECT due.id FROM due;
END; $$;
--> statement-breakpoint

-- ── Workflow steps (server) ───────────────────────────────────────────────────────────────────────────────────
-- Queues a reply to the comment that started the run (comment_reply / private_reply), or a DM (dm) to the contact on
-- the account that started the run, else the account they messaged most recently. Meta's rules are checked here
-- (and again when sending). Returns { message_id, channel } or { skip: reason }.
CREATE FUNCTION app.workflow_social_queue(p_enrollment_id uuid, p_kind text, p_body text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e public.workflow_enrollments;
  c public.social_comments;
  i public.social_identities;
  a public.social_accounts;
  v_ctx jsonb;
  v_conv uuid;
  v_msg uuid;
BEGIN
  IF p_kind NOT IN ('comment_reply', 'private_reply', 'dm') THEN RAISE EXCEPTION 'unknown kind %', p_kind USING ERRCODE = '22023'; END IF;
  IF coalesce(btrim(p_body), '') = '' THEN RETURN jsonb_build_object('skip', 'the message is empty'); END IF;
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_enrollment_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('skip', 'run not found'); END IF;
  v_ctx := e.context -> 'social';
  IF p_kind IN ('comment_reply', 'private_reply') THEN
    SELECT * INTO c FROM public.social_comments WHERE id = app.social_uuid(v_ctx ->> 'comment_id') AND sub_account_id = e.sub_account_id AND contact_id = e.contact_id;
    IF NOT FOUND THEN RETURN jsonb_build_object('skip', 'no Facebook or Instagram comment started this run'); END IF;
    IF p_kind = 'private_reply' THEN
      IF c.commented_at < now() - interval '7 days' THEN RETURN jsonb_build_object('skip', 'the comment is more than 7 days old'); END IF;
      IF c.private_reply_message_id IS NOT NULL THEN RETURN jsonb_build_object('skip', 'a private reply was already sent for this comment'); END IF;
    END IF;
    SELECT * INTO a FROM public.social_accounts WHERE id = c.account_id;
  ELSE
    SELECT * INTO i FROM public.social_identities x
    WHERE x.sub_account_id = e.sub_account_id AND x.contact_id = e.contact_id AND x.last_inbound_dm_at > now() - interval '24 hours'
    ORDER BY (x.account_id::text = coalesce(v_ctx ->> 'account_id', '')) DESC, x.last_inbound_dm_at DESC
    LIMIT 1;
    IF NOT FOUND THEN RETURN jsonb_build_object('skip', 'they haven''t messaged you on Facebook or Instagram in the last 24 hours'); END IF;
    SELECT * INTO a FROM public.social_accounts WHERE id = i.account_id;
  END IF;
  IF a.id IS NULL THEN RETURN jsonb_build_object('skip', 'the account isn''t connected any more'); END IF;
  INSERT INTO public.conversations (agency_id, sub_account_id, contact_id) VALUES (e.agency_id, e.sub_account_id, e.contact_id)
  ON CONFLICT (contact_id) DO UPDATE SET status = public.conversations.status
  RETURNING id INTO v_conv;
  INSERT INTO public.messages (agency_id, sub_account_id, conversation_id, direction, channel, body, status, social)
  VALUES (e.agency_id, e.sub_account_id, v_conv, 'outbound', a.platform, left(p_body, CASE WHEN p_kind = 'comment_reply' THEN 2200 ELSE 1000 END), 'queued',
    jsonb_strip_nulls(jsonb_build_object('kind', p_kind, 'accountId', a.id, 'commentId', c.id)))
  RETURNING id INTO v_msg;
  RETURN jsonb_build_object('message_id', v_msg, 'channel', a.platform);
END; $$;
--> statement-breakpoint

-- ── Connecting: webhook subscriptions ─────────────────────────────────────────────────────────────────────────
-- Sealed Page tokens of these accounts in one client account (the server subscribes them to the app's webhooks).
CREATE FUNCTION app.social_account_tokens(p_sub_account_id uuid, p_ids uuid[])
RETURNS TABLE (account_id uuid, platform text, external_id text, page_id text, encrypted_token text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.id, a.platform, a.external_id, a.page_id, a.encrypted_token FROM public.social_accounts a
  WHERE a.sub_account_id = p_sub_account_id AND (p_ids IS NULL OR a.id = ANY (p_ids));
$$;
--> statement-breakpoint
-- Comments and messages on or off for these Pages (and their Instagram accounts): p_error null = subscribed.
CREATE FUNCTION app.social_webhooks_result(p_sub_account_id uuid, p_page_id text, p_error text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.social_accounts SET webhooks_status = CASE WHEN p_error IS NULL THEN 'on' ELSE 'error' END, webhooks_error = left(p_error, 500)
  WHERE sub_account_id = p_sub_account_id AND page_id = p_page_id;
$$;
--> statement-breakpoint

-- ── Insights (server) ─────────────────────────────────────────────────────────────────────────────────────────
-- Published targets whose numbers are due: the last 90 days, every hour for 2 days, every 6 hours for 2 weeks, then
-- daily. p_post_id ("Refresh" on the post page): that post's targets, at most every 2 minutes. Claiming stamps
-- insights_at, so a failure waits for the next turn instead of retrying at once.
CREATE FUNCTION app.social_insights_due(p_limit int, p_post_id uuid DEFAULT NULL)
RETURNS TABLE (target_id uuid, platform text, post_external_id text, page_id text, encrypted_token text, insights jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT t.id FROM public.social_post_targets t
    JOIN public.social_accounts a ON a.id = t.account_id AND a.status = 'connected'
    JOIN public.sub_accounts s ON s.id = t.sub_account_id AND s.status = 'active'
    WHERE t.status = 'posted' AND t.external_id IS NOT NULL
      AND CASE WHEN p_post_id IS NOT NULL THEN t.post_id = p_post_id AND (t.insights_at IS NULL OR t.insights_at < now() - interval '2 minutes')
        ELSE t.posted_at > now() - interval '90 days' AND (t.insights_at IS NULL OR t.insights_at < now() - CASE
          WHEN t.posted_at > now() - interval '2 days' THEN interval '1 hour'
          WHEN t.posted_at > now() - interval '14 days' THEN interval '6 hours'
          ELSE interval '24 hours' END) END
    ORDER BY t.insights_at NULLS FIRST, t.posted_at DESC
    LIMIT greatest(1, least(coalesce(p_limit, 10), 50))
    FOR UPDATE OF t SKIP LOCKED),
  claimed AS (
    UPDATE public.social_post_targets t SET insights_at = now() FROM due WHERE t.id = due.id RETURNING t.*)
  SELECT c.id, a.platform, c.external_id, a.page_id, a.encrypted_token, c.insights
  FROM claimed c JOIN public.social_accounts a ON a.id = c.account_id;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.social_insights_save(p_target_id uuid, p_insights jsonb, p_account_error boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_account uuid;
BEGIN
  UPDATE public.social_post_targets SET insights = CASE WHEN jsonb_typeof(p_insights) = 'object' AND pg_column_size(p_insights) <= 4000 THEN p_insights ELSE insights END, insights_at = now()
  WHERE id = p_target_id RETURNING account_id INTO v_account;
  IF p_account_error AND v_account IS NOT NULL THEN
    UPDATE public.social_accounts SET status = 'error', last_error = left(coalesce(p_insights ->> 'error', 'Reconnect this account.'), 500) WHERE id = v_account;
  END IF;
END; $$;
--> statement-breakpoint
-- Accounts whose follower count is due (every 6 hours; p_sub_account_id: that client account's, at most every 2 minutes).
CREATE FUNCTION app.social_followers_due(p_limit int, p_sub_account_id uuid DEFAULT NULL)
RETURNS TABLE (account_id uuid, platform text, external_id text, page_id text, encrypted_token text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT a.id FROM public.social_accounts a
    JOIN public.sub_accounts s ON s.id = a.sub_account_id AND s.status = 'active'
    WHERE a.status = 'connected'
      AND CASE WHEN p_sub_account_id IS NOT NULL THEN a.sub_account_id = p_sub_account_id AND (a.followers_at IS NULL OR a.followers_at < now() - interval '2 minutes')
        ELSE a.followers_at IS NULL OR a.followers_at < now() - interval '6 hours' END
    ORDER BY a.followers_at NULLS FIRST
    LIMIT greatest(1, least(coalesce(p_limit, 10), 50))
    FOR UPDATE OF a SKIP LOCKED),
  claimed AS (
    UPDATE public.social_accounts a SET followers_at = now() FROM due WHERE a.id = due.id RETURNING a.*)
  SELECT c.id, c.platform, c.external_id, c.page_id, c.encrypted_token FROM claimed c;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.social_followers_save(p_account_id uuid, p_count int) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.social_accounts SET followers_count = CASE WHEN p_count >= 0 THEN p_count ELSE followers_count END, followers_at = now() WHERE id = p_account_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.social_route(text, text), app.social_identity_name(uuid, text), app.social_record_inbound(uuid, jsonb),
  app.social_send_context(uuid), app.social_send_result(uuid, text, text, text, text, int, boolean), app.social_outbox_due(int),
  app.workflow_social_queue(uuid, text, text), app.social_account_tokens(uuid, uuid[]), app.social_webhooks_result(uuid, text, text),
  app.social_insights_due(int, uuid), app.social_insights_save(uuid, jsonb, boolean), app.social_followers_due(int, uuid), app.social_followers_save(uuid, int)
  FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.social_route(text, text), app.social_identity_name(uuid, text), app.social_record_inbound(uuid, jsonb),
  app.social_send_context(uuid), app.social_send_result(uuid, text, text, text, text, int, boolean), app.social_outbox_due(int),
  app.workflow_social_queue(uuid, text, text), app.social_account_tokens(uuid, uuid[]), app.social_webhooks_result(uuid, text, text),
  app.social_insights_due(int, uuid), app.social_insights_save(uuid, jsonb, boolean), app.social_followers_due(int, uuid), app.social_followers_save(uuid, int)
  TO app_service;
--> statement-breakpoint

-- ── Merging contacts keeps their Facebook / Instagram links ──────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION app.merge_contacts(p_keep uuid, p_merge uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE k public.contacts; m public.contacts; kc uuid; mc uuid; v_label text;
BEGIN
  SELECT * INTO k FROM public.contacts WHERE id = p_keep;
  SELECT * INTO m FROM public.contacts WHERE id = p_merge;
  IF k.id IS NULL OR m.id IS NULL OR k.sub_account_id <> m.sub_account_id
    OR NOT app.can(k.sub_account_id, 'contacts.edit') OR NOT app.can(k.sub_account_id, 'contacts.delete')
    OR NOT app.contact_in_scope(k.sub_account_id, k.id) OR NOT app.contact_in_scope(m.sub_account_id, m.id) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF k.id = m.id THEN
    RAISE EXCEPTION 'pick two different contacts' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.merging', 'on', true);

  -- Plain links.
  UPDATE public.contact_notes SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.contact_tasks SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.opportunities SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.appointments SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.form_submissions SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.orders SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.subscriptions SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.workflow_events SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.meta_event_log SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.meta_event_queue SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.trigger_link_clicks SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.webinar_watch_sessions SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.community_posts SET author_contact_id = k.id WHERE author_contact_id = m.id;
  UPDATE public.community_comments SET author_contact_id = k.id WHERE author_contact_id = m.id;
  UPDATE public.social_identities SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.social_comments SET contact_id = k.id WHERE contact_id = m.id;

  -- Automation runs: a live run of an automation the kept contact is also in is cancelled first.
  UPDATE public.workflow_enrollments e SET status = 'cancelled'
  WHERE e.contact_id = m.id AND e.status = 'active'
    AND EXISTS (SELECT 1 FROM public.workflow_enrollments x WHERE x.workflow_id = e.workflow_id AND x.contact_id = k.id AND x.status = 'active');
  UPDATE public.workflow_enrollments SET contact_id = k.id WHERE contact_id = m.id;

  -- One per contact and thing: move what the kept contact doesn't have; drop the rest.
  UPDATE public.broadcast_recipients r SET contact_id = k.id WHERE r.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.broadcast_recipients x WHERE x.broadcast_id = r.broadcast_id AND x.contact_id = k.id);
  DELETE FROM public.broadcast_recipients WHERE contact_id = m.id;
  UPDATE public.community_likes l SET contact_id = k.id WHERE l.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.community_likes x WHERE x.post_id = l.post_id AND x.contact_id = k.id);
  DELETE FROM public.community_likes WHERE contact_id = m.id;
  UPDATE public.community_members c SET contact_id = k.id WHERE c.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.community_members x WHERE x.community_id = c.community_id AND x.contact_id = k.id);
  DELETE FROM public.community_members WHERE contact_id = m.id;
  UPDATE public.course_enrollments c SET contact_id = k.id WHERE c.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.course_enrollments x WHERE x.course_id = c.course_id AND x.contact_id = k.id);
  DELETE FROM public.course_enrollments WHERE contact_id = m.id;
  UPDATE public.webinar_registrations r SET contact_id = k.id WHERE r.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.webinar_registrations x WHERE x.webinar_id = r.webinar_id AND x.session_at IS NOT DISTINCT FROM r.session_at AND x.contact_id = k.id);
  DELETE FROM public.webinar_registrations WHERE contact_id = m.id;
  UPDATE public.contact_assignees a SET contact_id = k.id WHERE a.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.contact_assignees x WHERE x.user_id = a.user_id AND x.contact_id = k.id);
  UPDATE public.member_profiles SET contact_id = k.id WHERE contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.member_profiles x WHERE x.contact_id = k.id);

  -- Conversations: one per contact. Move the duplicate's, or its messages into the kept contact's.
  SELECT id INTO kc FROM public.conversations WHERE contact_id = k.id;
  SELECT id INTO mc FROM public.conversations WHERE contact_id = m.id;
  IF mc IS NOT NULL AND kc IS NULL THEN
    UPDATE public.conversations SET contact_id = k.id WHERE id = mc;
  ELSIF mc IS NOT NULL THEN
    UPDATE public.messages SET conversation_id = kc WHERE conversation_id = mc;
    UPDATE public.conversations c SET
      unread_count = c.unread_count + d.unread_count,
      last_message_at = greatest(c.last_message_at, d.last_message_at),
      last_message_preview = CASE WHEN d.last_message_at > c.last_message_at OR c.last_message_at IS NULL THEN d.last_message_preview ELSE c.last_message_preview END,
      last_inbound_whatsapp_at = greatest(c.last_inbound_whatsapp_at, d.last_inbound_whatsapp_at),
      assigned_user_id = coalesce(c.assigned_user_id, d.assigned_user_id)
    FROM public.conversations d WHERE c.id = kc AND d.id = mc;
  END IF;

  -- Remove the duplicate (frees its email for the kept contact), then fill in the kept contact.
  DELETE FROM public.contacts WHERE id = m.id;
  UPDATE public.contacts SET
    first_name = coalesce(nullif(btrim(k.first_name), ''), m.first_name),
    last_name = coalesce(nullif(btrim(k.last_name), ''), m.last_name),
    email = coalesce(nullif(btrim(k.email), ''), m.email),
    email_status = CASE WHEN nullif(btrim(k.email), '') IS NULL AND m.email IS NOT NULL THEN m.email_status ELSE k.email_status END,
    email_status_at = CASE WHEN nullif(btrim(k.email), '') IS NULL AND m.email IS NOT NULL THEN m.email_status_at ELSE k.email_status_at END,
    phone = coalesce(nullif(btrim(k.phone), ''), m.phone),
    company_name = coalesce(nullif(btrim(k.company_name), ''), m.company_name),
    source = coalesce(nullif(btrim(k.source), ''), m.source),
    owner_user_id = coalesce(k.owner_user_id, m.owner_user_id),
    tags = k.tags || coalesce(array(SELECT t FROM unnest(m.tags) t WHERE NOT t = ANY (k.tags)), '{}'::text[]),
    custom_fields = coalesce(m.custom_fields, '{}'::jsonb) || coalesce(k.custom_fields, '{}'::jsonb),
    dnd_channels = ARRAY(SELECT DISTINCT x FROM unnest(k.dnd_channels || m.dnd_channels) x ORDER BY x),
    unsubscribed_at = CASE WHEN k.unsubscribed_at IS NULL THEN m.unsubscribed_at WHEN m.unsubscribed_at IS NULL THEN k.unsubscribed_at ELSE least(k.unsubscribed_at, m.unsubscribed_at) END,
    created_at = least(k.created_at, m.created_at)
  WHERE id = k.id;

  v_label := coalesce(nullif(btrim(concat_ws(' ', m.first_name, m.last_name)), ''), m.email, m.phone, 'a contact');
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body, author_user_id)
  VALUES (k.agency_id, k.sub_account_id, k.id,
    'Merged with ' || v_label || coalesce(' (' || nullif(concat_ws(', ', CASE WHEN m.email IS NOT NULL AND m.email IS DISTINCT FROM k.email THEN m.email END, CASE WHEN m.phone IS NOT NULL AND m.phone IS DISTINCT FROM k.phone THEN m.phone END), '') || ')', '') || '.',
    auth.uid());
  PERFORM set_config('app.merging', '', true);
  RETURN k.id;
END; $$;
