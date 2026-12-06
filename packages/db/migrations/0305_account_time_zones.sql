-- The {{right_now.*}} merge tags (date, time, day of week, month, year) were filled from the server's clock in UTC, so an
-- automation or broadcast sent between midnight and 5:30 am India time said yesterday's date, times were 5½ hours
-- behind, and "Update contact field" with {{right_now.date}} saved yesterday. The automations runner, broadcasts and form
-- confirmations now fill them in each client account's own time zone, read once per batch here.
CREATE OR REPLACE FUNCTION app.account_time_zones(p_ids uuid[]) RETURNS TABLE(id uuid, timezone text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.id, s.timezone FROM public.sub_accounts s WHERE s.id = ANY (p_ids);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.account_time_zones(uuid[]) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.account_time_zones(uuid[]) TO app_service;
