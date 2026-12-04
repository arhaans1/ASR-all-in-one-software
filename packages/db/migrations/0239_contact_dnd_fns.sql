-- Do not disturb (per channel). Every send goes through deliverMessage, which asks app.message_dnd first.
-- A reply of just STOP (or UNSUBSCRIBE / OPT OUT) turns it on for that channel; START (or UNSTOP) turns it off.
CREATE FUNCTION app.dnd_channel(p_channel text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN p_channel IN ('whatsapp', 'whatsapp_qr') THEN 'whatsapp' WHEN p_channel = 'email' THEN 'email' END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.dnd_channel(text) FROM public;
--> statement-breakpoint
-- Server: is the contact of this outbound message on Do not disturb for its channel?
CREATE FUNCTION app.message_dnd(p_message_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((
    SELECT app.dnd_channel(m.channel) = ANY (c.dnd_channels)
    FROM public.messages m
    JOIN public.conversations v ON v.id = m.conversation_id
    JOIN public.contacts c ON c.id = v.contact_id
    WHERE m.id = p_message_id
  ), false);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.message_dnd(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.message_dnd(uuid) TO app_service;
--> statement-breakpoint
-- The keyword a reply is, if any: its first non-empty line, letters and spaces only.
CREATE FUNCTION app.dnd_keyword(p_body text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN k IN ('stop', 'stop all', 'unsubscribe', 'opt out', 'optout') THEN 'stop'
    WHEN k IN ('start', 'unstop') THEN 'start'
  END
  FROM (
    SELECT btrim(regexp_replace(regexp_replace(lower(coalesce((
      SELECT t.l FROM regexp_split_to_table(coalesce(p_body, ''), E'\\r?\\n') WITH ORDINALITY AS t(l, n) WHERE btrim(t.l) <> '' ORDER BY t.n LIMIT 1
    ), '')), '[^a-z ]', '', 'g'), '\s+', ' ', 'g')) AS k
  ) x;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.dnd_keyword(text) FROM public;
--> statement-breakpoint
CREATE FUNCTION app.messages_dnd_keywords() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_kw text := app.dnd_keyword(NEW.body);
  v_ch text := app.dnd_channel(NEW.channel);
  v_contact uuid;
  v_label text;
BEGIN
  IF v_kw IS NULL OR v_ch IS NULL THEN RETURN NEW; END IF;
  SELECT contact_id INTO v_contact FROM public.conversations WHERE id = NEW.conversation_id;
  IF v_contact IS NULL THEN RETURN NEW; END IF;
  v_label := CASE v_ch WHEN 'whatsapp' THEN 'WhatsApp' ELSE 'email' END;
  IF v_kw = 'stop' THEN
    UPDATE public.contacts SET dnd_channels = ARRAY(SELECT DISTINCT x FROM unnest(dnd_channels || v_ch) x ORDER BY x)
    WHERE id = v_contact AND NOT (v_ch = ANY (dnd_channels));
    IF FOUND THEN
      INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
      VALUES (NEW.agency_id, NEW.sub_account_id, v_contact, 'Replied STOP by ' || v_label || ': Do not disturb is now on for ' || v_label || '.');
    END IF;
  ELSE
    UPDATE public.contacts SET dnd_channels = array_remove(dnd_channels, v_ch)
    WHERE id = v_contact AND v_ch = ANY (dnd_channels);
    IF FOUND THEN
      INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
      VALUES (NEW.agency_id, NEW.sub_account_id, v_contact, 'Replied START by ' || v_label || ': Do not disturb is now off for ' || v_label || '.');
    END IF;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.messages_dnd_keywords() FROM public;
--> statement-breakpoint
CREATE TRIGGER messages_dnd_keywords AFTER INSERT ON public.messages
FOR EACH ROW WHEN (NEW.direction = 'inbound') EXECUTE FUNCTION app.messages_dnd_keywords();
--> statement-breakpoint
-- Broadcasts: the runner skips contacts on Do not disturb for the broadcast's channel.
CREATE OR REPLACE FUNCTION app.claim_broadcast_batch(p_limit int)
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
      'company_name', c.company_name, 'custom_fields', c.custom_fields, 'unsubscribed', c.unsubscribed_at IS NOT NULL,
      'dnd', to_jsonb(c.dnd_channels)),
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
-- Merging keeps Do not disturb from either contact.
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
--> statement-breakpoint
-- Automations: the contact's Do not disturb channels, so send steps are skipped (not failed).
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
      'company_name', c.company_name, 'tags', to_jsonb(c.tags), 'custom_fields', c.custom_fields, 'unsubscribed', c.unsubscribed_at IS NOT NULL, 'dnd', to_jsonb(c.dnd_channels)),
    s.name,
    coalesce((SELECT jsonb_object_agg(v.key, v.value) FROM public.custom_values v WHERE v.sub_account_id = l.sub_account_id), '{}'::jsonb)
  FROM leased l
  JOIN public.sub_accounts s ON s.id = l.sub_account_id
  JOIN public.workflows w ON w.id = l.workflow_id
  JOIN public.agencies a ON a.id = l.agency_id
  JOIN public.contacts c ON c.id = l.contact_id;
$$;
