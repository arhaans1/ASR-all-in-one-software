-- Automation step "Set Do not disturb": turns DND on or off for email and / or WhatsApp (the same list a STOP reply
-- or the contact page changes), with a note on the contact naming the automation.
-- Returns the channels that changed (empty: they already were).
CREATE FUNCTION app.workflow_set_dnd(p_id uuid, p_channels text[], p_on boolean) RETURNS text[]
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e record;
  v_before text[];
  v_after text[];
  v_changed text[];
  v_labels text;
BEGIN
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id;
  IF NOT FOUND THEN RETURN '{}'; END IF;
  SELECT dnd_channels INTO v_before FROM public.contacts WHERE id = e.contact_id AND sub_account_id = e.sub_account_id;
  IF NOT FOUND THEN RETURN '{}'; END IF;
  p_channels := ARRAY(SELECT DISTINCT c FROM unnest(coalesce(p_channels, '{}')) c WHERE c IN ('email', 'whatsapp'));
  v_after := CASE WHEN p_on
    THEN ARRAY(SELECT DISTINCT c FROM unnest(v_before || p_channels) c ORDER BY c)
    ELSE ARRAY(SELECT c FROM unnest(v_before) c WHERE c <> ALL (p_channels) ORDER BY c) END;
  v_changed := ARRAY(SELECT c FROM unnest(p_channels) c WHERE (c = ANY (v_before)) <> (c = ANY (v_after)) ORDER BY c);
  IF cardinality(v_changed) = 0 THEN RETURN v_changed; END IF;
  UPDATE public.contacts SET dnd_channels = v_after WHERE id = e.contact_id;
  SELECT string_agg(CASE c WHEN 'email' THEN 'email' ELSE 'WhatsApp' END, ' and ') INTO v_labels FROM unnest(v_changed) c;
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
  VALUES (e.agency_id, e.sub_account_id, e.contact_id,
    left('Do not disturb turned ' || CASE WHEN p_on THEN 'on' ELSE 'off' END || ' for ' || v_labels || ' by the automation “'
      || coalesce((SELECT name FROM public.workflows WHERE id = e.workflow_id), '') || '”.', 500));
  RETURN v_changed;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_set_dnd(uuid, text[], boolean) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_set_dnd(uuid, text[], boolean) TO app_service;
