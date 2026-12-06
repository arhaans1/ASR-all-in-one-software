-- "Checkout abandoned" trigger (GHL's abandoned cart / order form): someone filled in their details on a product's
-- checkout (a pending order; any product, or the chosen ones) but didn't pay within `minutes` (10 minutes to 7 days, default 60). Only their latest
-- attempt for that product counts, and none counts once they've paid for it (a later paid order). Orders older than
-- the wait plus 2 days are left alone, so turning the automation on doesn't reach back to old checkouts.
-- The person becomes a contact (matched by email / phone, like a payment does; source "Checkout: <product>") and
-- starts the automation once per order (context.orderId; {{order.*}} merge fields read it). Upsell / downsell,
-- document and subscription payments are not checkouts here. Run from the jobs tick; up to 200 per automation per run.
CREATE FUNCTION app.run_abandoned_checkout_triggers() RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE w record; o record; v_n int := 0; v_min int; v_contact uuid; v_enr uuid;
BEGIN
  FOR w IN
    SELECT wf.id, wf.agency_id, wf.sub_account_id, wf.trigger FROM public.workflows wf
    WHERE wf.status = 'active' AND wf.trigger ->> 'type' = 'checkout_abandoned'
      AND app.feature_state(wf.sub_account_id, 'automations') = 'enabled'
    FOR UPDATE OF wf SKIP LOCKED
  LOOP
    v_min := least(greatest(coalesce(nullif(w.trigger ->> 'minutes', '')::int, 60), 10), 10080);
    FOR o IN
      SELECT x.* FROM public.orders x
      WHERE x.sub_account_id = w.sub_account_id AND x.status = 'pending'
        AND x.parent_order_id IS NULL AND x.document_id IS NULL AND x.subscription_id IS NULL
        AND app.trigger_ref_ok(w.trigger, 'productId', x.product_id::text)
        AND x.created_at <= now() - make_interval(mins => v_min)
        AND x.created_at > now() - make_interval(mins => v_min) - interval '2 days'
        AND coalesce(nullif(lower(x.customer ->> 'email'), ''), nullif(x.customer ->> 'phone', '')) IS NOT NULL
        -- Their latest attempt only, and not once they've paid for it.
        AND NOT EXISTS (
          SELECT 1 FROM public.orders y
          WHERE y.sub_account_id = x.sub_account_id AND y.product_id IS NOT DISTINCT FROM x.product_id AND y.id <> x.id
            AND y.parent_order_id IS NULL
            AND coalesce(nullif(lower(y.customer ->> 'email'), ''), nullif(y.customer ->> 'phone', ''))
              = coalesce(nullif(lower(x.customer ->> 'email'), ''), nullif(x.customer ->> 'phone', ''))
            AND ((y.status = 'pending' AND y.created_at > x.created_at) OR (y.status = 'paid' AND y.created_at >= x.created_at)))
        AND NOT EXISTS (SELECT 1 FROM public.workflow_enrollments e WHERE e.workflow_id = w.id AND e.context ->> 'orderId' = x.id::text)
      ORDER BY x.created_at
      LIMIT 200
    LOOP
      v_contact := app.upsert_public_contact(o.agency_id, o.sub_account_id,
        jsonb_build_object('first_name', split_part(o.customer ->> 'name', ' ', 1),
          'last_name', nullif(substr(o.customer ->> 'name', length(split_part(o.customer ->> 'name', ' ', 1)) + 2), ''),
          'email', o.customer ->> 'email', 'phone', o.customer ->> 'phone'),
        ARRAY[]::text[], 'Checkout: ' || o.product_name);
      CONTINUE WHEN EXISTS (SELECT 1 FROM public.workflow_enrollments e WHERE e.workflow_id = w.id AND e.contact_id = v_contact AND e.status = 'active');
      v_enr := NULL;
      INSERT INTO public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id, context)
      VALUES (w.agency_id, w.sub_account_id, w.id, v_contact, jsonb_build_object('orderId', o.id))
      ON CONFLICT (workflow_id, contact_id) WHERE status = 'active' DO NOTHING
      RETURNING id INTO v_enr;
      CONTINUE WHEN v_enr IS NULL;
      INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, kind, detail)
      VALUES (w.agency_id, w.sub_account_id, w.id, v_enr, v_contact, 'enrolled', 'checkout_abandoned');
      v_n := v_n + 1;
    END LOOP;
  END LOOP;
  RETURN v_n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.run_abandoned_checkout_triggers() FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.run_abandoned_checkout_triggers() TO app_service;
--> statement-breakpoint
-- {{order.*}} merge fields: the order this run started from (context.orderId), in the run's own account.
CREATE FUNCTION app.workflow_order(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', o.id, 'product_id', o.product_id, 'product_name', o.product_name, 'amount', o.amount,
    'currency', o.currency, 'status', o.status, 'coupon_code', o.coupon_code)
  FROM public.workflow_enrollments e
  JOIN public.orders o ON o.id::text = e.context ->> 'orderId' AND o.sub_account_id = e.sub_account_id
  WHERE e.id = p_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_order(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_order(uuid) TO app_service;
