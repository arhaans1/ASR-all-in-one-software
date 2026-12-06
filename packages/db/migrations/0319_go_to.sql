-- Automation step "Go to step" (GHL's "Go To"): jumps to a main step of the automation, at most a set number of times
-- per run. This counts the jumps of each Go to step on the run (context gotos.<step id>) and says whether one more is
-- allowed: the new count, or 0 once the limit is reached (the run then carries on). A jump also forgets any
-- "Wait until…" state (context waitStep / waitSince), so a wait gone back to starts afresh. Run by the automations
-- runner (app_service).
CREATE FUNCTION app.workflow_goto(p_id uuid, p_step text, p_max int) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_ctx jsonb;
  v_gotos jsonb;
  v_n int;
BEGIN
  SELECT coalesce(context, '{}'::jsonb) INTO v_ctx FROM public.workflow_enrollments WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 0; END IF;
  v_gotos := CASE WHEN jsonb_typeof(v_ctx -> 'gotos') = 'object' THEN v_ctx -> 'gotos' ELSE '{}'::jsonb END;
  v_n := CASE WHEN coalesce(v_gotos ->> p_step, '') ~ '^\d{1,4}$' THEN (v_gotos ->> p_step)::int ELSE 0 END;
  IF v_n >= p_max THEN RETURN 0; END IF;
  UPDATE public.workflow_enrollments
  SET context = (v_ctx - 'waitStep' - 'waitSince') || jsonb_build_object('gotos', v_gotos || jsonb_build_object(p_step, v_n + 1))
  WHERE id = p_id;
  RETURN v_n + 1;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_goto(uuid, text, int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_goto(uuid, text, int) TO app_service;
