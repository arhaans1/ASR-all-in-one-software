-- Automation step "Update custom value" (GHL's "Update Custom Value"): sets one of the run's client account's custom
-- values by key (only an existing one, never another account's). Returns whether there was one to set. Run by the
-- automations runner (app_service).
CREATE FUNCTION app.workflow_set_custom_value(p_id uuid, p_key text, p_value text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.custom_values cv SET value = left(coalesce(p_value, ''), 5000)
  FROM public.workflow_enrollments e
  WHERE e.id = p_id AND cv.sub_account_id = e.sub_account_id AND cv.key = p_key;
  RETURN FOUND;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_set_custom_value(uuid, text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_set_custom_value(uuid, text, text) TO app_service;
