-- Round robin lead assignment (docs/CALENDARS.md "Assigning the lead"). When a booking on a round robin calendar is
-- booked (a booking page booking, a paid booking once its payment confirms, or a move that goes to another member),
-- the booked team member is added to the contact's people (contact_assignees) and, per the calendar's "Assign the lead"
-- setting, becomes the contact's owner and the owner of its open deal. So a rep who sees only what's assigned to them
-- (data scope "assigned") sees the lead, its deal and its conversations, not just the appointment.

ALTER TABLE public.calendars ADD CONSTRAINT calendars_lead_pipeline_fk FOREIGN KEY (lead_pipeline_id, sub_account_id)
  REFERENCES public.pipelines (id, sub_account_id) ON DELETE SET NULL (lead_pipeline_id);
--> statement-breakpoint

-- Gives a booking's lead to its team member. p_previous_user: who had the booking before (a move to another member),
-- whose ownership passes on even when the setting is "only if the contact has no owner yet".
CREATE FUNCTION app.assign_booking_lead(p_appointment_id uuid, p_previous_user uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  a record;
  c record;
  ct record;
  v_user uuid;
  v_name text;
  v_owner_name text;
  v_owner boolean := false;
  v_added int := 0;
  v_deals int := 0;
  v_parts text[] := '{}';
BEGIN
  SELECT * INTO a FROM public.appointments WHERE id = p_appointment_id;
  IF NOT FOUND OR a.status <> 'booked' OR a.contact_id IS NULL OR a.assigned_user_id IS NULL THEN RETURN; END IF;
  SELECT * INTO c FROM public.calendars WHERE id = a.calendar_id;
  IF NOT FOUND OR c.kind <> 'round_robin' OR c.assign_lead = 'off' THEN RETURN; END IF;
  v_user := a.assigned_user_id;
  SELECT x.id, x.owner_user_id INTO ct FROM public.contacts x WHERE x.id = a.contact_id AND x.sub_account_id = a.sub_account_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  -- The contact's owner: always, or when it has none (or it was the member who had the booking before).
  IF ct.owner_user_id IS DISTINCT FROM v_user
     AND (c.assign_lead = 'always' OR ct.owner_user_id IS NULL OR ct.owner_user_id = p_previous_user) THEN
    UPDATE public.contacts SET owner_user_id = v_user WHERE id = ct.id;
    v_owner := true;
  END IF;

  -- The contact's people: the member is added (so they see the lead whoever owns it); a member who lost the booking to
  -- a move loses the place this gave them (not one given by hand).
  IF p_previous_user IS NOT NULL AND p_previous_user <> v_user THEN
    DELETE FROM public.contact_assignees WHERE contact_id = ct.id AND user_id = p_previous_user AND assignment_role = 'round_robin';
  END IF;
  INSERT INTO public.contact_assignees (contact_id, agency_id, sub_account_id, user_id, assignment_role)
  VALUES (ct.id, a.agency_id, a.sub_account_id, v_user, 'round_robin')
  ON CONFLICT (contact_id, user_id) DO NOTHING;
  GET DIAGNOSTICS v_added = ROW_COUNT;

  -- The open deal on the calendar's pipeline (any pipeline when it has none), with the same rule as the contact.
  UPDATE public.opportunities o SET owner_user_id = v_user
  WHERE o.contact_id = ct.id AND o.sub_account_id = a.sub_account_id AND o.status = 'open'
    AND (c.lead_pipeline_id IS NULL OR o.pipeline_id = c.lead_pipeline_id)
    AND o.owner_user_id IS DISTINCT FROM v_user
    AND (c.assign_lead = 'always' OR o.owner_user_id IS NULL OR o.owner_user_id = p_previous_user);
  GET DIAGNOSTICS v_deals = ROW_COUNT;

  IF NOT v_owner AND v_added = 0 AND v_deals = 0 THEN RETURN; END IF;
  SELECT coalesce(nullif(p.full_name, ''), p.email, 'A team member') INTO v_name FROM public.profiles p WHERE p.id = v_user;
  IF v_owner THEN v_parts := v_parts || 'the contact''s owner'::text;
  ELSIF v_added > 0 THEN v_parts := v_parts || 'assigned to this contact'::text;
  END IF;
  IF v_deals > 0 THEN
    v_parts := v_parts || ('the owner of ' || v_deals || ' open deal' || CASE WHEN v_deals = 1 THEN '' ELSE 's' END);
  END IF;
  IF NOT v_owner AND ct.owner_user_id IS NOT NULL THEN
    SELECT coalesce(nullif(p.full_name, ''), p.email) INTO v_owner_name FROM public.profiles p WHERE p.id = ct.owner_user_id;
  END IF;
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
  VALUES (a.agency_id, a.sub_account_id, ct.id,
    left('Round robin: ' || coalesce(v_name, 'A team member') || ' is now ' || array_to_string(v_parts, ' and ')
      || ' (booked on "' || c.name || '")'
      || CASE WHEN v_owner_name IS NOT NULL THEN '. The owner stays ' || v_owner_name ELSE '' END || '.', 4000));
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.assign_booking_lead(uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint

-- A booking on a round robin calendar is booked, or goes to another member: its lead goes to that member. A problem
-- here never stops the booking.
CREATE FUNCTION app.on_appointment_assign_lead() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.status <> 'booked' OR NEW.assigned_user_id IS NULL OR NEW.contact_id IS NULL THEN RETURN NULL; END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'booked' AND OLD.assigned_user_id IS NOT DISTINCT FROM NEW.assigned_user_id
     AND OLD.contact_id IS NOT DISTINCT FROM NEW.contact_id THEN
    RETURN NULL;
  END IF;
  BEGIN
    PERFORM app.assign_booking_lead(NEW.id,
      CASE WHEN TG_OP = 'UPDATE' AND OLD.status = 'booked' AND OLD.contact_id IS NOT DISTINCT FROM NEW.contact_id THEN OLD.assigned_user_id END);
  EXCEPTION WHEN others THEN
    RAISE WARNING 'lead for appointment % not assigned: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_appointment_assign_lead() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER appointment_assign_lead AFTER INSERT OR UPDATE OF status, assigned_user_id, contact_id ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION app.on_appointment_assign_lead();
--> statement-breakpoint

-- The deal a booking leads to (an automation's "Create deal" after "Appointment booked", or one added soon after
-- without an owner): it gets the member of the contact's latest round robin booking (in the last day) when that
-- calendar assigns leads and the deal is on its pipeline (or it has none).
CREATE FUNCTION app.opportunity_booking_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_user uuid;
BEGIN
  IF NEW.owner_user_id IS NOT NULL OR NEW.status <> 'open' THEN RETURN NEW; END IF;
  SELECT a.assigned_user_id INTO v_user
  FROM public.appointments a
  JOIN public.calendars c ON c.id = a.calendar_id
  WHERE a.contact_id = NEW.contact_id AND a.sub_account_id = NEW.sub_account_id AND a.status = 'booked'
    AND a.assigned_user_id IS NOT NULL AND c.kind = 'round_robin' AND c.assign_lead <> 'off'
    AND (c.lead_pipeline_id IS NULL OR c.lead_pipeline_id = NEW.pipeline_id)
    AND greatest(a.created_at, coalesce(a.rescheduled_at, a.created_at)) > now() - interval '1 day'
  ORDER BY greatest(a.created_at, coalesce(a.rescheduled_at, a.created_at)) DESC
  LIMIT 1;
  IF v_user IS NOT NULL THEN NEW.owner_user_id := v_user; END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.opportunity_booking_owner() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER opportunity_booking_owner BEFORE INSERT ON public.opportunities
  FOR EACH ROW EXECUTE FUNCTION app.opportunity_booking_owner();
