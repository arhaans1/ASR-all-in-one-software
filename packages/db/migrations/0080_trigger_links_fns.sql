-- Trigger links (tracked links that start automations) and date-based automation triggers.

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.trigger_links FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.trigger_links FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.trigger_links ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY trigger_links_select ON public.trigger_links FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'automations'));
--> statement-breakpoint
CREATE POLICY trigger_links_write ON public.trigger_links FOR ALL TO authenticated
  USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
-- Clicks are recorded only by the server (app.trigger_link_click); the team can read them.
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.trigger_link_clicks FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.trigger_link_clicks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY trigger_link_clicks_select ON public.trigger_link_clicks FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'automations'));
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON public.trigger_link_clicks FROM authenticated, anon;
--> statement-breakpoint

-- "Trigger link clicked" joins the triggers enroll_contact knows (narrowed to one link or any).
CREATE OR REPLACE FUNCTION app.enroll_contact(p_sub_account_id uuid, p_contact_id uuid, p_type text, p_ref text, p_tag text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record;
BEGIN
  -- The same event may complete other runs first (exit goals).
  PERFORM app.exit_workflows(p_sub_account_id, p_contact_id, p_type, p_tag);
  FOR r IN
    SELECT w.id, w.agency_id FROM public.workflows w
    WHERE w.sub_account_id = p_sub_account_id AND w.status = 'active' AND w.trigger ->> 'type' = p_type
      AND CASE p_type
        WHEN 'form_submitted' THEN coalesce(w.trigger ->> 'formId', '') IN ('', p_ref)
        WHEN 'appointment_booked' THEN coalesce(w.trigger ->> 'calendarId', '') IN ('', p_ref)
        WHEN 'order_paid' THEN coalesce(w.trigger ->> 'productId', '') IN ('', p_ref)
        WHEN 'tag_added' THEN lower(w.trigger ->> 'tag') = lower(p_tag)
        WHEN 'webinar_registered' THEN coalesce(w.trigger ->> 'webinarId', '') IN ('', p_ref)
        WHEN 'webinar_attended' THEN coalesce(w.trigger ->> 'webinarId', '') IN ('', p_ref)
        WHEN 'webinar_missed' THEN coalesce(w.trigger ->> 'webinarId', '') IN ('', p_ref)
        WHEN 'webinar_offer_clicked' THEN coalesce(w.trigger ->> 'webinarId', '') IN ('', p_ref)
        WHEN 'trigger_link_clicked' THEN coalesce(w.trigger ->> 'linkId', '') IN ('', p_ref)
        ELSE true END
  LOOP
    WITH ins AS (
      INSERT INTO public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id)
      VALUES (r.agency_id, p_sub_account_id, r.id, p_contact_id)
      ON CONFLICT (workflow_id, contact_id) WHERE status = 'active' DO NOTHING
      RETURNING id
    )
    INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, kind, detail)
    SELECT r.agency_id, p_sub_account_id, r.id, ins.id, p_contact_id, 'enrolled', p_type FROM ins;
  END LOOP;
END;
$$;
--> statement-breakpoint

-- ── Server-only (app_service) ────────────────────────────────────────────────────────

