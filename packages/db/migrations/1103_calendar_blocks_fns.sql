-- Blocking off time (docs/CALENDARS.md "Blocking off time"): one calendar, or one team member on every calendar of the
-- client account they host or are on, is busy for a while; booking pages leave that time out.

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.calendar_blocks FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.calendar_blocks FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.calendar_blocks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.calendar_blocks FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.calendar_blocks TO authenticated;
--> statement-breakpoint
-- Everyone with Calendars sees them (the calendar view). Those who manage the account block any calendar or anyone's
-- time; everyone else with Calendars blocks only their own time.
CREATE POLICY calendar_blocks_select ON public.calendar_blocks FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'calendars'));
--> statement-breakpoint
CREATE POLICY calendar_blocks_write ON public.calendar_blocks FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'calendars') AND (app.can_manage_sub_account(sub_account_id) OR user_id = auth.uid()))
  WITH CHECK (app.has_module(sub_account_id, 'calendars') AND (app.can_manage_sub_account(sub_account_id) OR user_id = auth.uid()));
--> statement-breakpoint
-- Booking pages (with the busy times of connected calendars, on the server only): the calendar's own blocks and its
-- one-person host's (member_id null: the whole calendar), and each team member's on round robin and collective
-- calendars (by calendar_members.id), the same split as app.calendar_host_connections(). Only blocks of the
-- calendar's own client account count.
CREATE FUNCTION app.calendar_time_blocks(p_calendar_id uuid, p_from timestamptz, p_to timestamptz)
RETURNS TABLE (member_id uuid, starts_at timestamptz, ends_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT NULL::uuid, b.starts_at, b.ends_at
  FROM public.calendar_blocks b
  WHERE b.calendar_id = p_calendar_id AND b.starts_at < p_to AND b.ends_at > p_from
  UNION ALL
  SELECT NULL::uuid, b.starts_at, b.ends_at
  FROM public.calendars c
  JOIN public.calendar_blocks b ON b.user_id = c.owner_user_id AND b.sub_account_id = c.sub_account_id
  WHERE c.id = p_calendar_id AND c.kind = 'single' AND b.starts_at < p_to AND b.ends_at > p_from
  UNION ALL
  SELECT m.id, b.starts_at, b.ends_at
  FROM public.calendars c
  JOIN public.calendar_members m ON m.calendar_id = c.id
  JOIN public.calendar_blocks b ON b.user_id = m.user_id AND b.sub_account_id = c.sub_account_id
  WHERE c.id = p_calendar_id AND c.kind IN ('round_robin', 'collective') AND b.starts_at < p_to AND b.ends_at > p_from;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.calendar_time_blocks(uuid, timestamptz, timestamptz) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.calendar_time_blocks(uuid, timestamptz, timestamptz) TO app_service;
