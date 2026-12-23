CREATE TABLE "comm_hub_webhooks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"owner_user_id" uuid,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"signing_secret" text NOT NULL,
	"secret_last4" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"client_filter_mode" text DEFAULT 'all' NOT NULL,
	"included_sub_account_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"excluded_sub_account_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"chat_types" text[] DEFAULT '{client}'::text[] NOT NULL,
	"skip_own_messages" boolean DEFAULT true NOT NULL,
	"last_delivered_at" timestamp with time zone,
	"last_status_code" integer,
	"last_error" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comm_hub_webhooks_name_check" CHECK (length(btrim("comm_hub_webhooks"."name")) between 1 and 80),
	CONSTRAINT "comm_hub_webhooks_url_check" CHECK ("comm_hub_webhooks"."url" like 'https://%' and length("comm_hub_webhooks"."url") <= 2000),
	CONSTRAINT "comm_hub_webhooks_mode_check" CHECK ("comm_hub_webhooks"."client_filter_mode" in ('all', 'selected')),
	CONSTRAINT "comm_hub_webhooks_types_check" CHECK (cardinality("comm_hub_webhooks"."chat_types") >= 1 and "comm_hub_webhooks"."chat_types" <@ '{client,internal_team,group,dm}'::text[]),
	CONSTRAINT "comm_hub_webhooks_agency_dm_check" CHECK ("comm_hub_webhooks"."owner_user_id" is not null or not ('dm' = any ("comm_hub_webhooks"."chat_types"))),
	CONSTRAINT "comm_hub_webhooks_clients_check" CHECK (cardinality("comm_hub_webhooks"."included_sub_account_ids") <= 500 and cardinality("comm_hub_webhooks"."excluded_sub_account_ids") <= 500)
);
--> statement-breakpoint
CREATE TABLE "comm_webhook_queue" (
	"message_id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "comm_hub_webhooks" ADD CONSTRAINT "comm_hub_webhooks_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_hub_webhooks" ADD CONSTRAINT "comm_hub_webhooks_owner_user_id_profiles_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_hub_webhooks" ADD CONSTRAINT "comm_hub_webhooks_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "comm_hub_webhooks_agency_idx" ON "comm_hub_webhooks" USING btree ("agency_id");--> statement-breakpoint
CREATE INDEX "comm_hub_webhooks_owner_idx" ON "comm_hub_webhooks" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "comm_hub_webhooks_created_by_idx" ON "comm_hub_webhooks" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "comm_webhook_queue_created_idx" ON "comm_webhook_queue" USING btree ("created_at");--> statement-breakpoint

-- Outbound webhooks for new Team Chat / Client Hub messages (docs/COMM-HUB.md "Webhooks"). Rows are read and written as
-- the person (RLS): your own (owner_user_id = you), or the agency's (owner_user_id null) for agency owners. Support
-- staff on a grant get none of them: a webhook would outlive their visit.

-- On the agency's team by a membership of their own: agency-wide, or assigned to some client accounts.
CREATE FUNCTION app.comm_webhook_member(p_agency uuid, p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p_user IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.memberships m JOIN public.roles r ON r.id = m.role_id
    WHERE m.agency_id = p_agency AND m.user_id = p_user AND m.status = 'active' AND (m.sub_account_id IS NULL OR r.level = 'agency'));
$$;
--> statement-breakpoint
-- An agency owner by their own membership.
CREATE FUNCTION app.comm_webhook_owner(p_agency uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT auth.uid() IS NOT NULL AND app.can_agency(p_agency, 'billing.manage');
$$;
--> statement-breakpoint
CREATE FUNCTION app.comm_webhook_can(p_agency uuid, p_owner uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT auth.uid() IS NOT NULL AND CASE WHEN p_owner IS NULL THEN app.comm_webhook_owner(p_agency)
    ELSE p_owner = auth.uid() AND app.comm_webhook_member(p_agency, p_owner) END;
$$;
--> statement-breakpoint

-- Client accounts in the filters must be the agency's (and, for a personal webhook, ones its owner works with). Only
-- newly added ones are checked, so a client that left later doesn't block other changes. Up to 10 webhooks per owner.
CREATE FUNCTION app.comm_webhook_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_known uuid[] := '{}';
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('comm_hub_webhooks:' || NEW.agency_id::text || coalesce(NEW.owner_user_id::text, ''), 0));
    IF (SELECT count(*) FROM public.comm_hub_webhooks w WHERE w.agency_id = NEW.agency_id AND w.owner_user_id IS NOT DISTINCT FROM NEW.owner_user_id) >= 10 THEN
      RAISE EXCEPTION 'up to 10 webhooks each. Delete one you don''t use first' USING ERRCODE = '22023';
    END IF;
  ELSE
    v_known := OLD.included_sub_account_ids || OLD.excluded_sub_account_ids;
  END IF;
  NEW.included_sub_account_ids := ARRAY(SELECT DISTINCT u FROM unnest(NEW.included_sub_account_ids) u WHERE u IS NOT NULL ORDER BY u);
  NEW.excluded_sub_account_ids := ARRAY(SELECT DISTINCT u FROM unnest(NEW.excluded_sub_account_ids) u WHERE u IS NOT NULL ORDER BY u);
  IF EXISTS (
    SELECT 1 FROM unnest(NEW.included_sub_account_ids || NEW.excluded_sub_account_ids) u
    WHERE u <> ALL (v_known) AND (
      NOT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = u AND s.agency_id = NEW.agency_id AND s.deleted_at IS NULL)
      OR (NEW.owner_user_id IS NOT NULL AND NOT app.comm_team_member_on(u, NEW.owner_user_id)))
  ) THEN
    RAISE EXCEPTION 'pick client accounts of this agency that you can open' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER comm_webhook_check BEFORE INSERT OR UPDATE OF included_sub_account_ids, excluded_sub_account_ids ON public.comm_hub_webhooks
  FOR EACH ROW EXECUTE FUNCTION app.comm_webhook_check();
--> statement-breakpoint
-- Changes to the settings only: a delivery's result (last_*) isn't an edit and doesn't belong in the activity log.
CREATE TRIGGER set_updated_at BEFORE UPDATE OF name, url, signing_secret, enabled, client_filter_mode, included_sub_account_ids, excluded_sub_account_ids, chat_types, skip_own_messages
  ON public.comm_hub_webhooks FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE OR UPDATE OF name, url, signing_secret, enabled, client_filter_mode, included_sub_account_ids, excluded_sub_account_ids, chat_types, skip_own_messages
  ON public.comm_hub_webhooks FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

ALTER TABLE public.comm_hub_webhooks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.comm_hub_webhooks FROM anon, authenticated;
--> statement-breakpoint
-- Everything but signing_secret can be read; it can be set, never read back.
GRANT SELECT (id, agency_id, owner_user_id, name, url, secret_last4, enabled, client_filter_mode, included_sub_account_ids, excluded_sub_account_ids, chat_types,
    skip_own_messages, last_delivered_at, last_status_code, last_error, created_by, created_at, updated_at),
  INSERT (agency_id, owner_user_id, name, url, signing_secret, secret_last4, enabled, client_filter_mode, included_sub_account_ids, excluded_sub_account_ids, chat_types, skip_own_messages, created_by),
  UPDATE (name, url, signing_secret, secret_last4, enabled, client_filter_mode, included_sub_account_ids, excluded_sub_account_ids, chat_types, skip_own_messages),
  DELETE ON public.comm_hub_webhooks TO authenticated;
--> statement-breakpoint
CREATE POLICY comm_hub_webhooks_select ON public.comm_hub_webhooks FOR SELECT TO authenticated USING (app.comm_webhook_can(agency_id, owner_user_id));
--> statement-breakpoint
-- Not during "log in as": the webhook would keep sending the person's chats after the visit.
CREATE POLICY comm_hub_webhooks_insert ON public.comm_hub_webhooks FOR INSERT TO authenticated
  WITH CHECK (app.comm_webhook_can(agency_id, owner_user_id) AND created_by = auth.uid() AND app.impersonator_id() IS NULL);
--> statement-breakpoint
CREATE POLICY comm_hub_webhooks_update ON public.comm_hub_webhooks FOR UPDATE TO authenticated
  USING (app.comm_webhook_can(agency_id, owner_user_id) AND app.impersonator_id() IS NULL)
  WITH CHECK (app.comm_webhook_can(agency_id, owner_user_id) AND app.impersonator_id() IS NULL);
--> statement-breakpoint
CREATE POLICY comm_hub_webhooks_delete ON public.comm_hub_webhooks FOR DELETE TO authenticated
  USING (app.comm_webhook_can(agency_id, owner_user_id) AND app.impersonator_id() IS NULL);
--> statement-breakpoint
ALTER TABLE public.comm_webhook_queue ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.comm_webhook_queue FROM public, anon, authenticated;
--> statement-breakpoint

-- Every new message, whoever or whatever posted it, waits here until it's sent (only when the agency has a webhook on).
CREATE FUNCTION app.comm_webhook_enqueue() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.comm_hub_webhooks w WHERE w.agency_id = NEW.agency_id AND w.enabled) THEN
    INSERT INTO public.comm_webhook_queue (message_id) VALUES (NEW.id) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER comm_webhook_enqueue AFTER INSERT ON public.comm_messages FOR EACH ROW WHEN (NEW.kind = 'user') EXECUTE FUNCTION app.comm_webhook_enqueue();
