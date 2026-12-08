-- docs/AUTOMATIONS-MCP.md "Time window": the runner reads a workflow's time window for an enrollment before a
-- message step (the claim doesn't return it). Null: no window.
CREATE FUNCTION app.workflow_send_window(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT w.send_window FROM public.workflow_enrollments e JOIN public.workflows w ON w.id = e.workflow_id WHERE e.id = p_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_send_window(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_send_window(uuid) TO app_service;
