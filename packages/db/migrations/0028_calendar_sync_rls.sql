-- Google / Outlook calendar connections.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.calendar_connections FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.calendar_connections FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.calendar_connections ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY calendar_connections_all ON public.calendar_connections FOR ALL TO authenticated
  USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
REVOKE ALL ON public.calendar_connections FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT (id, agency_id, sub_account_id, calendar_id, provider, account_email, last_error, last_synced_at, connected_by, created_at, updated_at),
  INSERT, UPDATE, DELETE ON public.calendar_connections TO authenticated;
--> statement-breakpoint

-- Server-only (app_service): tokens for a calendar, saving refreshed tokens, and the appointment
-- details needed to create / remove the matching external event.
CREATE FUNCTION app.get_calendar_connection(p_calendar_id uuid)
RETURNS TABLE (id uuid, provider text, account_email text, encrypted_refresh_token text, encrypted_access_token text, access_expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.id, c.provider, c.account_email, c.encrypted_refresh_token, c.encrypted_access_token, c.access_expires_at
  FROM public.calendar_connections c WHERE c.calendar_id = p_calendar_id;
$$;
--> statement-breakpoint
CREATE FUNCTION app.save_calendar_tokens(p_connection_id uuid, p_access text, p_expires timestamptz, p_error text)
RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.calendar_connections SET
    encrypted_access_token = coalesce(p_access, encrypted_access_token),
    access_expires_at = coalesce(p_expires, access_expires_at),
    last_error = left(p_error, 500),
    last_synced_at = CASE WHEN p_error IS NULL THEN now() ELSE last_synced_at END
  WHERE id = p_connection_id;
$$;
--> statement-breakpoint
CREATE FUNCTION app.get_appointment_for_sync(p_appointment_id uuid)
RETURNS TABLE (id uuid, calendar_id uuid, status text, starts_at timestamptz, ends_at timestamptz, notes text, external_event_id text,
  calendar_name text, location text, contact_name text, contact_email text, contact_phone text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.id, a.calendar_id, a.status, a.starts_at, a.ends_at, a.notes, a.external_event_id, c.name, c.location,
    nullif(trim(concat_ws(' ', ct.first_name, ct.last_name)), ''), ct.email, ct.phone
  FROM public.appointments a
  JOIN public.calendars c ON c.id = a.calendar_id
  LEFT JOIN public.contacts ct ON ct.id = a.contact_id
  WHERE a.id = p_appointment_id;
$$;
--> statement-breakpoint
CREATE FUNCTION app.set_appointment_external_event(p_appointment_id uuid, p_event_id text)
RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.appointments SET external_event_id = left(p_event_id, 300) WHERE id = p_appointment_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_calendar_connection(uuid), app.save_calendar_tokens(uuid, text, timestamptz, text),
  app.get_appointment_for_sync(uuid), app.set_appointment_external_event(uuid, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_calendar_connection(uuid), app.save_calendar_tokens(uuid, text, timestamptz, text),
  app.get_appointment_for_sync(uuid), app.set_appointment_external_event(uuid, text) TO app_service;
