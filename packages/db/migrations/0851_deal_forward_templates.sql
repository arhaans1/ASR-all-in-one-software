-- Move deal "only forward" (0850), part two (docs/AUTOMATIONS-MCP.md "Move deal"):
-- * A lost deal is never "further along": a lead marked lost (or in a stage named "Lost") who registers again or pays
--   moves as before.
-- * Every stage move in a funnel template's workflows now only goes forward (0850 did it only for the moves that
--   create the deal; a "Watched" or "Booked" move could still pull a deal back). The exceptions are the moves whose
--   point is to come back from a later stage: booking again after a no-show (call funnels' W2, CAM's W4) and attending
--   after being marked no-show (free webinar W2, paid webinar W3); those are turned off again. Only these steps of
--   workflows listed in a funnel's assets; the version history keeps the steps as they were.
CREATE OR REPLACE FUNCTION app.workflow_move_opportunity(p_id uuid, p_pipeline_id uuid, p_stage_id uuid, p_create boolean, p_title text, p_forward_only boolean, p_mark_won boolean)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  e record; v_opp uuid; v_trigger jsonb; v_amount integer; v_currency text; v_won boolean := coalesce(p_mark_won, false); v_keep boolean := false;
  -- "{{contact.name}}: {{funnel.event_title}}" with an empty part leaves a stray ": ".
  v_title text := left(nullif(btrim(coalesce(p_title, ''), E' \t\r\n:|-'), ''), 200);