-- The sub-account's links (slug → id) for filling {{trigger_link.<slug>}} in messages.
CREATE FUNCTION app.trigger_links_for(p_sub_account_id uuid)
RETURNS TABLE (id uuid, slug text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT l.id, l.slug FROM public.trigger_links l WHERE l.sub_account_id = p_sub_account_id;
$$;
--> statement-breakpoint
-- A click (the app has checked the signed link): records it, notes it on the contact, starts
-- "Trigger link clicked" workflows, and returns where to send the visitor. p_contact_id may be
-- null (a click without a contact, e.g. a link shared on a page).
CREATE FUNCTION app.trigger_link_click(p_link_id uuid, p_contact_id uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE l record; v_contact uuid;
BEGIN
  SELECT * INTO l FROM public.trigger_links WHERE id = p_link_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT c.id INTO v_contact FROM public.contacts c WHERE c.id = p_contact_id AND c.sub_account_id = l.sub_account_id;
  INSERT INTO public.trigger_link_clicks (agency_id, sub_account_id, link_id, contact_id) VALUES (l.agency_id, l.sub_account_id, l.id, v_contact);
  IF v_contact IS NOT NULL THEN
    -- One note per contact and link a day is enough (this click is already counted).
    IF (SELECT count(*) FROM public.trigger_link_clicks k WHERE k.link_id = l.id AND k.contact_id = v_contact AND k.clicked_at > now() - interval '1 day') = 1 THEN
      INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
      VALUES (l.agency_id, l.sub_account_id, v_contact, left('Clicked the link "' || l.name || '"', 500));
    END IF;
    PERFORM app.enroll_contact(l.sub_account_id, v_contact, 'trigger_link_clicked', l.id::text, NULL);
  END IF;
  RETURN l.destination_url;
END; $$;
--> statement-breakpoint
-- Date reminders: once a day per workflow (from the chosen local hour), enrolls contacts whose date
-- field is `offsetDays` away (e.g. -1 = the day before), every year when `annual`.
CREATE FUNCTION app.run_date_triggers() RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE w record; v_today date; v_target date; v_n int := 0; v_added int;
BEGIN
  FOR w IN
    SELECT wf.*, s.timezone FROM public.workflows wf JOIN public.sub_accounts s ON s.id = wf.sub_account_id
    WHERE wf.status = 'active' AND wf.trigger ->> 'type' = 'date_reminder'
      AND coalesce(wf.trigger ->> 'field', '') ~ '^[a-z0-9_]{1,60}$'
      AND (wf.date_checked_on IS NULL OR wf.date_checked_on < (now() AT TIME ZONE s.timezone)::date)
      AND extract(hour FROM now() AT TIME ZONE s.timezone) >= least(greatest(coalesce((wf.trigger ->> 'hour')::int, 9), 0), 23)
    FOR UPDATE OF wf SKIP LOCKED
  LOOP
    v_today := (now() AT TIME ZONE w.timezone)::date;
    -- Fire on date + offset, so the date we look for is today - offset.
    v_target := v_today - least(greatest(coalesce((w.trigger ->> 'offsetDays')::int, 0), -365), 365);
    UPDATE public.workflows SET date_checked_on = v_today WHERE id = w.id;
    WITH matched AS (
      SELECT c.id FROM public.contacts c
      WHERE c.sub_account_id = w.sub_account_id
        AND c.custom_fields ->> (w.trigger ->> 'field') ~ '^\d{4}-\d{2}-\d{2}$'
        AND CASE WHEN coalesce((w.trigger ->> 'annual')::boolean, false) THEN
              to_char((c.custom_fields ->> (w.trigger ->> 'field'))::date, 'MM-DD') = to_char(v_target, 'MM-DD')
              -- 29 February birthdays count on 28 February in other years.
              OR (to_char((c.custom_fields ->> (w.trigger ->> 'field'))::date, 'MM-DD') = '02-29' AND to_char(v_target, 'MM-DD') = '02-28'
                  AND extract(day FROM (date_trunc('year', v_target) + interval '2 months' - interval '1 day')) = 28)
            ELSE (c.custom_fields ->> (w.trigger ->> 'field'))::date = v_target END
    ), ins AS (
      INSERT INTO public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id)
      SELECT w.agency_id, w.sub_account_id, w.id, m.id FROM matched m
      ON CONFLICT (workflow_id, contact_id) WHERE status = 'active' DO NOTHING
      RETURNING id, contact_id
    ), ev AS (
      INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, kind, detail)
      SELECT w.agency_id, w.sub_account_id, w.id, ins.id, ins.contact_id, 'enrolled', 'date_reminder' FROM ins
      RETURNING 1
    )
    SELECT count(*) INTO v_added FROM ev;
    v_n := v_n + v_added;
  END LOOP;
  RETURN v_n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.trigger_links_for(uuid), app.trigger_link_click(uuid, uuid), app.run_date_triggers() FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.trigger_links_for(uuid), app.trigger_link_click(uuid, uuid), app.run_date_triggers() TO app_service;
