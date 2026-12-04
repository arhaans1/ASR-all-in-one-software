-- More automation steps (docs/AUTOMATIONS.md): update a contact field, assign an owner, set a deal's status and
-- add a note. Each checks that what it touches belongs to the enrollment's client account, like the other
-- workflow_* steps, and is run by the automations runner as app_service.

-- A contact custom field's definition (type, choices, read-only), so the runner can turn the step's text into a typed value.
CREATE FUNCTION app.workflow_field_def(p_id uuid, p_key text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('key', d.key, 'label', d.label, 'type', d.type, 'options', to_jsonb(d.options), 'read_only', d.read_only)
  FROM public.workflow_enrollments e
  JOIN public.custom_field_definitions d ON d.sub_account_id = e.sub_account_id AND d.object = 'contact' AND d.key = p_key
  WHERE e.id = p_id;
$$;
--> statement-breakpoint

-- Sets (or, with a null value, clears) a standard contact field or a custom field. Email and phone aren't
-- changed here (they identify the contact). Returns 'updated', 'cleared' or 'none' (unknown or read-only field).
CREATE FUNCTION app.workflow_update_field(p_id uuid, p_field text, p_value jsonb) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; v_text text; v_def record;
BEGIN
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id;
  IF NOT FOUND THEN RETURN 'none'; END IF;
  IF p_value = 'null'::jsonb THEN p_value := NULL; END IF;
  IF p_field IN ('first_name', 'last_name', 'company_name', 'source') THEN
    v_text := nullif(left(btrim(p_value #>> '{}'), 200), '');
    UPDATE public.contacts SET
      first_name = CASE WHEN p_field = 'first_name' THEN v_text ELSE first_name END,
      last_name = CASE WHEN p_field = 'last_name' THEN v_text ELSE last_name END,
      company_name = CASE WHEN p_field = 'company_name' THEN v_text ELSE company_name END,
      source = CASE WHEN p_field = 'source' THEN v_text ELSE source END
    WHERE id = e.contact_id AND sub_account_id = e.sub_account_id;
    RETURN CASE WHEN v_text IS NULL THEN 'cleared' ELSE 'updated' END;
  END IF;
  SELECT d.key, d.read_only INTO v_def FROM public.custom_field_definitions d
  WHERE d.sub_account_id = e.sub_account_id AND d.object = 'contact' AND d.key = p_field;
  IF NOT FOUND OR v_def.read_only THEN RETURN 'none'; END IF;
  IF p_value IS NULL THEN
    UPDATE public.contacts SET custom_fields = custom_fields - v_def.key WHERE id = e.contact_id AND sub_account_id = e.sub_account_id;
    RETURN 'cleared';
  END IF;
  IF jsonb_typeof(p_value) NOT IN ('string', 'number', 'boolean', 'array') OR length(p_value::text) > 12000 THEN RETURN 'none'; END IF;
  UPDATE public.contacts SET custom_fields = custom_fields || jsonb_build_object(v_def.key, p_value)
  WHERE id = e.contact_id AND sub_account_id = e.sub_account_id;
  RETURN 'updated';
END; $$;
--> statement-breakpoint

-- Makes one of these people the contact's owner. Only people who can open the client account count; with several,
-- the one who owns the fewest of its contacts gets it (ties at random). p_keep: leave an existing owner alone.
-- Returns 'none' (nobody to assign), 'kept', or 'to:' and the person's name.
CREATE FUNCTION app.workflow_assign_owner(p_id uuid, p_user_ids uuid[], p_keep boolean) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; v_owner uuid; v_pick uuid;
BEGIN
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id;
  IF NOT FOUND THEN RETURN 'none'; END IF;
  SELECT owner_user_id INTO v_owner FROM public.contacts WHERE id = e.contact_id AND sub_account_id = e.sub_account_id;
  IF NOT FOUND THEN RETURN 'none'; END IF;
  IF p_keep AND v_owner IS NOT NULL THEN RETURN 'kept'; END IF;
  SELECT u.id INTO v_pick
  FROM (SELECT DISTINCT m.user_id AS id FROM public.memberships m
        WHERE m.user_id = ANY (coalesce(p_user_ids, '{}')) AND m.agency_id = e.agency_id AND m.status = 'active'
          AND (m.sub_account_id = e.sub_account_id OR m.sub_account_id IS NULL)) u
  ORDER BY (SELECT count(*) FROM public.contacts c WHERE c.sub_account_id = e.sub_account_id AND c.owner_user_id = u.id), random()
  LIMIT 1;
  IF v_pick IS NULL THEN RETURN 'none'; END IF;
  IF v_pick IS DISTINCT FROM v_owner THEN
    UPDATE public.contacts SET owner_user_id = v_pick WHERE id = e.contact_id AND sub_account_id = e.sub_account_id;
  END IF;
  RETURN 'to:' || coalesce((SELECT coalesce(nullif(p.full_name, ''), p.email) FROM public.profiles p WHERE p.id = v_pick), 'a teammate');
END; $$;
--> statement-breakpoint

-- Marks the contact's latest deal in this pipeline (any pipeline when null) open, won, lost or abandoned.
-- Returns 'updated', 'unchanged' or 'none' (no deal).
CREATE FUNCTION app.workflow_set_opportunity_status(p_id uuid, p_pipeline_id uuid, p_status text, p_lost_reason text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; v_opp record;
BEGIN
  IF p_status NOT IN ('open', 'won', 'lost', 'abandoned') THEN RETURN 'none'; END IF;
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id;
  IF NOT FOUND THEN RETURN 'none'; END IF;
  SELECT o.id, o.status::text AS status INTO v_opp FROM public.opportunities o
  WHERE o.contact_id = e.contact_id AND o.sub_account_id = e.sub_account_id AND (p_pipeline_id IS NULL OR o.pipeline_id = p_pipeline_id)
  ORDER BY o.created_at DESC LIMIT 1;
  IF NOT FOUND THEN RETURN 'none'; END IF;
  IF v_opp.status = p_status THEN RETURN 'unchanged'; END IF;
  UPDATE public.opportunities SET status = p_status::public.opportunity_status,
    lost_reason = CASE WHEN p_status = 'lost' THEN nullif(left(btrim(coalesce(p_lost_reason, '')), 500), '') ELSE NULL END
  WHERE id = v_opp.id;
  RETURN 'updated';
END; $$;
--> statement-breakpoint

-- Adds a note to the contact (no author: written by the automation).
CREATE FUNCTION app.workflow_add_note(p_id uuid, p_body text) RETURNS uuid
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
  SELECT e.agency_id, e.sub_account_id, e.contact_id, left(btrim(p_body), 5000)
  FROM public.workflow_enrollments e WHERE e.id = p_id AND btrim(coalesce(p_body, '')) <> ''
  RETURNING id;
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.workflow_field_def(uuid, text), app.workflow_update_field(uuid, text, jsonb), app.workflow_assign_owner(uuid, uuid[], boolean),
  app.workflow_set_opportunity_status(uuid, uuid, text, text), app.workflow_add_note(uuid, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_field_def(uuid, text), app.workflow_update_field(uuid, text, jsonb), app.workflow_assign_owner(uuid, uuid[], boolean),
  app.workflow_set_opportunity_status(uuid, uuid, text, text), app.workflow_add_note(uuid, text) TO app_service;
