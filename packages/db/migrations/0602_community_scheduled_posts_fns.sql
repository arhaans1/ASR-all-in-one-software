-- Scheduled community posts (docs/COMMUNITY.md "Scheduled posts"). The team writes a post with a time; it waits in
-- community_scheduled_posts, which only the team sees (the community module, like community_posts), and the jobs tick
-- turns it into a normal team post when the time comes (app.community_publish_due, app_service only). Members see
-- nothing until then, so no member-facing function changes. Nothing is emailed by the schedule itself.

ALTER TABLE public.community_scheduled_posts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY community_scheduled_posts_select ON public.community_scheduled_posts FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_scheduled_posts_insert ON public.community_scheduled_posts FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'community') AND author_user_id = (SELECT auth.uid()));
--> statement-breakpoint
-- The author changes their own; admins and moderators change anyone's (as with posts).
CREATE POLICY community_scheduled_posts_update ON public.community_scheduled_posts FOR UPDATE TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id)
    OR app.can(sub_account_id, 'community.moderate') OR author_user_id = (SELECT auth.uid())))
  WITH CHECK (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_scheduled_posts_delete ON public.community_scheduled_posts FOR DELETE TO authenticated
  USING (app.has_module(sub_account_id, 'community') AND (app.can_manage_sub_account(sub_account_id)
    OR app.can(sub_account_id, 'community.moderate') OR author_user_id = (SELECT auth.uid())));
--> statement-breakpoint
REVOKE ALL ON public.community_scheduled_posts FROM anon;
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_scheduled_posts FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_scheduled_posts FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint

-- Posts what's due (oldest first), skipping accounts whose Community feature is locked or hidden: those wait.
-- Each scheduled row becomes one team post by its author and is removed in the same statement. Returns how many.
CREATE FUNCTION app.community_publish_due(p_limit int) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_n int;
BEGIN
  WITH due AS (
    DELETE FROM public.community_scheduled_posts s
    WHERE s.id IN (
      SELECT x.id FROM public.community_scheduled_posts x
      WHERE x.publish_at <= now() AND app.feature_state(x.sub_account_id, 'community') = 'enabled'
      ORDER BY x.publish_at, x.id
      LIMIT greatest(1, least(p_limit, 500))
      FOR UPDATE SKIP LOCKED)
    RETURNING s.*)
  INSERT INTO public.community_posts (agency_id, sub_account_id, community_id, channel_id, author_user_id, title, body, image_url, poll_options)
  SELECT d.agency_id, d.sub_account_id, d.community_id, d.channel_id, d.author_user_id, d.title, d.body, d.image_url, d.poll_options FROM due d;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_publish_due(int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.community_publish_due(int) TO app_service;
--> statement-breakpoint

-- Event reminders wait too while the Community feature is locked or hidden (docs/HIERARCHY.md: locked features stop
-- background jobs). Otherwise the same as 0431.
CREATE OR REPLACE FUNCTION app.community_event_reminders_due(p_limit int) RETURNS TABLE (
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
    AND app.feature_state(ev.sub_account_id, 'community') = 'enabled'
    AND NOT EXISTS (SELECT 1 FROM public.community_event_reminders r WHERE r.event_id = ev.id AND r.contact_id = a.contact_id AND r.kind = k.kind)
  ORDER BY ev.starts_at, ev.id, a.contact_id
  LIMIT greatest(1, least(p_limit, 500));
$$;