--> statement-breakpoint
CREATE TRIGGER comm_webhook_enqueue AFTER INSERT ON public.team_chat_messages FOR EACH ROW EXECUTE FUNCTION app.comm_webhook_enqueue();
--> statement-breakpoint

-- Whether a webhook may carry a chat. A person's: only chats they read as the agency's team right now. The agency's:
-- client chats, Internal Team, and groups one of its owners is in; never direct messages. p_conversation null = the
-- team's earlier chat about a client (team_chat_messages), which agency-wide members read.
CREATE FUNCTION app.comm_webhook_sees(p_agency uuid, p_owner uuid, p_conversation uuid, p_type text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN p_owner IS NOT NULL AND p_conversation IS NULL THEN EXISTS (
      SELECT 1 FROM public.memberships m WHERE m.agency_id = p_agency AND m.user_id = p_owner AND m.sub_account_id IS NULL AND m.status = 'active')
    WHEN p_owner IS NOT NULL THEN EXISTS (SELECT 1 FROM app.comm_participant_ids(p_conversation) p WHERE p.user_id = p_owner AND p.side = 'agency')
    WHEN p_type IN ('client', 'internal_team') THEN true
    WHEN p_type = 'group' THEN EXISTS (
      SELECT 1 FROM app.comm_participant_ids(p_conversation) p
      JOIN public.memberships m ON m.agency_id = p_agency AND m.user_id = p.user_id AND m.sub_account_id IS NULL AND m.status = 'active'
      WHERE app.membership_grants(m.id, 'billing.manage'))
    ELSE false END;
$$;
--> statement-breakpoint

-- Takes up to p_limit waiting messages (each once) and returns one row per webhook that wants it: every filter runs
-- here, so nothing is sent for a message a webhook leaves out. Messages over an hour old are dropped.
CREATE FUNCTION app.comm_webhooks_claim(p_limit int) RETURNS TABLE (webhook_id uuid, url text, signing_secret text, data jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE v_ids uuid[];
BEGIN
  WITH claimed AS (
    DELETE FROM public.comm_webhook_queue q WHERE q.message_id IN (
      SELECT x.message_id FROM public.comm_webhook_queue x ORDER BY x.created_at
      LIMIT greatest(1, least(coalesce(p_limit, 20), 200)) FOR UPDATE SKIP LOCKED)
    RETURNING q.message_id, q.created_at)
  SELECT array_agg(c.message_id) INTO v_ids FROM claimed c WHERE c.created_at > now() - interval '1 hour';
  IF v_ids IS NULL THEN RETURN; END IF;
  RETURN QUERY
  WITH msgs AS (
    SELECT m.id, m.agency_id, c.id AS conv, c.sub_account_id AS sub, m.author_user_id AS author, m.body, m.parent_id, m.created_at,
      CASE c.kind WHEN 'internal_group' THEN 'group' WHEN 'client_dm' THEN 'dm' ELSE c.kind END AS ctype,
      c.name AS cname, c.dm_user_a, c.dm_user_b, t.id AS topic_id, t.name AS topic_name
    FROM public.comm_messages m
    JOIN public.comm_conversations c ON c.id = m.conversation_id
    JOIN public.comm_topics t ON t.id = m.topic_id
    WHERE m.id = ANY (v_ids) AND m.deleted_at IS NULL AND m.kind = 'user'
    UNION ALL
    SELECT m.id, m.agency_id, NULL, m.sub_account_id, m.author_user_id, m.body, NULL, m.created_at, 'internal_team', NULL, NULL, NULL, NULL, NULL
    FROM public.team_chat_messages m WHERE m.id = ANY (v_ids)),
  wanted AS (
    SELECT w.id AS wid, w.url, w.signing_secret, w.owner_user_id, m.*
    FROM msgs m JOIN public.comm_hub_webhooks w ON w.agency_id = m.agency_id AND w.enabled
    WHERE m.ctype = ANY (w.chat_types)
      -- Any chat that is about a client follows the client filter (Internal Team and teammates' chats have no client).
      AND (m.sub IS NULL OR CASE w.client_filter_mode WHEN 'selected' THEN m.sub = ANY (w.included_sub_account_ids) ELSE m.sub <> ALL (w.excluded_sub_account_ids) END)
      AND NOT (w.skip_own_messages AND w.owner_user_id IS NOT NULL AND w.owner_user_id IS NOT DISTINCT FROM m.author)
      AND app.comm_webhook_sees(w.agency_id, w.owner_user_id, m.conv, m.ctype))
  SELECT x.wid, x.url, x.signing_secret, jsonb_build_object(
    'agency_id', x.agency_id,
    'conversation', jsonb_build_object('id', x.conv, 'kind', x.ctype,
      'title', CASE WHEN x.conv IS NULL THEN 'Team chat · ' || coalesce(s.name, 'Client') WHEN x.ctype = 'client' THEN coalesce(s.name, 'Client')
        WHEN x.ctype = 'internal_team' THEN 'Internal Team' WHEN x.ctype = 'group' THEN coalesce(x.cname, 'Group') ELSE app.comm_person_name(o.u) END,
      'sub_account_id', x.sub, 'sub_account_name', s.name),
    'topic', CASE WHEN x.topic_id IS NULL THEN NULL ELSE jsonb_build_object('id', x.topic_id, 'name', x.topic_name) END,
    'message', jsonb_build_object('id', x.id, 'body', x.body, 'parent_id', x.parent_id, 'sender_user_id', x.author,
      'sender_name', coalesce(app.comm_person_name(x.author), 'Someone'), 'sender_role', a.role, 'is_client_sender', coalesce(a.side = 'client', false),
      'attachments', coalesce((SELECT jsonb_agg(jsonb_build_object('id', f.id, 'name', f.file_name, 'type', f.mime, 'size', f.size_bytes) ORDER BY f.created_at, f.id)
        FROM public.comm_attachments f WHERE f.message_id = x.id), '[]'::jsonb),
      'created_at', x.created_at),
    'path', '/agency/' || x.agency_id || '/chat?' || CASE
        WHEN x.conv IS NULL THEN 'notes=' || x.sub || '&old=1'
        ELSE CASE x.ctype WHEN 'client' THEN 'c=' || x.sub WHEN 'internal_team' THEN 'team=internal' WHEN 'group' THEN 'team=group:' || x.conv
          ELSE CASE WHEN x.sub IS NULL THEN 'team=dm:' || o.u ELSE 'c=' || x.sub || '&dm=' || o.u END END
          || '&topic=' || x.topic_id || CASE WHEN x.parent_id IS NULL THEN '' ELSE '&thread=' || x.parent_id END END)
  FROM wanted x
  LEFT JOIN public.sub_accounts s ON s.id = x.sub
  -- The other person in a direct message, as the webhook's owner sees it.
  CROSS JOIN LATERAL (SELECT CASE WHEN x.dm_user_a = x.owner_user_id THEN x.dm_user_b ELSE x.dm_user_a END AS u) o
  -- The sender's side and role here: the agency's team first, then the client's people.
  LEFT JOIN LATERAL (
    SELECT r.name AS role, CASE WHEN r.level = 'agency' THEN 'agency' ELSE 'client' END AS side
    FROM public.memberships m JOIN public.roles r ON r.id = m.role_id
    WHERE m.user_id = x.author AND m.agency_id = x.agency_id AND m.status = 'active' AND (m.sub_account_id IS NULL OR m.sub_account_id = x.sub)
    ORDER BY m.sub_account_id NULLS FIRST, (r.level = 'agency') DESC LIMIT 1) a ON true
  ORDER BY x.created_at;
END; $$;
--> statement-breakpoint
-- What the last attempt gave (a test ping counts too).
CREATE FUNCTION app.comm_webhook_result(p_webhook uuid, p_status int, p_error text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.comm_hub_webhooks SET last_delivered_at = now(), last_status_code = p_status, last_error = left(p_error, 300) WHERE id = p_webhook;
$$;
--> statement-breakpoint
-- "Send test ping": the address and sealed secret, asked for only after the person's own read of the webhook (RLS).
CREATE FUNCTION app.comm_webhook_target(p_webhook uuid) RETURNS TABLE (url text, signing_secret text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT w.url, w.signing_secret FROM public.comm_hub_webhooks w WHERE w.id = p_webhook;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.comm_webhook_member(uuid, uuid), app.comm_webhook_owner(uuid), app.comm_webhook_can(uuid, uuid), app.comm_webhook_check(), app.comm_webhook_enqueue(),
  app.comm_webhook_sees(uuid, uuid, uuid, text), app.comm_webhooks_claim(int), app.comm_webhook_result(uuid, int, text), app.comm_webhook_target(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.comm_webhook_owner(uuid), app.comm_webhook_can(uuid, uuid) TO authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.comm_webhooks_claim(int), app.comm_webhook_result(uuid, int, text), app.comm_webhook_target(uuid) TO app_service;
