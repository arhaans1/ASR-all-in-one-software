-- Forms: team notifications. A form's settings name team members (notify.userIds); each new
-- submission is emailed to those of them who can still work in that client account
-- (app.can_host_for: its own team or the agency's team). The runner claims and sends.

CREATE INDEX form_submissions_notify_idx ON public.form_submissions (created_at) WHERE notified_at IS NULL;
--> statement-breakpoint
CREATE FUNCTION app.form_notifications_due(p_limit int)
RETURNS TABLE (submission_id uuid, agency_id uuid, sub_account_id uuid, form_id uuid, form_name text, account_name text, contact_id uuid,
  answers jsonb, disqualified boolean, created_at timestamptz, recipients text[])
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  WITH claimed AS (
    UPDATE public.form_submissions s SET notified_at = now()
    WHERE s.id IN (
      SELECT x.id FROM public.form_submissions x JOIN public.forms f ON f.id = x.form_id
      WHERE x.notified_at IS NULL AND x.created_at > now() - interval '1 day'
        AND jsonb_typeof(f.settings -> 'notify' -> 'userIds') = 'array'
        AND jsonb_array_length(f.settings -> 'notify' -> 'userIds') > 0
      ORDER BY x.created_at
      LIMIT greatest(1, least(coalesce(p_limit, 50), 200))
      FOR UPDATE OF x SKIP LOCKED)
    RETURNING s.*)
  SELECT c.id, c.agency_id, c.sub_account_id, c.form_id, f.name, sa.name, c.contact_id, c.answers, c.disqualified, c.created_at,
    coalesce((
      SELECT array_agg(DISTINCT p.email ORDER BY p.email)
      FROM jsonb_array_elements_text(f.settings -> 'notify' -> 'userIds') u(id)
      JOIN public.profiles p ON p.id::text = u.id
      WHERE p.email IS NOT NULL AND app.can_host_for(c.sub_account_id, p.id)), '{}'::text[])
  FROM claimed c
  JOIN public.forms f ON f.id = c.form_id
  JOIN public.sub_accounts sa ON sa.id = c.sub_account_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.form_notifications_due(int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.form_notifications_due(int) TO app_service;
