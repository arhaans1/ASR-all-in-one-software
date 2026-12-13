-- Deals made by automations get a value when the step gives none (docs/AUTOMATIONS-MCP.md, create_opportunity). Until now a
-- "Create deal" step (and "Move deal to stage" when it creates the deal) left every deal at ₹0 unless the step had a
-- value typed in, or the run was a "Payment received" one through Move deal. Now a value of 0 (or none) is filled from
-- what the run knows, first match wins:
--   1. "Payment received": the paid order that started the run (the same order Move deal picks, 0851).
--   2. "Appointment booked" on a paid calendar: the price of the calendar's product.
--   3. An automation of a funnel: the funnel's offer, i.e. the product of its first checkout step, else the offer
--      product in its settings, else the product the funnel made (Paid VSL).
-- The deal takes that product's or order's currency too. A value typed in the step always wins. Only new deals: no
-- existing deal is changed.
CREATE OR REPLACE FUNCTION app.workflow_create_opportunity(p_id uuid, p_pipeline_id uuid, p_stage_id uuid, p_title text, p_value numeric) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e record; v_trigger jsonb; v_amount bigint; v_currency text; v_id uuid;
BEGIN
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF coalesce(p_value, 0) <= 0 THEN
    SELECT w.trigger INTO v_trigger FROM public.workflows w WHERE w.id = e.workflow_id;
    IF v_trigger ->> 'type' = 'order_paid' THEN
      SELECT o.amount, o.currency INTO v_amount, v_currency FROM public.orders o
      WHERE o.sub_account_id = e.sub_account_id AND o.contact_id = e.contact_id AND o.status = 'paid'
        AND o.paid_at >= e.enrolled_at - interval '1 day'
        AND (app.trigger_ref_ok(v_trigger, 'productId', o.product_id::text)
          OR (o.bump_product_id IS NOT NULL AND app.trigger_ref_ok(v_trigger, 'productId', o.bump_product_id::text)))
      ORDER BY o.paid_at DESC LIMIT 1;
    ELSIF v_trigger ->> 'type' = 'appointment_booked' THEN
      SELECT p.amount, p.currency INTO v_amount, v_currency
      FROM public.appointments a
      JOIN public.calendars c ON c.id = a.calendar_id AND c.sub_account_id = a.sub_account_id
      JOIN public.products p ON p.id = c.product_id AND p.sub_account_id = c.sub_account_id
      WHERE a.sub_account_id = e.sub_account_id AND a.contact_id = e.contact_id
        AND a.created_at >= e.enrolled_at - interval '1 day'
        AND app.trigger_ref_ok(v_trigger, 'calendarId', a.calendar_id::text)
      ORDER BY a.created_at DESC LIMIT 1;
    END IF;

    IF v_amount IS NULL OR v_amount <= 0 THEN
      SELECT p.amount, p.currency INTO v_amount, v_currency
      FROM public.funnels f
      JOIN public.products p ON p.sub_account_id = f.sub_account_id AND p.id::text = coalesce(
        (SELECT s.ref_id::text FROM public.funnel_steps s
          WHERE s.funnel_id = f.id AND s.kind = 'checkout' AND s.ref_id IS NOT NULL ORDER BY s.position LIMIT 1),
        nullif(f.settings ->> 'offerProductId', ''),
        nullif(f.assets ->> 'productId', ''))
      WHERE f.sub_account_id = e.sub_account_id
        AND jsonb_typeof(f.assets -> 'workflowIds') = 'array'
        AND f.assets -> 'workflowIds' ? e.workflow_id::text
      ORDER BY f.created_at LIMIT 1;
    END IF;
  END IF;

  INSERT INTO public.opportunities (agency_id, sub_account_id, pipeline_id, stage_id, contact_id, title, value, currency)
  VALUES (e.agency_id, e.sub_account_id, p_pipeline_id, p_stage_id, e.contact_id, left(p_title, 200),
    CASE WHEN coalesce(p_value, 0) > 0 THEN p_value WHEN v_amount > 0 THEN round(v_amount / 100.0, 2) ELSE 0 END,
    CASE WHEN coalesce(p_value, 0) <= 0 AND v_amount > 0 THEN upper(coalesce(v_currency, 'INR')) ELSE 'INR' END)
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
