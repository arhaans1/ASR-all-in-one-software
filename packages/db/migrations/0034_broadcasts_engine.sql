-- Email broadcasts and unsubscribes.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.broadcasts FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE OR UPDATE OF name, subject, body, audience, status ON public.broadcasts FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.broadcasts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY broadcasts_select ON public.broadcasts FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'conversations'));
--> statement-breakpoint
CREATE POLICY broadcasts_insert ON public.broadcasts FOR INSERT TO authenticated
  WITH CHECK (app.can_manage_sub_account(sub_account_id) AND status = 'draft' AND recipients = 0 AND sent_count = 0 AND failed_count = 0
    AND origin IS NULL AND started_at IS NULL AND finished_at IS NULL AND scheduled_at IS NULL);
--> statement-breakpoint
CREATE POLICY broadcasts_update ON public.broadcasts FOR UPDATE TO authenticated
  USING (app.can_manage_sub_account(sub_account_id) AND status IN ('draft', 'scheduled'))
  WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY broadcasts_delete ON public.broadcasts FOR DELETE TO authenticated
  USING (app.can_manage_sub_account(sub_account_id) AND status IN ('draft', 'scheduled', 'cancelled'));
--> statement-breakpoint
REVOKE UPDATE ON public.broadcasts FROM anon, authenticated;
--> statement-breakpoint
-- Status, counts and schedule change only through start_broadcast / cancel_broadcast / the runner.
GRANT UPDATE (name, subject, body, audience) ON public.broadcasts TO authenticated;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.broadcast_recipients FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
ALTER TABLE public.broadcast_recipients ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.broadcast_recipients FROM anon, authenticated;
--> statement-breakpoint
CREATE POLICY broadcast_recipients_select ON public.broadcast_recipients FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'conversations'));
--> statement-breakpoint

