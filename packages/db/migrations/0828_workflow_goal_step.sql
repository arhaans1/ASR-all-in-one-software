-- "Goal event" automation step (docs/AUTOMATIONS-MCP.md `goal`, GHL's Goal Event): when the contact reaches the
-- step's goal (booked, paid, replied, submitted a form, got a tag), a run that hasn't got to that step yet jumps to it.
-- The database only marks the run (context.goal_hit: the matching goal step ids; context.goal_resume: when it was due)
-- and makes it due; the runner moves it, since only it knows where each step sits in the compiled workflow.
-- exit_workflows is called for every such event (enroll_contact, replies); its body is kept as in 0122.
CREATE OR REPLACE FUNCTION app.exit_workflows(p_sub_account_id uuid, p_contact_id uuid, p_type text, p_tag text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; v_ids jsonb;
BEGIN
  FOR e IN
    SELECT en.* FROM public.workflow_enrollments en
    JOIN public.workflows w ON w.id = en.workflow_id
    WHERE en.sub_account_id = p_sub_account_id AND en.contact_id = p_contact_id AND en.status = 'active'
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(w.exit_on) g
                  WHERE g ->> 'type' = p_type AND (p_type <> 'tag_added' OR lower(g ->> 'tag') = lower(p_tag)))
    FOR UPDATE OF en
  LOOP
    UPDATE public.workflow_enrollments SET status = 'completed' WHERE id = e.id;
    INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, step_index, kind, detail)
    VALUES (e.agency_id, e.sub_account_id, e.workflow_id, e.id, e.contact_id, e.current_step, 'goal',
      'Goal reached: ' || CASE p_type WHEN 'appointment_booked' THEN 'booked an appointment' WHEN 'order_paid' THEN 'paid'
        WHEN 'replied' THEN 'replied' WHEN 'tag_added' THEN 'tagged “' || p_tag || '”' WHEN 'form_submitted' THEN 'submitted a form' ELSE p_type END);
  END LOOP;
  -- Goal event steps (main steps only) of the runs still going.
  FOR e IN
    SELECT en.id, en.context, en.next_run_at,
      (SELECT jsonb_agg(s ->> 'id') FROM jsonb_array_elements(CASE WHEN jsonb_typeof(w.steps) = 'array' THEN w.steps ELSE '[]'::jsonb END) s
        WHERE s ->> 'type' = 'goal' AND s ->> 'goal' = p_type
          AND (p_type <> 'tag_added' OR lower(coalesce(s ->> 'tag', '')) = lower(coalesce(p_tag, '')))) AS ids
    FROM public.workflow_enrollments en
    JOIN public.workflows w ON w.id = en.workflow_id
    WHERE en.sub_account_id = p_sub_account_id AND en.contact_id = p_contact_id AND en.status = 'active'
      AND w.steps @> '[{"type":"goal"}]'::jsonb
    FOR UPDATE OF en
  LOOP
    CONTINUE WHEN e.ids IS NULL;
    v_ids := (SELECT jsonb_agg(DISTINCT x) FROM jsonb_array_elements(coalesce(e.context -> 'goal_hit', '[]'::jsonb) || e.ids) x);
    UPDATE public.workflow_enrollments
    SET context = coalesce(context, '{}'::jsonb) || jsonb_build_object('goal_hit', v_ids,
          'goal_resume', CASE WHEN context ? 'goal_resume' THEN context -> 'goal_resume' ELSE to_jsonb(e.next_run_at) END),
        next_run_at = least(next_run_at, now())
    WHERE id = e.id;
  END LOOP;
END; $$;
--> statement-breakpoint

-- The runner's read of a mark (and its removal): { "hit": [step ids], "resume": when the run was due }, or null.
CREATE FUNCTION app.workflow_goal_take(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v jsonb;
BEGIN
  SELECT context INTO v FROM public.workflow_enrollments WHERE id = p_id AND status = 'active' AND context ? 'goal_hit' FOR UPDATE;
  IF v IS NULL THEN RETURN NULL; END IF;
  UPDATE public.workflow_enrollments SET context = context - 'goal_hit' - 'goal_resume' WHERE id = p_id;
  RETURN jsonb_build_object('hit', v -> 'goal_hit', 'resume', v -> 'goal_resume');
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_goal_take(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_goal_take(uuid) TO app_service;
--> statement-breakpoint

-- The jump: a manual action the run was waiting on leaves the queue (cancelled), then the run moves to the step.
CREATE FUNCTION app.workflow_goal_jump(p_id uuid, p_step int, p_detail text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record;
BEGIN
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id AND status = 'active' FOR UPDATE;
  IF e IS NULL THEN RETURN; END IF;
  PERFORM set_config('app.manual_cancel', 'on', true);
  UPDATE public.manual_actions SET status = CASE WHEN status = 'pending' THEN 'cancelled' ELSE status END, resumed_at = now()
  WHERE enrollment_id = p_id AND resumed_at IS NULL;
  PERFORM set_config('app.manual_cancel', '', true);
  UPDATE public.workflow_enrollments SET current_step = p_step, next_run_at = now(), last_error = NULL WHERE id = p_id;
  INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, step_index, kind, detail)
  VALUES (e.agency_id, e.sub_account_id, e.workflow_id, e.id, e.contact_id, p_step, 'goal', left(p_detail, 1000));
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_goal_jump(uuid, int, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_goal_jump(uuid, int, text) TO app_service;
