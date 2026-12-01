-- WhatsApp templates: the team reads them where they send (inbox and broadcasts: conversations; automations);
-- admins write drafts. Meta's review result is only set by the server.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.whatsapp_templates FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.whatsapp_templates FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.whatsapp_templates ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY whatsapp_templates_select ON public.whatsapp_templates FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'conversations') OR app.has_module(sub_account_id, 'automations'));
--> statement-breakpoint
CREATE POLICY whatsapp_templates_insert ON public.whatsapp_templates FOR INSERT TO authenticated
  WITH CHECK (app.can_manage_sub_account(sub_account_id) AND status = 'draft' AND meta_id IS NULL AND rejection_reason IS NULL AND submitted_at IS NULL);
--> statement-breakpoint
-- Only drafts and rejected templates can be edited (an approved one is fixed at Meta).
CREATE POLICY whatsapp_templates_update ON public.whatsapp_templates FOR UPDATE TO authenticated
  USING (app.can_manage_sub_account(sub_account_id) AND status IN ('draft', 'rejected'))
  WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY whatsapp_templates_delete ON public.whatsapp_templates FOR DELETE TO authenticated
  USING (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
REVOKE ALL ON public.whatsapp_templates FROM anon, authenticated;
--> statement-breakpoint
-- Inserts are checked by the policy (a fresh draft only); updates can't touch Meta's review columns.
GRANT SELECT, INSERT, DELETE ON public.whatsapp_templates TO authenticated;
--> statement-breakpoint
GRANT UPDATE (name, language, category, header_text, header_example, body, body_examples, footer, buttons) ON public.whatsapp_templates TO authenticated;
--> statement-breakpoint

-- After submitting to Meta: its id and first status. Editing a rejected template and submitting again
-- clears the old reason.
CREATE FUNCTION app.wa_template_submitted(p_id uuid, p_meta_id text, p_status text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.whatsapp_templates SET meta_id = left(p_meta_id, 100), status = p_status, rejection_reason = NULL, submitted_at = now()
  WHERE id = p_id AND p_status IN ('pending', 'approved', 'rejected', 'paused', 'disabled');
$$;
--> statement-breakpoint
-- Meta's review result (webhook or refresh), matched by Meta's id, else by name + language.
CREATE FUNCTION app.wa_template_status(p_sub_account_id uuid, p_meta_id text, p_name text, p_language text, p_status text, p_reason text) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE n int;
BEGIN
  IF p_status NOT IN ('pending', 'approved', 'rejected', 'paused', 'disabled') THEN RETURN 0; END IF;
  UPDATE public.whatsapp_templates SET status = p_status, rejection_reason = CASE WHEN p_status = 'rejected' THEN left(p_reason, 500) END,
    meta_id = coalesce(meta_id, left(p_meta_id, 100))
  WHERE sub_account_id = p_sub_account_id
    AND ((p_meta_id IS NOT NULL AND meta_id = p_meta_id) OR (name = p_name AND language = p_language));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END; $$;
--> statement-breakpoint
-- A Refresh from Meta: adds templates made outside the app, updates status (and content of
-- submitted ones) for the rest. p_rows: [{ meta_id, name, language, category, status, reason, header_text, body, footer, buttons }].
CREATE FUNCTION app.wa_template_sync(p_sub_account_id uuid, p_rows jsonb) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record; r jsonb; n int := 0;
BEGIN
  SELECT id, agency_id INTO s FROM public.sub_accounts WHERE id = p_sub_account_id;
  IF NOT FOUND THEN RETURN 0; END IF;
  FOR r IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
    CONTINUE WHEN (r ->> 'status') NOT IN ('pending', 'approved', 'rejected', 'paused', 'disabled')
      OR (r ->> 'name') !~ '^[a-z0-9_]+$' OR length(r ->> 'name') > 512 OR (r ->> 'category') NOT IN ('MARKETING', 'UTILITY', 'AUTHENTICATION');
    INSERT INTO public.whatsapp_templates AS t (agency_id, sub_account_id, name, language, category, header_text, body, footer, buttons, status, meta_id, rejection_reason, submitted_at)
    VALUES (s.agency_id, s.id, r ->> 'name', left(r ->> 'language', 20), r ->> 'category', left(r ->> 'header_text', 60), left(coalesce(r ->> 'body', ''), 1024),
      left(r ->> 'footer', 60), coalesce(r -> 'buttons', '[]'::jsonb), r ->> 'status', left(r ->> 'meta_id', 100),
      CASE WHEN r ->> 'status' = 'rejected' THEN left(r ->> 'reason', 500) END, now())
    ON CONFLICT (sub_account_id, name, language) DO UPDATE SET
      status = excluded.status, meta_id = excluded.meta_id, rejection_reason = excluded.rejection_reason, category = excluded.category,
      header_text = CASE WHEN t.status = 'draft' THEN t.header_text ELSE excluded.header_text END,
      body = CASE WHEN t.status = 'draft' THEN t.body ELSE excluded.body END,
      footer = CASE WHEN t.status = 'draft' THEN t.footer ELSE excluded.footer END,
      buttons = CASE WHEN t.status = 'draft' THEN t.buttons ELSE excluded.buttons END;
    n := n + 1;
  END LOOP;
  RETURN n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.wa_template_submitted(uuid, text, text), app.wa_template_status(uuid, text, text, text, text, text), app.wa_template_sync(uuid, jsonb) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.wa_template_submitted(uuid, text, text), app.wa_template_status(uuid, text, text, text, text, text), app.wa_template_sync(uuid, jsonb) TO app_service;
--> statement-breakpoint

-- Broadcasts: WhatsApp (approved template) as well as email.
GRANT UPDATE (channel, template) ON public.broadcasts TO authenticated;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.start_broadcast(p_broadcast_id uuid, p_origin text, p_scheduled_at timestamptz)
RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  b record;
  v_tags text[];
  v_exclude text[];
  v_count int;
BEGIN
  SELECT * INTO b FROM public.broadcasts WHERE id = p_broadcast_id FOR UPDATE;
  IF NOT FOUND OR NOT app.can_manage_sub_account(b.sub_account_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF b.status NOT IN ('draft', 'scheduled') THEN RAISE EXCEPTION 'already sent' USING ERRCODE = '22023'; END IF;
  IF b.channel = 'email' AND (length(trim(b.subject)) = 0 OR length(trim(b.body)) = 0) THEN RAISE EXCEPTION 'subject and body required' USING ERRCODE = '22023'; END IF;
  IF b.channel = 'whatsapp' AND coalesce(b.template ->> 'name', '') = '' THEN RAISE EXCEPTION 'template required' USING ERRCODE = '22023'; END IF;
  v_tags := ARRAY(SELECT lower(jsonb_array_elements_text(coalesce(b.audience -> 'tags', '[]'::jsonb))));
  v_exclude := ARRAY(SELECT lower(jsonb_array_elements_text(coalesce(b.audience -> 'excludeTags', '[]'::jsonb))));
  DELETE FROM public.broadcast_recipients WHERE broadcast_id = b.id;
  INSERT INTO public.broadcast_recipients (agency_id, sub_account_id, broadcast_id, contact_id, email)
  SELECT b.agency_id, b.sub_account_id, b.id, c.id, CASE WHEN b.channel = 'email' THEN lower(c.email) ELSE c.phone END
  FROM public.contacts c
  WHERE c.sub_account_id = b.sub_account_id
    AND CASE WHEN b.channel = 'email' THEN c.email IS NOT NULL AND c.unsubscribed_at IS NULL
             ELSE length(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g')) >= 8 END
    AND (cardinality(v_tags) = 0 OR EXISTS (SELECT 1 FROM unnest(c.tags) t WHERE lower(t) = ANY (v_tags)))
    AND NOT EXISTS (SELECT 1 FROM unnest(c.tags) t WHERE lower(t) = ANY (v_exclude))
  ON CONFLICT (broadcast_id, contact_id) DO NOTHING;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  UPDATE public.broadcasts SET
    status = CASE WHEN p_scheduled_at IS NOT NULL AND p_scheduled_at > now() THEN 'scheduled' ELSE 'sending' END,
    scheduled_at = p_scheduled_at, origin = left(p_origin, 200), recipients = v_count, sent_count = 0, failed_count = 0,
    started_at = CASE WHEN p_scheduled_at IS NOT NULL AND p_scheduled_at > now() THEN NULL ELSE now() END
  WHERE id = b.id;
  RETURN v_count;
END; $$;
--> statement-breakpoint
DROP FUNCTION app.claim_broadcast_batch(int);
--> statement-breakpoint
CREATE FUNCTION app.claim_broadcast_batch(p_limit int)
RETURNS TABLE (id uuid, broadcast_id uuid, agency_id uuid, sub_account_id uuid, contact_id uuid, email text, subject text, body text,
  origin text, plan text, contact jsonb, location_name text, custom_values jsonb, channel text, template jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.broadcasts SET status = 'sending', started_at = now() WHERE status = 'scheduled' AND scheduled_at <= now();
  RETURN QUERY
  WITH due AS (
    SELECT r.id FROM public.broadcast_recipients r
    JOIN public.broadcasts b ON b.id = r.broadcast_id AND b.status = 'sending'
    WHERE r.status = 'queued' OR (r.status = 'sending' AND r.updated_at < now() - interval '10 minutes')
    ORDER BY b.started_at, r.id
    LIMIT least(greatest(p_limit, 1), 500)
    FOR UPDATE OF r SKIP LOCKED
  ), claimed AS (
    UPDATE public.broadcast_recipients r SET status = 'sending' FROM due WHERE r.id = due.id RETURNING r.*
  )
  SELECT cl.id, cl.broadcast_id, cl.agency_id, cl.sub_account_id, cl.contact_id, cl.email, b.subject, b.body, b.origin, a.plan,
    jsonb_build_object('first_name', c.first_name, 'last_name', c.last_name, 'email', c.email, 'phone', c.phone,
      'company_name', c.company_name, 'custom_fields', c.custom_fields, 'unsubscribed', c.unsubscribed_at IS NOT NULL),
    s.name,
    coalesce((SELECT jsonb_object_agg(v.key, v.value) FROM public.custom_values v WHERE v.sub_account_id = cl.sub_account_id), '{}'::jsonb),
    b.channel, b.template
  FROM claimed cl
  JOIN public.broadcasts b ON b.id = cl.broadcast_id
  JOIN public.agencies a ON a.id = cl.agency_id
  JOIN public.sub_accounts s ON s.id = cl.sub_account_id
  JOIN public.contacts c ON c.id = cl.contact_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.claim_broadcast_batch(int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.claim_broadcast_batch(int) TO app_service;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.broadcast_queue_message(p_recipient_id uuid, p_subject text, p_body text, p_limit int)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r record;
  v_channel text;
  v_conv uuid;
  v_msg uuid;
BEGIN
  SELECT * INTO r FROM public.broadcast_recipients WHERE id = p_recipient_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT channel INTO v_channel FROM public.broadcasts WHERE id = r.broadcast_id;
  IF p_limit IS NOT NULL AND (
    SELECT coalesce(sum(u.quantity), 0) FROM public.usage_events u
    WHERE u.agency_id = r.agency_id AND u.meter = v_channel AND u.occurred_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
  ) + 1 > p_limit THEN
    RAISE EXCEPTION 'plan limit reached' USING ERRCODE = 'P0004';
  END IF;
  INSERT INTO public.conversations (agency_id, sub_account_id, contact_id) VALUES (r.agency_id, r.sub_account_id, r.contact_id)
  ON CONFLICT (contact_id) DO UPDATE SET status = public.conversations.status
  RETURNING id INTO v_conv;
  INSERT INTO public.messages (agency_id, sub_account_id, conversation_id, direction, channel, subject, body, status)
  VALUES (r.agency_id, r.sub_account_id, v_conv, 'outbound', v_channel, CASE WHEN v_channel = 'email' THEN left(p_subject, 200) END, left(p_body, 20000), 'queued')
  RETURNING id INTO v_msg;
  INSERT INTO public.usage_events (agency_id, sub_account_id, meter, quantity, metadata)
  VALUES (r.agency_id, r.sub_account_id, v_channel, 1, jsonb_build_object('message_id', v_msg, 'broadcast_id', r.broadcast_id));
  UPDATE public.broadcast_recipients SET message_id = v_msg WHERE id = r.id;
  RETURN v_msg;
END; $$;
