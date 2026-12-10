-- Order confirmation section (docs/FUNNELS.md "Order confirmation"): what a thank-you page shows the buyer it was sent to.
-- The page server calls it with withService after checking the signed thank-you reference (verifyThankYouRef), and shows
-- it only when sub_account_id is the page's own account. Same window as app.meta_thankyou_event: paid in the last 2 days.
-- No email or phone: only the first name, so a forwarded thank-you link shows little about the buyer.
CREATE OR REPLACE FUNCTION app.thankyou_order(p_kind text, p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE o record; s record; v_lines jsonb; v_offers jsonb; v_total bigint; v_first text;
BEGIN
  IF p_kind = 'o' THEN
    SELECT * INTO o FROM public.orders WHERE id = p_id AND status IN ('paid', 'refunded') AND paid_at > now() - interval '2 days';
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF o.subscription_id IS NOT NULL THEN RETURN app.thankyou_order('s', o.subscription_id); END IF;
    -- An upsell or downsell reference shows the whole purchase, from the first order.
    IF o.parent_order_id IS NOT NULL THEN
      SELECT * INTO o FROM public.orders WHERE id = o.parent_order_id AND sub_account_id = o.sub_account_id AND status IN ('paid', 'refunded');
      IF NOT FOUND THEN RETURN NULL; END IF;
    END IF;
    v_lines := jsonb_build_array(jsonb_build_object('name', o.product_name,
      'amount', CASE WHEN o.subtotal IS NOT NULL THEN o.subtotal - o.bump_amount ELSE o.amount - o.tax_amount END));
    IF o.bump_product_id IS NOT NULL AND o.bump_amount > 0 THEN
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('name',
        coalesce((SELECT b.name FROM public.products b WHERE b.id = o.bump_product_id AND b.sub_account_id = o.sub_account_id), 'Add-on'),
        'amount', o.bump_amount));
    END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('name', c.product_name, 'amount', c.amount) ORDER BY c.paid_at), '[]'::jsonb),
      coalesce(sum(c.amount), 0)
      INTO v_offers, v_total
      FROM public.orders c WHERE c.parent_order_id = o.id AND c.sub_account_id = o.sub_account_id AND c.status IN ('paid', 'refunded');
    v_first := nullif(split_part(btrim(coalesce(o.customer ->> 'name', '')), ' ', 1), '');
    RETURN jsonb_build_object(
      'sub_account_id', o.sub_account_id, 'kind', 'order', 'number', upper(left(o.id::text, 8)), 'paid_at', o.paid_at,
      'first_name', v_first, 'currency', o.currency,
      'lines', v_lines, 'offers', v_offers,
      'discount', o.discount, 'coupon_code', o.coupon_code, 'tax', o.tax_amount,
      'total', o.amount + v_total);
  ELSIF p_kind = 's' THEN
    SELECT * INTO s FROM public.subscriptions WHERE id = p_id AND status IN ('active', 'completed')
      AND coalesce(started_at, created_at) > now() - interval '2 days';
    IF NOT FOUND THEN RETURN NULL; END IF;
    v_first := nullif(split_part(btrim(coalesce(s.customer ->> 'name', '')), ' ', 1), '');
    RETURN jsonb_build_object(
      'sub_account_id', s.sub_account_id, 'kind', 'subscription', 'number', upper(left(s.id::text, 8)),
      'paid_at', coalesce(s.started_at, s.created_at), 'first_name', v_first, 'currency', s.currency,
      'lines', jsonb_build_array(jsonb_build_object('name', s.product_name, 'amount', s.amount)), 'offers', '[]'::jsonb,
      'discount', 0, 'coupon_code', NULL, 'tax', 0, 'total', s.amount,
      'billing', s.billing, 'interval', s.interval, 'interval_count', s.interval_count, 'total_count', s.total_count,
      'trial_ends_at', CASE WHEN s.paid_count = 0 THEN s.trial_ends_at END);
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.thankyou_order(text, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.thankyou_order(text, uuid) TO app_service;
