-- Automation step "Create or update custom object record" (docs/AUTOMATIONS-MCP.md "save_object_record"; GoHighLevel's
-- custom object actions). Run by the automations runner (app_service): it reads the object's fields and the contact's
-- latest linked record of it, checks the values in the app like the record form does, then saves the record (only an
-- object of the run's own account) and links it to the contact.

-- The object's fields and the contact's latest linked record of it (null record when they have none); null when the
-- object isn't one of the run's account's.
CREATE FUNCTION app.workflow_object_target(p_id uuid, p_object uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('fields', o.fields, 'record', (
    SELECT jsonb_build_object('id', r.id, 'name', r.name, 'values', r.values)
    FROM public.custom_object_record_contacts l
    JOIN public.custom_object_records r ON r.id = l.record_id
    WHERE l.contact_id = e.contact_id AND l.sub_account_id = e.sub_account_id AND r.object_id = o.id
    ORDER BY greatest(r.updated_at, l.created_at) DESC, r.id
    LIMIT 1))
  FROM public.workflow_enrollments e
  JOIN public.custom_objects o ON o.id = p_object AND o.sub_account_id = e.sub_account_id
  WHERE e.id = p_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_object_target(uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_object_target(uuid, uuid) TO app_service;
--> statement-breakpoint

-- Adds a record (p_record null; needs a name) or updates one of the object (p_record; an empty name keeps its name),
-- setting `values` (already checked by the app), and links it to the run's contact. Returns the record id, or null when
-- nothing was saved.
CREATE FUNCTION app.workflow_save_object_record(p_id uuid, p_object uuid, p_record uuid, p_name text, p_values jsonb) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e record;
  v_name text := left(btrim(coalesce(p_name, '')), 200);
  v_values jsonb := coalesce(p_values, '{}'::jsonb);
  v_id uuid;
BEGIN
  IF jsonb_typeof(v_values) <> 'object' THEN RETURN NULL; END IF;
  SELECT we.agency_id, we.sub_account_id, we.contact_id INTO e FROM public.workflow_enrollments we WHERE we.id = p_id;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.custom_objects o WHERE o.id = p_object AND o.sub_account_id = e.sub_account_id) THEN
    RETURN NULL;
  END IF;
  IF p_record IS NULL THEN
    IF v_name = '' THEN RETURN NULL; END IF;
    INSERT INTO public.custom_object_records (agency_id, sub_account_id, object_id, name, values)
    VALUES (e.agency_id, e.sub_account_id, p_object, v_name, v_values)
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.custom_object_records r
    SET name = CASE WHEN v_name = '' THEN r.name ELSE v_name END, values = v_values
    WHERE r.id = p_record AND r.object_id = p_object AND r.sub_account_id = e.sub_account_id
    RETURNING r.id INTO v_id;
    IF v_id IS NULL THEN RETURN NULL; END IF;
  END IF;
  INSERT INTO public.custom_object_record_contacts (agency_id, sub_account_id, record_id, contact_id)
  VALUES (e.agency_id, e.sub_account_id, v_id, e.contact_id)
  ON CONFLICT DO NOTHING;
  RETURN v_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_save_object_record(uuid, uuid, uuid, text, jsonb) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_save_object_record(uuid, uuid, uuid, text, jsonb) TO app_service;
