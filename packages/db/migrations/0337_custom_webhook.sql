-- "Custom webhook" automation step (GHL parity): the response of the last custom webhook of a run (status and the
-- flattened JSON fields) is {{webhook_response.*}} in later steps. Kept on the enrollment, so it survives waits.
-- p_value null reads it back; otherwise it replaces it.
CREATE FUNCTION app.workflow_webhook_response(p_id uuid, p_value jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v jsonb;
BEGIN
  IF p_value IS NULL THEN
    SELECT context -> 'webhookResponse' INTO v FROM public.workflow_enrollments WHERE id = p_id;
    RETURN CASE WHEN jsonb_typeof(v) = 'object' THEN v ELSE '{}'::jsonb END;
  END IF;
  IF jsonb_typeof(p_value) <> 'object' OR length(p_value::text) > 100000 THEN
    RAISE EXCEPTION 'invalid webhook response' USING ERRCODE = '22023';
  END IF;
  UPDATE public.workflow_enrollments SET context = coalesce(context, '{}'::jsonb) || jsonb_build_object('webhookResponse', p_value)
  WHERE id = p_id;
  RETURN p_value;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_webhook_response(uuid, jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_webhook_response(uuid, jsonb) TO app_service;
