-- Facebook Lead Ads (docs/SOCIAL.md "Lead forms"), like GoHighLevel's "Facebook lead form submitted": Meta's leadgen
-- webhook names a lead; the server (app_service) reads its answers with the Page token and calls app.social_record_lead.
-- People read the leads under RLS (Contacts + the contact in their scope); only the server writes them.

CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.social_leads FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.social_leads ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.social_leads FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT ON public.social_leads TO authenticated;
--> statement-breakpoint
CREATE POLICY social_leads_select ON public.social_leads FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'contacts') AND app.contact_in_scope(sub_account_id, contact_id));
--> statement-breakpoint

-- Does a "Facebook lead form submitted" trigger match? accountId: the connected Page (empty = any);
-- formIds: Meta's form ids (empty = any form).
CREATE FUNCTION app.lead_trigger_ok(p_trigger jsonb, p_account uuid, p_form text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(p_trigger ->> 'accountId', '') IN ('', p_account::text)
    AND (jsonb_typeof(p_trigger -> 'formIds') IS DISTINCT FROM 'array' OR jsonb_array_length(p_trigger -> 'formIds') = 0
      OR p_trigger -> 'formIds' ? p_form);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.lead_trigger_ok(jsonb, uuid, text) FROM public;
--> statement-breakpoint

-- Records one lead for one connected Page (p: leadgen_id, form_id, form_name, ad_id, ad_name, campaign_name,
-- created_time, contact {email, phone, first_name, last_name}, custom {key: value}, fields [{name, values}]).
-- Repeat deliveries of the same lead are ignored. The contact is matched by email / phone or added (source "Facebook
-- lead form: <form>"); answers named like one of the account's own contact fields fill them; every answer goes in a
-- note; then the matching automations start (context.lead keeps the form, ad and answers for the steps).
CREATE FUNCTION app.social_record_lead(p_account_id uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  a public.social_accounts; v_contact uuid; v_lead uuid; v_custom jsonb; v_note text; v_form text; v_name text;
  v_fields jsonb; v_ctx jsonb; f jsonb; r record; v_id uuid; n int := 0; i int := 0;
BEGIN
  SELECT sa.* INTO a FROM public.social_accounts sa
  JOIN public.sub_accounts s ON s.id = sa.sub_account_id AND s.status = 'active'
  WHERE sa.id = p_account_id AND sa.platform = 'facebook';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'account');
  END IF;
  IF coalesce(p ->> 'leadgen_id', '') !~ '^[0-9]{1,30}$' OR coalesce(p ->> 'form_id', '') !~ '^[0-9]{1,30}$' THEN
    RAISE EXCEPTION 'bad lead' USING ERRCODE = '22023';
  END IF;
  IF pg_column_size(p) > 60000 THEN
    RAISE EXCEPTION 'lead too large' USING ERRCODE = '22001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.social_leads l WHERE l.account_id = a.id AND l.leadgen_id = p ->> 'leadgen_id') THEN
    RETURN jsonb_build_object('ok', true, 'duplicate', true);
  END IF;
  IF nullif(trim(p -> 'contact' ->> 'email'), '') IS NULL AND nullif(trim(p -> 'contact' ->> 'phone'), '') IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'no email or phone');
  END IF;

  v_form := p ->> 'form_id';
  v_name := left(nullif(trim(p ->> 'form_name'), ''), 300);
  v_fields := CASE WHEN jsonb_typeof(p -> 'fields') = 'array' THEN p -> 'fields' ELSE '[]'::jsonb END;
  v_contact := app.upsert_public_contact(a.agency_id, a.sub_account_id, p -> 'contact', '{}'::text[], 'Facebook lead form: ' || coalesce(v_name, v_form));

  INSERT INTO public.social_leads (agency_id, sub_account_id, account_id, contact_id, leadgen_id, form_id, form_name, page_id, ad_id, ad_name, campaign_name, fields, submitted_at)
  VALUES (a.agency_id, a.sub_account_id, a.id, v_contact, p ->> 'leadgen_id', v_form, v_name, a.page_id,
    CASE WHEN p ->> 'ad_id' ~ '^[0-9]{1,30}$' THEN p ->> 'ad_id' END, left(nullif(trim(p ->> 'ad_name'), ''), 300),
    left(nullif(trim(p ->> 'campaign_name'), ''), 300), v_fields,
    coalesce(CASE WHEN p ->> 'created_time' ~ '^\d{4}-\d{2}-\d{2}T' THEN (p ->> 'created_time')::timestamptz END, now()))
  ON CONFLICT (account_id, leadgen_id) DO NOTHING
  RETURNING id INTO v_lead;
  IF v_lead IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'duplicate', true);
  END IF;

  -- Answers named like one of the account's own contact fields (by key) fill it; read-only system fields don't.
  SELECT coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) INTO v_custom
  FROM jsonb_each(CASE WHEN jsonb_typeof(p -> 'custom') = 'object' THEN p -> 'custom' ELSE '{}'::jsonb END) e
  WHERE EXISTS (SELECT 1 FROM public.custom_field_definitions d
    WHERE d.sub_account_id = a.sub_account_id AND d.object = 'contact' AND d.key = e.key AND NOT d.read_only);
  IF v_custom <> '{}'::jsonb THEN
    UPDATE public.contacts SET custom_fields = custom_fields || v_custom WHERE id = v_contact;
  END IF;

  v_note := 'Facebook lead form "' || coalesce(v_name, v_form) || '" on ' || a.name
    || coalesce(' (ad: ' || left(nullif(trim(p ->> 'ad_name'), ''), 300) || ')', '');
  FOR f IN SELECT value FROM jsonb_array_elements(v_fields) LOOP
    i := i + 1;
    EXIT WHEN i > 60;
    v_note := v_note || E'\n' || left(coalesce(f ->> 'name', '?'), 100) || ': '
      || left(coalesce((SELECT string_agg(x, ', ') FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(f -> 'values') = 'array' THEN f -> 'values' ELSE '[]'::jsonb END) x), ''), 2000);
  END LOOP;
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body) VALUES (a.agency_id, a.sub_account_id, v_contact, left(v_note, 20000));

  IF app.feature_state(a.sub_account_id, 'automations') = 'enabled' THEN
    v_ctx := jsonb_build_object('form_id', v_form, 'form_name', v_name, 'account_id', a.id, 'page_id', a.page_id,
      'ad_id', p ->> 'ad_id', 'ad_name', p ->> 'ad_name', 'campaign_name', p ->> 'campaign_name', 'leadgen_id', p ->> 'leadgen_id');
    FOR r IN
      SELECT w.id, w.agency_id FROM public.workflows w
      WHERE w.sub_account_id = a.sub_account_id AND w.status = 'active' AND w.trigger ->> 'type' = 'facebook_lead_form'
        AND app.lead_trigger_ok(w.trigger, a.id, v_form)
    LOOP
      v_id := NULL;
      INSERT INTO public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id, context)
      VALUES (r.agency_id, a.sub_account_id, r.id, v_contact, jsonb_build_object('lead', v_ctx))
      ON CONFLICT (workflow_id, contact_id) WHERE status = 'active' DO NOTHING
      RETURNING id INTO v_id;
      IF v_id IS NOT NULL THEN
        INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, kind, detail)
        VALUES (r.agency_id, a.sub_account_id, r.id, v_id, v_contact, 'enrolled', 'facebook_lead_form');
        n := n + 1;
      END IF;
    END LOOP;
  END IF;
  RETURN jsonb_build_object('ok', true, 'lead_id', v_lead, 'contact_id', v_contact, 'enrolled', n);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.social_record_lead(uuid, jsonb) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.social_record_lead(uuid, jsonb) TO app_service;

--> statement-breakpoint

-- Merging contacts moves the duplicate's Facebook leads to the kept contact (they were deleted with it). Otherwise as in 0303.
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
  UPDATE public.contact_calls SET contact_id = k.id WHERE contact_id = m.id;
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
  UPDATE public.social_leads SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.billing_documents SET contact_id = k.id WHERE contact_id = m.id;
  UPDATE public.lesson_comments SET author_contact_id = k.id WHERE author_contact_id = m.id;
  UPDATE public.reputation_requests SET contact_id = k.id WHERE contact_id = m.id;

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
  UPDATE public.custom_object_record_contacts l SET contact_id = k.id WHERE l.contact_id = m.id
    AND NOT EXISTS (SELECT 1 FROM public.custom_object_record_contacts x WHERE x.record_id = l.record_id AND x.contact_id = k.id);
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
