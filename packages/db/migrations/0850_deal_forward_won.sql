-- "Move deal to stage" gets two options (docs/AUTOMATIONS-MCP.md "Move deal"):
-- * forwardOnly: a deal already in a later stage of the pipeline stays there (a paid buyer who fills the registration
--   form again stays in Paid; "Registered" never pulls them back). Funnel templates turn it on for the moves that
--   create the deal.
-- * markWon: the deal is marked won as it moves (the Paid VSL "W2 Paid" step: its stage is "Paid", not "Won").
-- An "Order paid" run still gives the deal the order's amount, and a stage named "Won" still marks it won (0848).
CREATE FUNCTION app.workflow_move_opportunity(p_id uuid, p_pipeline_id uuid, p_stage_id uuid, p_create boolean, p_title text, p_forward_only boolean, p_mark_won boolean)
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

  -- Only forward: the deal's stage is further down the pipeline than this one (stages in their board order).
  IF coalesce(p_forward_only, false) THEN
    SELECT cur.position > tgt.position INTO v_keep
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
REVOKE ALL ON FUNCTION app.workflow_move_opportunity(uuid, uuid, uuid, boolean, text, boolean, boolean) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_move_opportunity(uuid, uuid, uuid, boolean, text, boolean, boolean) TO app_service;
--> statement-breakpoint
-- The five-argument version (a runner from before this migration, until it's redeployed): neither option.
CREATE OR REPLACE FUNCTION app.workflow_move_opportunity(p_id uuid, p_pipeline_id uuid, p_stage_id uuid, p_create boolean, p_title text)
 RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path TO ''
AS $$ SELECT app.workflow_move_opportunity(p_id, p_pipeline_id, p_stage_id, p_create, p_title, false, false) $$;
--> statement-breakpoint

-- Workflows made by funnel templates: the steps that create the deal ("w1-deal", "lg-deal"…) only move it forward, and
-- the Paid VSL "W2 Paid" step marks it won. Only these steps of these workflows (found from each funnel's assets);
-- the version history keeps the step as it was.
UPDATE public.workflows w SET steps = (
  SELECT jsonb_agg(CASE
    WHEN s ->> 'type' = 'move_opportunity' AND s ->> 'id' ~ '^[a-z0-9]+-deal$' AND coalesce((s ->> 'createIfMissing')::boolean, true)
      THEN s || jsonb_build_object('forwardOnly', true)
        || CASE WHEN f.type = 'paid_vsl_call' AND f.assets -> 'workflows' ->> 'paid' = w.id::text AND s ->> 'id' = 'w2-deal' THEN '{"markWon":true}'::jsonb ELSE '{}'::jsonb END
    ELSE s END ORDER BY i)
  FROM jsonb_array_elements(w.steps) WITH ORDINALITY AS t(s, i))
FROM public.funnels f
WHERE f.sub_account_id = w.sub_account_id
  AND jsonb_typeof(f.assets -> 'workflows') = 'object'
  AND w.id::text IN (SELECT jsonb_each_text.value FROM jsonb_each_text(f.assets -> 'workflows'))
  AND jsonb_typeof(w.steps) = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements(w.steps) s
              WHERE s ->> 'type' = 'move_opportunity' AND s ->> 'id' ~ '^[a-z0-9]+-deal$' AND coalesce((s ->> 'createIfMissing')::boolean, true)
                AND NOT (s ? 'forwardOnly'));
