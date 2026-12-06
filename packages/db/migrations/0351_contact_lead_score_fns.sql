-- Lead score (docs/CONTACTS.md "Lead score"): the "Lead score reached" trigger (its enroll_contact case is in 0315),
-- and the "Change lead score" step (the lead score in If / else is in 0317's workflow_check).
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
