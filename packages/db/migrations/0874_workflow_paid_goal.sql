-- "Stop when they pay" (exit goal order_paid, e.g. a funnel's W1 "Registered, payment not finished" reminders) is about
-- the funnel's own product (docs/AUTOMATIONS-MCP.md "Exit goals"):
-- 1. A payment made before the run counts: someone who already paid for that product and fills in the form again gets
--    none of the reminders. The runner asks app.workflow_paid_goal before each run of an enrollment and ends it there.
-- 2. A payment for another product of the account doesn't stop it, neither before nor during the run.
-- A workflow outside a funnel (no product known) keeps "any payment ends it" during the run, and has no check before.

-- The product a workflow's "stop when they pay" goal is about: the product of the funnel the workflow belongs to.
CREATE FUNCTION app.workflow_goal_product(p_workflow uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT nullif(coalesce(nullif(f.assets ->> 'productId', ''), f.settings ->> 'offerProductId'), '')::uuid
  FROM public.workflows w
  JOIN public.funnels f ON f.sub_account_id = w.sub_account_id AND (f.assets -> 'workflowIds') ? w.id::text
  WHERE w.id = p_workflow
  ORDER BY f.created_at
  LIMIT 1;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_goal_product(uuid) FROM public;
--> statement-breakpoint
-- Whether the contact has a paid order for the product (main product or order bump).
CREATE FUNCTION app.contact_paid_product(p_sub_account_id uuid, p_contact_id uuid, p_product uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.orders o
    WHERE o.sub_account_id = p_sub_account_id AND o.contact_id = p_contact_id AND o.status = 'paid'
      AND (o.product_id = p_product OR o.bump_product_id = p_product));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.contact_paid_product(uuid, uuid, uuid) FROM public;
--> statement-breakpoint
-- 1. The runner's check (trusted server step): the workflow has an order_paid goal, belongs to a funnel with a product,
--    and the contact has paid for that product (any time).
CREATE FUNCTION app.workflow_paid_goal(p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((
    SELECT app.contact_paid_product(e.sub_account_id, e.contact_id, app.workflow_goal_product(w.id))
    FROM public.workflow_enrollments e
    JOIN public.workflows w ON w.id = e.workflow_id
    WHERE e.id = p_id AND w.exit_on @> '[{"type":"order_paid"}]'::jsonb), false);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_paid_goal(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_paid_goal(uuid) TO app_service;
--> statement-breakpoint
-- 2. Exit goals when an event comes in: as in 0828, plus the funnel product check for order_paid.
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
      -- "Stop when they pay" in a funnel's workflow: only a payment for the funnel's own product (0874).
      AND (p_type <> 'order_paid' OR app.workflow_goal_product(w.id) IS NULL
        OR app.contact_paid_product(p_sub_account_id, p_contact_id, app.workflow_goal_product(w.id)))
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

