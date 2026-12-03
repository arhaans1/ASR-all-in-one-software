-- Community events (docs/COMMUNITY.md "Events"). The team reads them with the community module and adds, edits and
-- removes them with "Moderate the community"; members see them through app.student_events.
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_events FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_events FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
ALTER TABLE public.community_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_events_select ON public.community_events FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_events_write ON public.community_events FOR ALL TO authenticated
  USING (app.can(sub_account_id, 'community.moderate')) WITH CHECK (app.can(sub_account_id, 'community.moderate'));
--> statement-breakpoint
REVOKE ALL ON public.community_events FROM anon;
--> statement-breakpoint

-- A member's events: those of every community and group they can open (live ones only), from events still running
-- to 90 days ahead, soonest first (up to 50), with the account's time zone for showing them.
CREATE FUNCTION app.student_events(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('timezone', (SELECT s.timezone FROM public.sub_accounts s WHERE s.id = p_sub_account_id),
    'events', coalesce(jsonb_agg(x.j ORDER BY x.starts_at), '[]'::jsonb)) FROM (
    SELECT ev.starts_at, jsonb_build_object('id', ev.id, 'community_id', cm.id, 'community_name', cm.name, 'kind', cm.kind,
      'title', ev.title, 'description', ev.description, 'starts_at', ev.starts_at, 'duration_minutes', ev.duration_minutes,
      'location', ev.location) AS j
    FROM public.community_events ev
    JOIN public.communities cm ON cm.id = ev.community_id AND cm.status = 'published'
    WHERE ev.sub_account_id = p_sub_account_id
      AND ev.starts_at + make_interval(mins => ev.duration_minutes) > now()
      AND ev.starts_at < now() + interval '90 days'
      AND app.community_is_member(p_sub_account_id, p_contact_id, cm.id)
    ORDER BY ev.starts_at LIMIT 50) x;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_events(uuid, uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_events(uuid, uuid) TO app_service;
