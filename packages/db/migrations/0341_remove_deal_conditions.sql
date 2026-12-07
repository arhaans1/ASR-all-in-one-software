-- Automations (GHL parity):
--  * If / else conditions "they have access to a community" (has_community) and "they have a deal that's open / won /
--    lost / abandoned" (deal_status, optionally in one pipeline). workflow_check is 0334's plus these two branches.
--  * Step "Remove deal" (app.workflow_remove_opportunity): deletes the contact's latest deal, or all of them (up to 50),
--    in a pipeline or any, optionally only open ones; as "Delete" on the deal. Returns how many were removed.
CREATE OR REPLACE FUNCTION app.workflow_check(p_id uuid, p_kind text, p_tag text, p_field text, p_value text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN p_kind IN ('has_tag', 'missing_tag', 'booked', 'paid', 'replied') THEN app.workflow_condition(p_id, p_kind, p_tag)
    -- They opened / clicked an email this run of the automation sent (p_field = its "Send email" step id; '' = any).
    WHEN p_kind IN ('opened_email', 'clicked_email') THEN app.workflow_email_engaged(p_id, p_kind, p_field)
    WHEN p_kind = 'has_email' THEN coalesce(trim(c.email), '') <> ''
    WHEN p_kind = 'has_phone' THEN coalesce(trim(c.phone), '') <> ''
    -- Do not disturb on for a channel (p_field 'email' / 'whatsapp'; 'any' = either).
    WHEN p_kind = 'dnd_on' THEN CASE WHEN p_field = 'any' THEN cardinality(c.dnd_channels) > 0 ELSE p_field = ANY (c.dnd_channels) END
    -- An open deal in the stage (p_field = the stage id).
    WHEN p_kind = 'in_stage' THEN EXISTS (SELECT 1 FROM public.opportunities o
      WHERE o.contact_id = c.id AND o.sub_account_id = e.sub_account_id AND o.stage_id::text = p_field AND o.status = 'open')
    -- Access to the course right now (p_field = the course id; bought, given by the team, a bundle or an automation).
    WHEN p_kind = 'has_course' THEN EXISTS (SELECT 1 FROM public.course_enrollments ce
      WHERE ce.contact_id = c.id AND ce.sub_account_id = e.sub_account_id AND ce.course_id::text = p_field AND ce.status = 'active')
    -- An active membership of the community (p_field = the community id), 0341.
    WHEN p_kind = 'has_community' THEN EXISTS (SELECT 1 FROM public.community_members cm
      WHERE cm.contact_id = c.id AND cm.sub_account_id = e.sub_account_id AND cm.community_id::text = p_field AND cm.status = 'active')
    -- A deal with the status (p_value = open / won / lost / abandoned) in the pipeline (p_field = its id; '' = any), 0341.
    WHEN p_kind = 'deal_status' THEN EXISTS (SELECT 1 FROM public.opportunities o
      WHERE o.contact_id = c.id AND o.sub_account_id = e.sub_account_id AND (coalesce(p_field, '') = '' OR o.pipeline_id::text = p_field)
        AND o.status::text = p_value)
    WHEN p_kind IN ('field_equals', 'field_not_empty', 'field_at_least', 'field_contains') THEN (
      WITH v AS (
        SELECT CASE p_field
          WHEN 'first_name' THEN to_jsonb(c.first_name) WHEN 'last_name' THEN to_jsonb(c.last_name)
          WHEN 'email' THEN to_jsonb(c.email) WHEN 'phone' THEN to_jsonb(c.phone)
          WHEN 'company_name' THEN to_jsonb(c.company_name) WHEN 'source' THEN to_jsonb(c.source)
          -- The lead score (0351, applied to prod ahead of its merge), read by name so this works with or without the
          -- column; kept here so this copy doesn't drop it.
          WHEN 'lead_score' THEN to_jsonb(c) -> 'lead_score'
          ELSE c.custom_fields -> p_field END AS j
      )
      SELECT CASE
        WHEN p_kind = 'field_not_empty' THEN coalesce(
          CASE jsonb_typeof(v.j) WHEN 'array' THEN jsonb_array_length(v.j) > 0 WHEN 'null' THEN false ELSE trim(v.j #>> '{}') <> '' END, false)
        -- Numbers: the field's value is at least the given number (e.g. webinar_watch_minutes >= 30).
        WHEN p_kind = 'field_at_least' THEN CASE WHEN trim(coalesce(v.j #>> '{}', '')) ~ '^-?[0-9]+(\.[0-9]+)?$' AND trim(coalesce(p_value, '')) ~ '^-?[0-9]+(\.[0-9]+)?$'
          THEN trim(v.j #>> '{}')::numeric >= trim(p_value)::numeric ELSE false END
        -- Text contains (any case); for a multi-choice field, one of its choices does.
        WHEN p_kind = 'field_contains' THEN trim(coalesce(p_value, '')) <> '' AND CASE WHEN jsonb_typeof(v.j) = 'array'
          THEN EXISTS (SELECT 1 FROM jsonb_array_elements_text(v.j) x WHERE strpos(lower(x), lower(trim(p_value))) > 0)
          ELSE strpos(lower(coalesce(v.j #>> '{}', '')), lower(trim(p_value))) > 0 END
        -- Yes / no fields: "yes", "true" or "1" match a ticked box; "no", "false" or "0" an unticked one.
        WHEN jsonb_typeof(v.j) = 'boolean' THEN (v.j #>> '{}')::boolean = (lower(trim(coalesce(p_value, ''))) IN ('yes', 'true', '1', 'y'))
        WHEN jsonb_typeof(v.j) = 'array' THEN EXISTS (SELECT 1 FROM jsonb_array_elements_text(v.j) x WHERE lower(trim(x)) = lower(trim(coalesce(p_value, ''))))
        ELSE lower(trim(coalesce(v.j #>> '{}', ''))) = lower(trim(coalesce(p_value, '')))
      END FROM v)
    ELSE false END
  FROM public.workflow_enrollments e
  JOIN public.contacts c ON c.id = e.contact_id
  WHERE e.id = p_id;
$$;
--> statement-breakpoint
CREATE FUNCTION app.workflow_remove_opportunity(p_id uuid, p_pipeline_id uuid, p_all boolean, p_open_only boolean) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; v_n int;
BEGIN
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id;
  IF NOT FOUND THEN RETURN 0; END IF;
  WITH pick AS (
    SELECT o.id FROM public.opportunities o
    WHERE o.contact_id = e.contact_id AND o.sub_account_id = e.sub_account_id
      AND (p_pipeline_id IS NULL OR o.pipeline_id = p_pipeline_id)
      AND (NOT p_open_only OR o.status = 'open')
    ORDER BY o.created_at DESC, o.id DESC
    LIMIT CASE WHEN p_all THEN 50 ELSE 1 END
  ), del AS (
    DELETE FROM public.opportunities o USING pick WHERE o.id = pick.id RETURNING 1
  )
  SELECT count(*) INTO v_n FROM del;
  RETURN v_n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_remove_opportunity(uuid, uuid, boolean, boolean) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_remove_opportunity(uuid, uuid, boolean, boolean) TO app_service;
