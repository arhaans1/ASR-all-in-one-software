-- "Create deal" with duplicate deals off for the pipeline (docs/CONTACTS.md "Duplicate deals", the default): when the
-- contact already has an open deal in the pipeline, that deal is used (moved forward to the step's stage, and given the
-- value when it has none) and returned instead of a second one. Won, lost or abandoned deals don't count. "Move deal to
-- stage" creates through this function too. Otherwise the same as 0920.
CREATE OR REPLACE FUNCTION app.workflow_create_opportunity(p_id uuid, p_pipeline_id uuid, p_stage_id uuid, p_title text, p_value numeric) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e record; v_trigger jsonb; v_amount bigint; v_currency text; v_id uuid; v_allow boolean; v_open record; v_value numeric;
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

  v_value := CASE WHEN coalesce(p_value, 0) > 0 THEN p_value WHEN v_amount > 0 THEN round(v_amount / 100.0, 2) ELSE 0 END;
  v_currency := CASE WHEN coalesce(p_value, 0) <= 0 AND v_amount > 0 THEN upper(coalesce(v_currency, 'INR')) ELSE 'INR' END;

  -- Duplicate deals off (the default): the contact's open deal in this pipeline is used instead of a second one. It
  -- moves to the step's stage only when that is further along, and takes the value when it has none.
  SELECT p.allow_duplicate_deals INTO v_allow FROM public.pipelines p WHERE p.id = p_pipeline_id AND p.sub_account_id = e.sub_account_id;
  IF v_allow IS FALSE THEN
    PERFORM pg_advisory_xact_lock(hashtext('deal:' || p_pipeline_id::text || ':' || e.contact_id::text));
    SELECT o.id, cur.position AS cur_pos,
      (SELECT t.position FROM public.pipeline_stages t WHERE t.id = p_stage_id AND t.pipeline_id = p_pipeline_id) AS new_pos
    INTO v_open
    FROM public.opportunities o JOIN public.pipeline_stages cur ON cur.id = o.stage_id
    WHERE o.pipeline_id = p_pipeline_id AND o.contact_id = e.contact_id AND o.status = 'open'
    ORDER BY o.created_at DESC LIMIT 1;
    IF v_open.id IS NOT NULL THEN
      UPDATE public.opportunities SET
        stage_id = CASE WHEN v_open.new_pos > v_open.cur_pos THEN p_stage_id ELSE stage_id END,
        value = CASE WHEN value <= 0 AND v_value > 0 THEN v_value ELSE value END,
        currency = CASE WHEN value <= 0 AND v_value > 0 THEN v_currency ELSE currency END
      WHERE id = v_open.id;
      RETURN v_open.id;
    END IF;
  END IF;

  INSERT INTO public.opportunities (agency_id, sub_account_id, pipeline_id, stage_id, contact_id, title, value, currency)
  VALUES (e.agency_id, e.sub_account_id, p_pipeline_id, p_stage_id, e.contact_id, left(p_title, 200), v_value, v_currency)
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
