-- "Custom object record" automation trigger (docs/AUTOMATIONS-MCP.md "Custom object record"; GoHighLevel's custom
-- object triggers). A record of one object (or any) linked to a contact ("added": created with the contact, imported
-- with a contact column, or the contact linked later) or a linked record's name / field values changing ("changed",
-- optionally only one field; "$name" is the record's name) starts the account's active automations with this trigger
-- for each linked contact. Steps can use {{record.*}}.

CREATE FUNCTION app.object_record_enroll(p_record uuid, p_contact uuid, p_event text, p_changed text[]) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  rec record;
  r record;
BEGIN
  SELECT cr.sub_account_id, cr.object_id INTO rec FROM public.custom_object_records cr WHERE cr.id = p_record;
  IF NOT FOUND THEN RETURN; END IF;
  FOR r IN
    SELECT w.id, w.agency_id FROM public.workflows w
    WHERE w.sub_account_id = rec.sub_account_id AND w.status = 'active' AND w.trigger ->> 'type' = 'object_record'
      AND coalesce(w.trigger ->> 'objectId', '') IN ('', rec.object_id::text)
      AND coalesce(w.trigger ->> 'event', 'added') = p_event
      AND (p_event <> 'changed' OR coalesce(w.trigger ->> 'field', '') = '' OR (w.trigger ->> 'field') = ANY (p_changed))
  LOOP
    WITH ins AS (
      INSERT INTO public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id)
      VALUES (r.agency_id, rec.sub_account_id, r.id, p_contact)
      ON CONFLICT (workflow_id, contact_id) WHERE status = 'active' DO NOTHING
      RETURNING id
    )
    INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, kind, detail)
    SELECT r.agency_id, rec.sub_account_id, r.id, ins.id, p_contact, 'enrolled', 'object_record' FROM ins;
  END LOOP;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.object_record_enroll(uuid, uuid, text, text[]) FROM public, anon, authenticated;
--> statement-breakpoint

CREATE FUNCTION app.on_object_record_linked() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.workflows w
    WHERE w.sub_account_id = NEW.sub_account_id AND w.status = 'active' AND w.trigger ->> 'type' = 'object_record') THEN
    PERFORM app.object_record_enroll(NEW.record_id, NEW.contact_id, 'added', '{}'::text[]);
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_object_record_linked() FROM public;
--> statement-breakpoint
CREATE TRIGGER custom_object_record_contacts_enroll AFTER INSERT ON public.custom_object_record_contacts
FOR EACH ROW EXECUTE FUNCTION app.on_object_record_linked();
--> statement-breakpoint

CREATE FUNCTION app.on_object_record_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_changed text[];
  c record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.workflows w
    WHERE w.sub_account_id = NEW.sub_account_id AND w.status = 'active' AND w.trigger ->> 'type' = 'object_record'
      AND w.trigger ->> 'event' = 'changed') THEN
    RETURN NULL;
  END IF;
  SELECT coalesce(array_agg(k ORDER BY k), '{}'::text[]) INTO v_changed
  FROM (SELECT jsonb_object_keys(NEW.values) AS k UNION SELECT jsonb_object_keys(OLD.values)) keys
  WHERE (NEW.values -> k) IS DISTINCT FROM (OLD.values -> k);
  IF NEW.name IS DISTINCT FROM OLD.name THEN v_changed := v_changed || '$name'::text; END IF;
  IF cardinality(v_changed) = 0 THEN RETURN NULL; END IF;
  FOR c IN SELECT l.contact_id FROM public.custom_object_record_contacts l WHERE l.record_id = NEW.id LOOP
    PERFORM app.object_record_enroll(NEW.id, c.contact_id, 'changed', v_changed);
  END LOOP;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_object_record_changed() FROM public;
--> statement-breakpoint
CREATE TRIGGER custom_object_records_enroll AFTER UPDATE OF name, values ON public.custom_object_records
FOR EACH ROW EXECUTE FUNCTION app.on_object_record_changed();
--> statement-breakpoint

-- {{record.*}} in a run: the contact's most recently linked or changed record (of the trigger's object, when it names
-- one): its name, object name, and field values with the object's field definitions (formatted in the app).
CREATE FUNCTION app.workflow_record_context(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('name', r.name, 'object', o.name, 'values', r.values, 'fields', o.fields)
  FROM public.workflow_enrollments we
  JOIN public.workflows w ON w.id = we.workflow_id
  JOIN public.custom_object_record_contacts l ON l.contact_id = we.contact_id AND l.sub_account_id = we.sub_account_id
  JOIN public.custom_object_records r ON r.id = l.record_id
  JOIN public.custom_objects o ON o.id = r.object_id
  WHERE we.id = p_id
    AND (w.trigger ->> 'type' IS DISTINCT FROM 'object_record' OR coalesce(w.trigger ->> 'objectId', '') IN ('', r.object_id::text))
  ORDER BY greatest(r.updated_at, l.created_at) DESC, r.id
  LIMIT 1;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_record_context(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_record_context(uuid) TO app_service;
