-- "Stop when they pay" goals (exit_on order_paid, e.g. a funnel's W1 "Registered, payment not finished" reminders)
-- also count a payment made before the run started: a buyer who registers again must not get the unpaid reminders.
-- exit_workflows only ends runs that are going when the payment comes in, so the runner asks this before each run of
-- an enrollment and ends it when it's true: the workflow has an order_paid goal and the contact has a paid order in the
-- account (any time). Trusted server step (the automations runner).
CREATE FUNCTION app.workflow_paid_goal(p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.workflow_enrollments e
    JOIN public.workflows w ON w.id = e.workflow_id
    WHERE e.id = p_id
      AND w.exit_on @> '[{"type":"order_paid"}]'::jsonb
      AND EXISTS (SELECT 1 FROM public.orders o
                  WHERE o.sub_account_id = e.sub_account_id AND o.contact_id = e.contact_id AND o.status = 'paid'));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_paid_goal(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_paid_goal(uuid) TO app_service;
