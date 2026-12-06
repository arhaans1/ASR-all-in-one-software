-- "Inbound webhook" trigger (docs/AUTOMATIONS-MCP.md "Inbound webhook"): another app (Zapier, Make, Pabbly, a website)
-- posts to /api/hooks/workflows/<key>. The route (withService) reads the request and calls this with the contact's
-- details, the fields that match the account's custom fields, and every field (kept on the run for {{webhook.*}}).
CREATE FUNCTION app.workflow_inbound(p_key text, p_contact jsonb, p_custom jsonb, p_fields jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  w record; v_contact uuid; v_id uuid; v_custom jsonb; v_note text; k text; v text; n int := 0;
BEGIN
  IF p_key IS NULL OR p_key !~ '^[A-Za-z0-9_-]{20,64}$' THEN
    RAISE EXCEPTION 'webhook not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT wf.* INTO w FROM public.workflows wf
  JOIN public.sub_accounts s ON s.id = wf.sub_account_id AND s.deleted_at IS NULL
  JOIN public.agencies a ON a.id = wf.agency_id AND a.deleted_at IS NULL
  WHERE wf.inbound_key = p_key AND wf.trigger ->> 'type' = 'inbound_webhook';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'webhook not found' USING ERRCODE = 'P0002';
  END IF;
  IF pg_column_size(p_fields) > 60000 OR pg_column_size(p_custom) > 60000 OR pg_column_size(p_contact) > 5000 THEN
    RAISE EXCEPTION 'request too large' USING ERRCODE = '22001';
  END IF;

  -- The last request's fields, for building the steps. While the automation is off (being built) every request
  -- updates it; once it's on, at most every 10 minutes (each update is an audited change to the workflow).
  IF w.status <> 'active' OR w.inbound_at IS NULL OR w.inbound_at < now() - interval '10 minutes' THEN
    UPDATE public.workflows SET inbound_sample = p_fields, inbound_at = now() WHERE id = w.id;
  END IF;
  IF w.status <> 'active' OR app.feature_state(w.sub_account_id, 'automations') <> 'enabled' THEN
    RETURN jsonb_build_object('ok', true, 'enrolled', false, 'reason', 'off');
  END IF;
  IF nullif(trim(p_contact ->> 'email'), '') IS NULL AND nullif(trim(p_contact ->> 'phone'), '') IS NULL THEN
    RAISE EXCEPTION 'email or phone required' USING ERRCODE = '22023';
  END IF;

  v_contact := app.upsert_public_contact(w.agency_id, w.sub_account_id, p_contact, '{}'::text[], 'Webhook: ' || w.name);
  -- Fields named like one of the account's own contact fields (by key) fill it; read-only system fields don't.
  SELECT coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) INTO v_custom
  FROM jsonb_each(CASE WHEN jsonb_typeof(p_custom) = 'object' THEN p_custom ELSE '{}'::jsonb END) e
  WHERE EXISTS (SELECT 1 FROM public.custom_field_definitions d
    WHERE d.sub_account_id = w.sub_account_id AND d.object = 'contact' AND d.key = e.key AND NOT d.read_only);
  IF v_custom <> '{}'::jsonb THEN
    UPDATE public.contacts SET custom_fields = custom_fields || v_custom WHERE id = v_contact;
  END IF;

  v_note := 'Received by the webhook of the automation "' || w.name || '"';
  IF jsonb_typeof(p_fields) = 'object' THEN
    FOR k, v IN SELECT key, value FROM jsonb_each_text(p_fields) LOOP
      n := n + 1;
      EXIT WHEN n > 40;
      v_note := v_note || E'\n' || left(k, 64) || ': ' || left(v, 2000);
    END LOOP;
  END IF;
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body) VALUES (w.agency_id, w.sub_account_id, v_contact, left(v_note, 20000));

  INSERT INTO public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id, context)
  VALUES (w.agency_id, w.sub_account_id, w.id, v_contact, jsonb_build_object('webhook', coalesce(p_fields, '{}'::jsonb)))
  ON CONFLICT (workflow_id, contact_id) WHERE status = 'active' DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NOT NULL THEN
    INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, kind, detail)
    VALUES (w.agency_id, w.sub_account_id, w.id, v_id, v_contact, 'enrolled', 'inbound_webhook');
  END IF;
  RETURN jsonb_build_object('ok', true, 'enrolled', v_id IS NOT NULL, 'contact_id', v_contact);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_inbound(text, jsonb, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_inbound(text, jsonb, jsonb, jsonb) TO app_service;
--> statement-breakpoint

-- {{webhook.*}} in a run's steps: the fields of the request that started it.
CREATE FUNCTION app.workflow_webhook(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN jsonb_typeof(e.context -> 'webhook') = 'object' THEN e.context -> 'webhook' ELSE '{}'::jsonb END
  FROM public.workflow_enrollments e WHERE e.id = p_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_webhook(uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_webhook(uuid) TO app_service;
