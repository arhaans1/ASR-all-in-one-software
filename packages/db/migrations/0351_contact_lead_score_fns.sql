-- Lead score (docs/CONTACTS.md "Lead score"): the "Lead score reached" trigger (its enroll_contact case is in 0315),
-- the lead score in If / else, and the "Change lead score" step.
CREATE INDEX contacts_lead_score_idx ON public.contacts (sub_account_id, lead_score);
--> statement-breakpoint

-- A score that rises past a "Lead score reached" number starts those automations (not while a duplicate merge runs).
CREATE FUNCTION app.on_contact_score() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF coalesce(current_setting('app.merging', true), '') = 'on' OR NEW.lead_score <= OLD.lead_score THEN
    RETURN NULL;
  END IF;
  PERFORM app.enroll_contact(NEW.sub_account_id, NEW.id, 'lead_score_reached', OLD.lead_score::text || ':' || NEW.lead_score::text, NULL);
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_contact_score() FROM public, authenticated, anon;
--> statement-breakpoint
CREATE TRIGGER enroll_on_contact_score AFTER UPDATE OF lead_score ON public.contacts
  FOR EACH ROW WHEN (NEW.lead_score IS DISTINCT FROM OLD.lead_score) EXECUTE FUNCTION app.on_contact_score();
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.workflow_check(p_id uuid, p_kind text, p_tag text, p_field text, p_value text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN p_kind IN ('has_tag', 'missing_tag', 'booked', 'paid', 'replied') THEN app.workflow_condition(p_id, p_kind, p_tag)
    WHEN p_kind = 'has_email' THEN coalesce(trim(c.email), '') <> ''
    WHEN p_kind = 'has_phone' THEN coalesce(trim(c.phone), '') <> ''
    WHEN p_kind IN ('field_equals', 'field_not_empty', 'field_at_least') THEN (
      WITH v AS (
        SELECT CASE p_field
          WHEN 'first_name' THEN to_jsonb(c.first_name) WHEN 'last_name' THEN to_jsonb(c.last_name)
          WHEN 'email' THEN to_jsonb(c.email) WHEN 'phone' THEN to_jsonb(c.phone)
          WHEN 'company_name' THEN to_jsonb(c.company_name) WHEN 'source' THEN to_jsonb(c.source)
          WHEN 'lead_score' THEN to_jsonb(c.lead_score)
          ELSE c.custom_fields -> p_field END AS j
      )
      SELECT CASE
        WHEN p_kind = 'field_not_empty' THEN coalesce(
          CASE jsonb_typeof(v.j) WHEN 'array' THEN jsonb_array_length(v.j) > 0 WHEN 'null' THEN false ELSE trim(v.j #>> '{}') <> '' END, false)
        -- Numbers: the field's value is at least the given number (e.g. webinar_watch_minutes >= 30).
        WHEN p_kind = 'field_at_least' THEN CASE WHEN trim(coalesce(v.j #>> '{}', '')) ~ '^-?[0-9]+(\.[0-9]+)?$' AND trim(coalesce(p_value, '')) ~ '^-?[0-9]+(\.[0-9]+)?$'
          THEN trim(v.j #>> '{}')::numeric >= trim(p_value)::numeric ELSE false END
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

-- "Change lead score": add, take away or set (kept within ±1,000,000,000). Returns the new score.
CREATE FUNCTION app.workflow_adjust_score(p_id uuid, p_mode text, p_amount int) RETURNS int
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.contacts c SET lead_score = greatest(-1000000000, least(1000000000, CASE p_mode
      WHEN 'set' THEN p_amount::bigint
      WHEN 'subtract' THEN c.lead_score::bigint - abs(p_amount)
      ELSE c.lead_score::bigint + abs(p_amount) END))::int
  FROM public.workflow_enrollments e
  WHERE e.id = p_id AND c.id = e.contact_id
  RETURNING c.lead_score;
$$;
--> statement-breakpoint

-- {{contact.lead_score}} in a run's steps.
CREATE FUNCTION app.workflow_lead_score(p_id uuid) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.lead_score FROM public.workflow_enrollments e JOIN public.contacts c ON c.id = e.contact_id WHERE e.id = p_id;
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.workflow_adjust_score(uuid, text, int), app.workflow_lead_score(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_adjust_score(uuid, text, int), app.workflow_lead_score(uuid) TO app_service;
