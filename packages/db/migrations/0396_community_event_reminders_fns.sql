-- Community event reminders (docs/COMMUNITY.md "Event reminders", GHL community event reminders): an event can email
-- its space's members a day before ('1d') and / or an hour before ('1h') it starts. The jobs tick asks
-- app.community_event_reminders_due for members still to be reminded (the same audience as announcement emails:
-- members with an email who haven't unsubscribed or turned announcement emails off), sends each one from the client's
-- own email (app.queue_system_email) and records it with app.community_event_mark_reminder, so nobody gets the same
-- reminder twice. '1d' goes from 24 hours to 3 hours before the start; '1h' in the last hour. Both are for the jobs
-- runner only (app_service).

ALTER TABLE public.community_event_reminders ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_event_reminders_select ON public.community_event_reminders FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
REVOKE ALL ON public.community_event_reminders FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.community_event_reminders FROM authenticated;
--> statement-breakpoint
CREATE TRIGGER audit AFTER DELETE ON public.community_event_reminders FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

CREATE FUNCTION app.community_event_reminders_due(p_limit int) RETURNS TABLE (
  event_id uuid, sub_account_id uuid, contact_id uuid, email text, first_name text, kind text, title text,
  starts_at timestamptz, duration_minutes int, location text, origin text, community_name text, business_name text, timezone text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT ev.id, ev.sub_account_id, a.contact_id, a.email, c.first_name, k.kind, ev.title, ev.starts_at, ev.duration_minutes,
    ev.location, ev.origin, cm.name, s.name, coalesce(nullif(s.timezone, ''), 'Asia/Kolkata')
  FROM public.community_events ev
  JOIN public.communities cm ON cm.id = ev.community_id AND cm.status = 'published'
  JOIN public.sub_accounts s ON s.id = ev.sub_account_id
  CROSS JOIN LATERAL unnest(ev.reminders) AS k(kind)
  CROSS JOIN LATERAL app.community_audience(cm.id) a
  JOIN public.contacts c ON c.id = a.contact_id
  WHERE ev.starts_at > now() AND ev.starts_at <= now() + interval '24 hours'
    AND CASE k.kind WHEN '1d' THEN ev.starts_at > now() + interval '3 hours' ELSE ev.starts_at <= now() + interval '1 hour' END
    -- A course's group opens with the course.
    AND (cm.course_id IS NULL OR EXISTS (SELECT 1 FROM public.courses gc WHERE gc.id = cm.course_id AND gc.status = 'published'))
    AND NOT EXISTS (SELECT 1 FROM public.community_event_reminders r WHERE r.event_id = ev.id AND r.contact_id = a.contact_id AND r.kind = k.kind)
  ORDER BY ev.starts_at, ev.id, a.contact_id
  LIMIT greatest(1, least(p_limit, 500));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_event_reminders_due(int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.community_event_reminders_due(int) TO app_service;
--> statement-breakpoint

-- Records a reminder as sent; false when it already was (another tick got there first).
CREATE FUNCTION app.community_event_mark_reminder(p_event_id uuid, p_contact_id uuid, p_kind text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE n int;
BEGIN
  INSERT INTO public.community_event_reminders (agency_id, sub_account_id, event_id, contact_id, kind)
  SELECT ev.agency_id, ev.sub_account_id, ev.id, p_contact_id, p_kind FROM public.community_events ev WHERE ev.id = p_event_id
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_event_mark_reminder(uuid, uuid, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.community_event_mark_reminder(uuid, uuid, text) TO app_service;
--> statement-breakpoint

-- Moving an event to another time reminds members again for the new time.
CREATE FUNCTION app.community_event_moved() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.starts_at IS DISTINCT FROM OLD.starts_at THEN
    DELETE FROM public.community_event_reminders WHERE event_id = NEW.id;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_event_moved() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER community_event_moved AFTER UPDATE OF starts_at ON public.community_events FOR EACH ROW EXECUTE FUNCTION app.community_event_moved();
