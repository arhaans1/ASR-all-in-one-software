-- Automation step "Ask AI" (GHL's GPT action): a prompt with merge fields, answered with the client account's own AI
-- key (Pages → AI settings; billed to the client, counted in the agency's monthly AI requests like AI replies).
-- The answer is {{ai.answer}} in later steps of the run (kept on the enrollment, so it survives waits) and can be
-- saved to a contact field or a custom value by the runner.

-- Runner: the key to use (the most recently updated one, as AI replies do), the agency's plan and this month's AI
-- requests, and the run's last answer.
CREATE FUNCTION app.workflow_ai_context(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'provider', k.provider, 'model', k.model, 'encrypted_key', k.encrypted_key, 'plan', ag.plan,
    'ai_used', (SELECT coalesce(sum(u.quantity), 0) FROM public.usage_events u
                WHERE u.agency_id = e.agency_id AND u.meter = 'ai_requests'
                  AND u.occurred_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'),
    'answer', coalesce(e.context ->> 'aiAnswer', ''))
  FROM public.workflow_enrollments e
  JOIN public.agencies ag ON ag.id = e.agency_id
  LEFT JOIN LATERAL (
    SELECT c.provider, c.model, c.encrypted_key FROM public.ai_credentials c
    WHERE c.sub_account_id = e.sub_account_id ORDER BY c.updated_at DESC LIMIT 1
  ) k ON true
  WHERE e.id = p_id;
$$;
--> statement-breakpoint
-- Runner: records the request (and tokens) as usage and keeps the answer on the enrollment for {{ai.answer}}.
CREATE FUNCTION app.workflow_ai_finish(p_id uuid, p_answer text, p_tokens int, p_provider text, p_model text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record;
BEGIN
  SELECT id, agency_id, sub_account_id, workflow_id INTO e FROM public.workflow_enrollments WHERE id = p_id;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.usage_events (agency_id, sub_account_id, meter, quantity, metadata)
  VALUES (e.agency_id, e.sub_account_id, 'ai_requests', 1, jsonb_build_object('provider', p_provider, 'model', p_model, 'feature', 'workflow_ai', 'workflow_id', e.workflow_id));
  IF coalesce(p_tokens, 0) > 0 THEN
    INSERT INTO public.usage_events (agency_id, sub_account_id, meter, quantity, metadata)
    VALUES (e.agency_id, e.sub_account_id, 'ai_tokens', p_tokens, jsonb_build_object('provider', p_provider));
  END IF;
  IF p_answer IS NOT NULL THEN
    UPDATE public.workflow_enrollments SET context = coalesce(context, '{}'::jsonb) || jsonb_build_object('aiAnswer', left(p_answer, 4000))
    WHERE id = p_id;
  END IF;
  RETURN true;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_ai_context(uuid), app.workflow_ai_finish(uuid, text, int, text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_ai_context(uuid), app.workflow_ai_finish(uuid, text, int, text, text) TO app_service;