BEGIN
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id;
  IF NOT FOUND THEN RETURN 'none'; END IF;
  -- The stage must belong to the pipeline, and the pipeline to this client account.
  IF NOT EXISTS (SELECT 1 FROM public.pipeline_stages s JOIN public.pipelines p ON p.id = s.pipeline_id
                 WHERE s.id = p_stage_id AND p.id = p_pipeline_id AND p.sub_account_id = e.sub_account_id) THEN
    RETURN 'none';
  END IF;

  -- An "Order paid" run: the paid order that started it (this contact's latest paid order of the trigger's product,
  -- or with it as the order bump, paid since the run began; a day's slack for the time between payment and the run).
  SELECT w.trigger INTO v_trigger FROM public.workflows w WHERE w.id = e.workflow_id;
  IF v_trigger ->> 'type' = 'order_paid' THEN
    SELECT o.amount, o.currency INTO v_amount, v_currency FROM public.orders o
    WHERE o.sub_account_id = e.sub_account_id AND o.contact_id = e.contact_id AND o.status = 'paid'
      AND o.paid_at >= e.enrolled_at - interval '1 day'
      AND (app.trigger_ref_ok(v_trigger, 'productId', o.product_id::text)
        OR (o.bump_product_id IS NOT NULL AND app.trigger_ref_ok(v_trigger, 'productId', o.bump_product_id::text)))
    ORDER BY o.paid_at DESC LIMIT 1;
    v_won := v_won OR (v_amount IS NOT NULL AND EXISTS (SELECT 1 FROM public.pipeline_stages s WHERE s.id = p_stage_id AND s.name ~* '\mwon\M'));
  END IF;

  SELECT o.id INTO v_opp FROM public.opportunities o
  WHERE o.contact_id = e.contact_id AND o.pipeline_id = p_pipeline_id AND o.sub_account_id = e.sub_account_id
  ORDER BY o.created_at DESC LIMIT 1;
  IF v_opp IS NULL THEN
    IF NOT p_create THEN RETURN 'none'; END IF;
    v_opp := app.workflow_create_opportunity(p_id, p_pipeline_id, p_stage_id, coalesce(v_title, 'New deal'), coalesce(v_amount / 100.0, 0));
    IF v_amount IS NOT NULL OR v_won THEN
      UPDATE public.opportunities SET
        currency = CASE WHEN v_amount IS NOT NULL THEN upper(v_currency) ELSE currency END,
        status = CASE WHEN v_won THEN 'won'::public.opportunity_status ELSE status END,
        lost_reason = CASE WHEN v_won THEN NULL ELSE lost_reason END
      WHERE id = v_opp;
    END IF;
    RETURN 'created';
  END IF;

  -- Only forward: the deal's stage is further down the pipeline than this one (stages in their board order). A lost
  -- deal (its status, or a stage named "Lost", the last column in the templates) isn't further along: it moves.
  IF coalesce(p_forward_only, false) THEN
    SELECT cur.position > tgt.position AND o.status NOT IN ('lost', 'abandoned') AND cur.name !~* '\mlost\M' INTO v_keep
    FROM public.opportunities o
    JOIN public.pipeline_stages cur ON cur.id = o.stage_id
    JOIN public.pipeline_stages tgt ON tgt.id = p_stage_id
    WHERE o.id = v_opp;
    v_keep := coalesce(v_keep, false);
  END IF;

  IF v_amount IS NULL THEN
    UPDATE public.opportunities SET
      stage_id = CASE WHEN v_keep THEN stage_id ELSE p_stage_id END,
      status = CASE WHEN v_won THEN 'won'::public.opportunity_status ELSE status END,
      lost_reason = CASE WHEN v_won THEN NULL ELSE lost_reason END
    WHERE id = v_opp AND ((NOT v_keep AND stage_id IS DISTINCT FROM p_stage_id) OR (v_won AND status <> 'won'));
  ELSE
    UPDATE public.opportunities SET
      stage_id = CASE WHEN v_keep THEN stage_id ELSE p_stage_id END,
      value = round(v_amount / 100.0, 2),
      currency = upper(v_currency),
      title = coalesce(v_title, title),
      status = CASE WHEN v_won THEN 'won'::public.opportunity_status ELSE status END,
      lost_reason = CASE WHEN v_won THEN NULL ELSE lost_reason END
    WHERE id = v_opp;
  END IF;
  RETURN CASE WHEN v_keep THEN 'kept' ELSE 'moved' END;
END; $$;
--> statement-breakpoint
-- The template moves that come back from a later stage: `move(..., { back: true })` in packages/core/src/funnel-templates.
UPDATE public.workflows w SET steps = (
  SELECT jsonb_agg(CASE
    WHEN s ->> 'type' = 'move_opportunity' AND s ->> 'id' ~ '^[a-z0-9]+-deal$'
      THEN s || jsonb_build_object('forwardOnly', NOT ((f.type IN ('long_form_call', 'vsl_call') AND s ->> 'id' = 'w2-deal') OR (f.type = 'cam' AND s ->> 'id' = 'w4-deal')
        OR (f.type = 'free_webinar' AND s ->> 'id' = 'w2-deal') OR (f.type = 'paid_webinar' AND s ->> 'id' = 'w3-deal')))
    ELSE s END ORDER BY i)
  FROM jsonb_array_elements(w.steps) WITH ORDINALITY AS t(s, i))
FROM public.funnels f
WHERE f.sub_account_id = w.sub_account_id
  AND jsonb_typeof(f.assets -> 'workflows') = 'object'
  AND w.id::text IN (SELECT jsonb_each_text.value FROM jsonb_each_text(f.assets -> 'workflows'))
  AND jsonb_typeof(w.steps) = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements(w.steps) s
              WHERE s ->> 'type' = 'move_opportunity' AND s ->> 'id' ~ '^[a-z0-9]+-deal$'
                AND coalesce((s ->> 'forwardOnly')::boolean, false) = ((f.type IN ('long_form_call', 'vsl_call') AND s ->> 'id' = 'w2-deal') OR (f.type = 'cam' AND s ->> 'id' = 'w4-deal')
        OR (f.type = 'free_webinar' AND s ->> 'id' = 'w2-deal') OR (f.type = 'paid_webinar' AND s ->> 'id' = 'w3-deal')));
