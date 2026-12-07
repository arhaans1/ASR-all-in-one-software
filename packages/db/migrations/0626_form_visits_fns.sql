-- Form analytics (docs/FORMS.md "Analytics"): views, starts, steps reached and submissions counted by the forms' beacon.
-- Rows are only removed by cascades and the 100-day prune; a cascade is audited, the prune isn't (it would log every row).
CREATE TRIGGER audit AFTER DELETE ON public.form_visits FOR EACH ROW
  WHEN (coalesce(current_setting('app.pruning', true), '') <> 'on') EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.form_visits ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.form_visits FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.form_visits FROM authenticated;
--> statement-breakpoint
CREATE POLICY form_visits_select ON public.form_visits FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'funnels'));
--> statement-breakpoint

-- One event from an active form's beacon (the app checks the request first): 'view' (the form was shown), 'start' (the
-- visitor began filling it in), 'step' (they reached step p_step of a multi-step form) or 'submit' (it was sent). One row
-- per form, visitor and day in the account's time zone. Any event counts as seen; starting or later counts as started.
CREATE FUNCTION app.record_form_event(p_form uuid, p_visitor uuid, p_event text, p_step int) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.form_visits AS v (agency_id, sub_account_id, form_id, visitor_id, day, started, max_step, submitted)
  SELECT f.agency_id, f.sub_account_id, f.id, p_visitor, (now() AT TIME ZONE coalesce(nullif(s.timezone, ''), 'Asia/Kolkata'))::date,
    p_event <> 'view', CASE WHEN p_event = 'step' THEN least(greatest(coalesce(p_step, 1), 1), 50) ELSE 1 END, p_event = 'submit'
  FROM public.forms f JOIN public.sub_accounts s ON s.id = f.sub_account_id
  WHERE f.id = p_form AND f.status = 'active' AND s.deleted_at IS NULL AND p_visitor IS NOT NULL
    AND p_event IN ('view', 'start', 'step', 'submit')
  ON CONFLICT (form_id, day, visitor_id) DO UPDATE SET
    views = CASE WHEN p_event = 'view' THEN least(v.views + 1, 1000000) ELSE v.views END,
    started = v.started OR excluded.started,
    max_step = greatest(v.max_step, excluded.max_step),
    submitted = v.submitted OR excluded.submitted;
$$;
--> statement-breakpoint

-- Removes form visits older than 100 days (the jobs tick), at most 5000 a call.
CREATE FUNCTION app.form_visits_prune(p_limit int) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  n int;
BEGIN
  PERFORM set_config('app.pruning', 'on', true);
  WITH old AS (
    SELECT form_id, day, visitor_id FROM public.form_visits
    WHERE day < (now() AT TIME ZONE 'UTC')::date - 100 ORDER BY day LIMIT greatest(least(p_limit, 5000), 0)
  ), gone AS (
    DELETE FROM public.form_visits v USING old
    WHERE v.form_id = old.form_id AND v.day = old.day AND v.visitor_id = old.visitor_id RETURNING 1
  )
  SELECT count(*)::int INTO n FROM gone;
  PERFORM set_config('app.pruning', '', true);
  RETURN n;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.record_form_event(uuid, uuid, text, int), app.form_visits_prune(int) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.record_form_event(uuid, uuid, text, int), app.form_visits_prune(int) TO app_service;
