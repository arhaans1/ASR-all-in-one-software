-- Payment options at checkout (docs/PAYMENTS.md "Payment options"). For the public checkout page (withService): the choices
-- of `p_main` (its own label first, then its options in order) when `p_current` is that product or one of its options.
-- Only active products of the same client account and currency are offered, so an archived plan or a stray id never shows.
-- Prices are the products' own: each choice opens that product's checkout, which prices and charges it as usual.
CREATE FUNCTION app.checkout_payment_options(p_main uuid, p_current uuid)
RETURNS TABLE (product_id uuid, label text, name text, amount int, currency text, billing text, billing_interval text,
  billing_interval_count int, instalment_count int, trial_days int, is_current boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH m AS (
    SELECT p.id, p.sub_account_id, p.currency, p.payment_options AS po
    FROM public.products p
    WHERE p.id = p_main AND p.status = 'active' AND jsonb_typeof(p.payment_options -> 'options') = 'array'
  ), choice AS (
    SELECT m.id AS product_id, m.po ->> 'label' AS label, 0::bigint AS pos FROM m
    UNION ALL
    SELECT (o.value ->> 'productId')::uuid, o.value ->> 'label', o.ordinality
    FROM m, jsonb_array_elements(m.po -> 'options') WITH ORDINALITY AS o(value, ordinality)
    WHERE (o.value ->> 'productId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ), offered AS (
    SELECT p.id, left(coalesce(nullif(btrim(c.label), ''), p.name), 60) AS label, p.name, p.amount, p.currency, p.billing,
      p.billing_interval, p.billing_interval_count, p.instalment_count, p.trial_days, c.pos
    FROM choice c
    JOIN m ON true
    JOIN public.products p ON p.id = c.product_id AND p.sub_account_id = m.sub_account_id AND p.currency = m.currency AND p.status = 'active'
  )
  SELECT o.id, o.label, o.name, o.amount, o.currency, o.billing, o.billing_interval, o.billing_interval_count, o.instalment_count,
    o.trial_days, o.id = p_current
  FROM offered o
  -- Only when the page being viewed is one of the choices, and there is a real choice to make.
  WHERE EXISTS (SELECT 1 FROM offered x WHERE x.id = p_current) AND (SELECT count(*) FROM offered) > 1
  ORDER BY o.pos;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.checkout_payment_options(uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.checkout_payment_options(uuid, uuid) TO app_service;