-- Starts (or schedules) a broadcast: snapshots the audience into recipients, skipping contacts
-- without email and anyone who unsubscribed.
CREATE FUNCTION app.start_broadcast(p_broadcast_id uuid, p_origin text, p_scheduled_at timestamptz)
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
  IF length(trim(b.subject)) = 0 OR length(trim(b.body)) = 0 THEN RAISE EXCEPTION 'subject and body required' USING ERRCODE = '22023'; END IF;
  v_tags := ARRAY(SELECT lower(jsonb_array_elements_text(coalesce(b.audience -> 'tags', '[]'::jsonb))));
  v_exclude := ARRAY(SELECT lower(jsonb_array_elements_text(coalesce(b.audience -> 'excludeTags', '[]'::jsonb))));
  DELETE FROM public.broadcast_recipients WHERE broadcast_id = b.id;
  INSERT INTO public.broadcast_recipients (agency_id, sub_account_id, broadcast_id, contact_id, email)
  SELECT b.agency_id, b.sub_account_id, b.id, c.id, lower(c.email)
  FROM public.contacts c
  WHERE c.sub_account_id = b.sub_account_id AND c.email IS NOT NULL AND c.unsubscribed_at IS NULL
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
CREATE FUNCTION app.cancel_broadcast(p_broadcast_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE b record;
BEGIN
  SELECT * INTO b FROM public.broadcasts WHERE id = p_broadcast_id FOR UPDATE;
  IF NOT FOUND OR NOT app.can_manage_sub_account(b.sub_account_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF b.status NOT IN ('scheduled', 'sending') THEN RETURN; END IF;
  UPDATE public.broadcast_recipients SET status = 'skipped', error = 'Broadcast cancelled' WHERE broadcast_id = b.id AND status = 'queued';
  UPDATE public.broadcasts SET status = 'cancelled', finished_at = now() WHERE id = b.id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.start_broadcast(uuid, text, timestamptz), app.cancel_broadcast(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.start_broadcast(uuid, text, timestamptz), app.cancel_broadcast(uuid) TO authenticated;
--> statement-breakpoint

-- ── Runner (app_service) ─────────────────────────────────────────────────────────────

-- Starts scheduled broadcasts that are due, then claims a batch of recipients (stuck ones are
-- retried after 10 minutes).
CREATE FUNCTION app.claim_broadcast_batch(p_limit int)
RETURNS TABLE (id uuid, broadcast_id uuid, agency_id uuid, sub_account_id uuid, contact_id uuid, email text, subject text, body text,
  origin text, plan text, contact jsonb, location_name text, custom_values jsonb)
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
    coalesce((SELECT jsonb_object_agg(v.key, v.value) FROM public.custom_values v WHERE v.sub_account_id = cl.sub_account_id), '{}'::jsonb)
  FROM claimed cl
  JOIN public.broadcasts b ON b.id = cl.broadcast_id
  JOIN public.agencies a ON a.id = cl.agency_id
  JOIN public.sub_accounts s ON s.id = cl.sub_account_id
  JOIN public.contacts c ON c.id = cl.contact_id;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.broadcast_queue_message(p_recipient_id uuid, p_subject text, p_body text, p_limit int)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r record;
  v_conv uuid;
  v_msg uuid;
BEGIN
  SELECT * INTO r FROM public.broadcast_recipients WHERE id = p_recipient_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF p_limit IS NOT NULL AND (
    SELECT coalesce(sum(u.quantity), 0) FROM public.usage_events u
    WHERE u.agency_id = r.agency_id AND u.meter = 'email' AND u.occurred_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
  ) + 1 > p_limit THEN
    RAISE EXCEPTION 'plan limit reached' USING ERRCODE = 'P0004';
  END IF;
  INSERT INTO public.conversations (agency_id, sub_account_id, contact_id) VALUES (r.agency_id, r.sub_account_id, r.contact_id)
  ON CONFLICT (contact_id) DO UPDATE SET status = public.conversations.status
  RETURNING id INTO v_conv;
  INSERT INTO public.messages (agency_id, sub_account_id, conversation_id, direction, channel, subject, body, status)
  VALUES (r.agency_id, r.sub_account_id, v_conv, 'outbound', 'email', left(p_subject, 200), left(p_body, 20000), 'queued')
  RETURNING id INTO v_msg;
  INSERT INTO public.usage_events (agency_id, sub_account_id, meter, quantity, metadata)
  VALUES (r.agency_id, r.sub_account_id, 'email', 1, jsonb_build_object('message_id', v_msg, 'broadcast_id', r.broadcast_id));
  UPDATE public.broadcast_recipients SET message_id = v_msg WHERE id = r.id;
  RETURN v_msg;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.finish_broadcast_recipient(p_recipient_id uuid, p_status text, p_error text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record;
BEGIN
  IF p_status NOT IN ('sent', 'failed', 'skipped') THEN RAISE EXCEPTION 'bad status' USING ERRCODE = '22023'; END IF;
  UPDATE public.broadcast_recipients SET status = p_status, error = left(p_error, 500)
  WHERE id = p_recipient_id AND status = 'sending' RETURNING * INTO r;
  IF r IS NULL THEN RETURN; END IF;
  UPDATE public.broadcasts SET
    sent_count = sent_count + CASE WHEN p_status = 'sent' THEN 1 ELSE 0 END,
    failed_count = failed_count + CASE WHEN p_status = 'failed' THEN 1 ELSE 0 END
  WHERE id = r.broadcast_id;
  UPDATE public.broadcasts b SET status = 'sent', finished_at = now()
  WHERE b.id = r.broadcast_id AND b.status = 'sending'
    AND NOT EXISTS (SELECT 1 FROM public.broadcast_recipients x WHERE x.broadcast_id = b.id AND x.status IN ('queued', 'sending'));
END; $$;
--> statement-breakpoint
-- Called by the public unsubscribe page after the app checks the signed link.
CREATE FUNCTION app.unsubscribe_contact(p_contact_id uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record;
BEGIN
  UPDATE public.contacts SET unsubscribed_at = coalesce(unsubscribed_at, now()) WHERE id = p_contact_id RETURNING * INTO c;
  IF c IS NULL THEN RETURN NULL; END IF;
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
  SELECT c.agency_id, c.sub_account_id, c.id, 'Unsubscribed from marketing email'
  WHERE NOT EXISTS (SELECT 1 FROM public.contact_notes n WHERE n.contact_id = c.id AND n.body = 'Unsubscribed from marketing email');
  RETURN (SELECT name FROM public.sub_accounts WHERE id = c.sub_account_id);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.claim_broadcast_batch(int), app.broadcast_queue_message(uuid, text, text, int),
  app.finish_broadcast_recipient(uuid, text, text), app.unsubscribe_contact(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.claim_broadcast_batch(int), app.broadcast_queue_message(uuid, text, text, int),
  app.finish_broadcast_recipient(uuid, text, text), app.unsubscribe_contact(uuid) TO app_service;
--> statement-breakpoint

-- Automation emails also skip unsubscribed contacts: the runner now gets that flag.
CREATE OR REPLACE FUNCTION app.claim_due_enrollments(p_limit int)
RETURNS TABLE (id uuid, agency_id uuid, sub_account_id uuid, workflow_id uuid, contact_id uuid, current_step int, steps jsonb, plan text, contact jsonb,
  location_name text, custom_values jsonb)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  WITH due AS (
    SELECT e.id FROM public.workflow_enrollments e
    JOIN public.workflows w ON w.id = e.workflow_id AND w.status = 'active'
    WHERE e.status = 'active' AND e.next_run_at <= now()
    ORDER BY e.next_run_at
    LIMIT least(greatest(p_limit, 1), 200)
    FOR UPDATE OF e SKIP LOCKED
  ), leased AS (
    UPDATE public.workflow_enrollments e SET next_run_at = now() + interval '5 minutes'
    FROM due WHERE e.id = due.id
    RETURNING e.*
  )
  SELECT l.id, l.agency_id, l.sub_account_id, l.workflow_id, l.contact_id, l.current_step, w.steps, a.plan,
    jsonb_build_object('first_name', c.first_name, 'last_name', c.last_name, 'email', c.email, 'phone', c.phone,
      'company_name', c.company_name, 'tags', to_jsonb(c.tags), 'custom_fields', c.custom_fields, 'unsubscribed', c.unsubscribed_at IS NOT NULL),
    s.name,
    coalesce((SELECT jsonb_object_agg(v.key, v.value) FROM public.custom_values v WHERE v.sub_account_id = l.sub_account_id), '{}'::jsonb)
  FROM leased l
  JOIN public.sub_accounts s ON s.id = l.sub_account_id
  JOIN public.workflows w ON w.id = l.workflow_id
  JOIN public.agencies a ON a.id = l.agency_id
  JOIN public.contacts c ON c.id = l.contact_id;
$$;
