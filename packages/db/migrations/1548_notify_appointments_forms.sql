-- Alerts about bookings and form submissions (docs/PUSH.md "Appointments and forms"). The list comes from
-- packages/core/src/notification-types.ts (packages/core/scripts/notification-types-seed.ts prints it).
INSERT INTO public.notification_types (key, push, email, in_app) VALUES
  ('message_whatsapp', true, false, true),
  ('message_email', true, false, true),
  ('message_social', true, false, true),
  ('message_other', true, false, true),
  ('appointment_booked', true, false, true),
  ('appointment_rescheduled', true, false, true),
  ('appointment_cancelled', true, false, true),
  ('appointment_no_show', true, false, true),
  ('form_submitted', true, false, true),
  ('note_mention', true, true, true),
  ('doc_mention', true, true, true),
  ('doc_comment', true, true, true),
  ('social_approval_requested', true, true, true),
  ('social_approval_decided', true, true, true),
  ('social_post_failed', true, true, true),
  ('assignment_submitted', true, true, true),
  ('community_reward', true, true, true),
  ('whatsapp_qr_unlinked', true, true, true),
  ('intake_submitted', true, false, true),
  ('onboarding_complete', true, true, true)
ON CONFLICT (key) DO UPDATE SET push = excluded.push, email = excluded.email, in_app = excluded.in_app;
--> statement-breakpoint
-- Who hears about something in a client account, by the same rules as contacts' messages (1536): people on that very
-- account, who may see it (p_key / p_module), not while it's paused or locked for onboarding.
--   p_named: only these people (a contact's owner and assignees). Null: everyone on the account with the permission.
--   p_hosts: people a booking is with, who also hear when they only work in the account through the agency.
--   p_owners: the account's owners too. When nobody else is found they're told anyway, so nothing goes unheard.
CREATE FUNCTION app.account_alert_recipients(p_sub_account uuid, p_key text, p_module text, p_named uuid[], p_hosts uuid[], p_owners boolean)
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $$
  WITH people AS (
    SELECT m.user_id, r.key = 'sub_owner' AND m.sub_account_id = s.id AS is_owner,
      m.user_id = ANY (coalesce(p_hosts, '{}'::uuid[])) AS is_host,
      m.sub_account_id = s.id OR EXISTS (SELECT 1 FROM public.sub_account_members sm WHERE sm.sub_account_id = s.id AND sm.user_id = m.user_id) AS on_account,
      m.data_scope
    FROM public.sub_accounts s
    JOIN public.agencies ag ON ag.id = s.agency_id AND ag.deleted_at IS NULL AND (ag.billing_paused_at IS NULL OR ag.billing_paused_at > now())
    JOIN public.memberships m ON m.agency_id = s.agency_id AND m.status = 'active' AND (m.sub_account_id IS NULL OR m.sub_account_id = s.id)
    JOIN public.roles r ON r.id = m.role_id
    WHERE s.id = p_sub_account AND s.status = 'active' AND s.deleted_at IS NULL
      AND (m.sub_account_id IS NULL OR (coalesce(s.billing_paused_at > now(), true)
        AND NOT (s.onboarding_lock = 'locked' AND s.kind = 'client' AND s.management = 'managed')))
      AND app.key_features_enabled(s.id, p_key, p_module)
      AND app.membership_grants(m.id, p_key)
      AND NOT app.client_hidden_from(s.id, m.user_id)),
  picked AS (
    SELECT p.user_id FROM people p
    WHERE p.is_host OR (p.on_account AND CASE WHEN p_named IS NULL THEN p.data_scope = 'all' ELSE p.user_id = ANY (p_named) END))
  SELECT user_id FROM picked
  UNION
  SELECT p.user_id FROM people p WHERE p.is_owner AND (p_owners OR NOT EXISTS (SELECT 1 FROM picked));
$$;
--> statement-breakpoint
-- One alert each. Whoever did it isn't told about their own work.
CREATE FUNCTION app.add_account_alerts(p_agency uuid, p_sub_account uuid, p_users uuid[], p_kind text, p_title text, p_body text, p_link text)
RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path TO ''
AS $$
  INSERT INTO public.team_notifications (agency_id, sub_account_id, user_id, kind, title, body, link)
  SELECT p_agency, p_sub_account, u, p_kind, left(p_title, 200), left(p_body, 2000), p_link
  FROM (SELECT DISTINCT unnest(p_users) AS u) x
  WHERE u IS NOT NULL AND u IS DISTINCT FROM auth.uid();
$$;
--> statement-breakpoint
CREATE FUNCTION app.contact_alert_name(p_contact uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $$
  SELECT left(coalesce(nullif(trim(concat_ws(' ', c.first_name, c.last_name)), ''), c.email, c.phone), 120) FROM public.contacts c WHERE c.id = p_contact;
$$;
--> statement-breakpoint
-- Booked (or its payment went through), moved, cancelled, no-show. The host (everyone, on a collective calendar) and the
-- contact's owner and assignees hear. It never stops the booking itself.
CREATE FUNCTION app.appointment_alert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $$
DECLARE
  cal record;
  v_kind text;
  v_title text;
  v_when text;
  v_name text;
  v_hosts uuid[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'booked' THEN v_kind := 'appointment_booked'; END IF;
  ELSIF NEW.status = 'booked' AND OLD.status = 'pending_payment' THEN v_kind := 'appointment_booked';
  ELSIF NEW.status = 'booked' AND OLD.status = 'booked' AND NEW.starts_at IS DISTINCT FROM OLD.starts_at THEN v_kind := 'appointment_rescheduled';
  ELSIF NEW.status = 'cancelled' AND OLD.status = 'booked' THEN v_kind := 'appointment_cancelled';
  ELSIF NEW.status = 'no_show' AND OLD.status <> 'no_show' THEN v_kind := 'appointment_no_show';
  END IF;
  -- Past bookings added or tidied up later aren't news.
  IF v_kind IS NULL OR (v_kind <> 'appointment_no_show' AND NEW.ends_at < now()) THEN RETURN NULL; END IF;

  SELECT c.name, c.timezone, c.owner_user_id, c.kind INTO cal FROM public.calendars c WHERE c.id = NEW.calendar_id;
  v_hosts := ARRAY[coalesce(NEW.assigned_user_id, cal.owner_user_id)];
  IF cal.kind = 'collective' THEN
    v_hosts := v_hosts || ARRAY(SELECT cm.user_id FROM public.calendar_members cm WHERE cm.calendar_id = NEW.calendar_id);
  END IF;
  v_when := to_char(NEW.starts_at AT TIME ZONE cal.timezone, 'Dy FMDD Mon, FMHH12:MI am');
  v_name := coalesce(app.contact_alert_name(NEW.contact_id), 'Someone');
  v_title := CASE v_kind WHEN 'appointment_booked' THEN 'New appointment: ' WHEN 'appointment_rescheduled' THEN 'Appointment moved: '
    WHEN 'appointment_cancelled' THEN 'Appointment cancelled: ' ELSE 'No-show: ' END || v_name;
  PERFORM app.add_account_alerts(NEW.agency_id, NEW.sub_account_id,
    ARRAY(SELECT app.account_alert_recipients(NEW.sub_account_id, 'calendars.view', 'calendars', coalesce(app.contact_users(NEW.contact_id), '{}'::uuid[]), v_hosts, false)),
    v_kind, v_title,
    CASE WHEN v_kind = 'appointment_rescheduled' THEN 'Now ' || v_when || ' (was ' || to_char(OLD.starts_at AT TIME ZONE cal.timezone, 'Dy FMDD Mon, FMHH12:MI am') || ')' ELSE v_when END
      || ' · ' || cal.name
      || CASE WHEN v_kind = 'appointment_cancelled' AND nullif(trim(NEW.cancel_reason), '') IS NOT NULL THEN '. Reason: ' || left(trim(NEW.cancel_reason), 300) ELSE '' END,
    '/s/' || NEW.sub_account_id || CASE WHEN NEW.contact_id IS NULL THEN '/calendars' ELSE '/contacts/' || NEW.contact_id || '?appointment=' || NEW.id END);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'appointment alert failed: %', SQLERRM;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER appointment_alert AFTER INSERT OR UPDATE OF status, starts_at ON public.appointments FOR EACH ROW EXECUTE FUNCTION app.appointment_alert();
--> statement-breakpoint
-- A form was sent: the contact's owner and assignees, and the account's owners. With the form's AI answer check on
-- (1543), only once the lead is let through: not while it's being checked, nor when it's turned down.
CREATE FUNCTION app.form_submission_alert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $$
DECLARE
  v_form text;
  v_key text := CASE WHEN NEW.contact_id IS NULL THEN 'funnels.view' ELSE 'contacts.view' END;
BEGIN
  IF greatest(NEW.created_at, NEW.ai_checked_at) <= now() - interval '10 minutes' THEN RETURN NULL; END IF;
  IF NEW.ai_check IN ('pending', 'rejected') THEN RETURN NULL; END IF;
  IF TG_OP = 'UPDATE' AND (OLD.ai_check IS NULL OR OLD.ai_check NOT IN ('pending', 'rejected')) THEN RETURN NULL; END IF;
  SELECT f.name INTO v_form FROM public.forms f WHERE f.id = NEW.form_id;
  PERFORM app.add_account_alerts(NEW.agency_id, NEW.sub_account_id,
    ARRAY(SELECT app.account_alert_recipients(NEW.sub_account_id, v_key, split_part(v_key, '.', 1), coalesce(app.contact_users(NEW.contact_id), '{}'::uuid[]), NULL, true)),
    'form_submitted', 'New form submission: ' || coalesce(app.contact_alert_name(NEW.contact_id), 'Someone'),
    coalesce(v_form, 'A form') || CASE WHEN NEW.disqualified THEN ' · Disqualified by an answer' ELSE '' END,
    '/s/' || NEW.sub_account_id || CASE WHEN NEW.contact_id IS NULL THEN '/forms/' || NEW.form_id || '/submissions/' || NEW.id ELSE '/contacts/' || NEW.contact_id || '?submission=' || NEW.id END);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'form submission alert failed: %', SQLERRM;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER form_submission_alert AFTER INSERT OR UPDATE OF ai_check ON public.form_submissions FOR EACH ROW EXECUTE FUNCTION app.form_submission_alert();
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.account_alert_recipients(uuid, text, text, uuid[], uuid[], boolean), app.add_account_alerts(uuid, uuid, uuid[], text, text, text, text),
  app.contact_alert_name(uuid), app.appointment_alert(), app.form_submission_alert() FROM PUBLIC, anon, authenticated;
