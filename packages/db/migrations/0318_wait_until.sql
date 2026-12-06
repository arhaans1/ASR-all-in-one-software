-- Automation step "Wait until…" (GHL's "Wait for condition" with a time-out): carries on as soon as the contact replies,
-- books, pays or has a tag, or once the time-out passes. The runner checks again each time the claim's 5-minute lease
-- runs out (no log row per check); this remembers on the run when the wait at this step began (context waitStep /
-- waitSince), says whether it happened since then and whether this is the first check. A tag counts if they have it
-- now. Run by the automations runner (app_service).
CREATE FUNCTION app.workflow_wait_state(p_id uuid, p_step int, p_kind text, p_tag text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e record;
  v_since timestamptz;
  v_done boolean;
  v_first boolean := false;
BEGIN
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF e.context ->> 'waitStep' = p_step::text AND coalesce(e.context ->> 'waitSince', '') <> '' THEN
    v_since := (e.context ->> 'waitSince')::timestamptz;
  ELSE
    v_since := now();
    v_first := true;
    UPDATE public.workflow_enrollments SET context = coalesce(context, '{}'::jsonb) || jsonb_build_object('waitStep', p_step, 'waitSince', v_since)
    WHERE id = p_id;
  END IF;
  v_done := CASE p_kind
    WHEN 'has_tag' THEN EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = e.contact_id AND EXISTS (SELECT 1 FROM unnest(c.tags) t WHERE lower(t) = lower(p_tag)))
    WHEN 'booked' THEN EXISTS (SELECT 1 FROM public.appointments a WHERE a.contact_id = e.contact_id AND a.status IN ('booked', 'completed') AND a.created_at >= v_since)
    WHEN 'paid' THEN EXISTS (SELECT 1 FROM public.orders o WHERE o.contact_id = e.contact_id AND o.status = 'paid' AND o.paid_at >= v_since)
    WHEN 'replied' THEN EXISTS (SELECT 1 FROM public.messages m JOIN public.conversations cv ON cv.id = m.conversation_id
                                WHERE cv.contact_id = e.contact_id AND m.direction = 'inbound' AND m.created_at >= v_since)
    ELSE false END;
  RETURN jsonb_build_object('since', v_since, 'done', v_done, 'first', v_first);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_wait_state(uuid, int, text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_wait_state(uuid, int, text, text) TO app_service;
