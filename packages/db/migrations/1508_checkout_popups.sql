-- Checkout pop-ups (docs/PAYMENTS.md "Checkout pop-ups"): one-time payments open the gateway's own window on our page,
-- with the gateway's payment page as the fallback. An order can then have two references at its gateway: either one
-- being paid is this order being paid, once.
ALTER TABLE "orders" ADD COLUMN "fallback_ref" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "checked_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "orders_fallback_ref_key" ON "orders" USING btree ("provider","fallback_ref") WHERE "orders"."fallback_ref" is not null;--> statement-breakpoint
CREATE INDEX "orders_pending_idx" ON "orders" USING btree ("created_at") WHERE "orders"."status" = 'pending';
--> statement-breakpoint

-- 0845's mark_order_paid, matching the fallback reference too.
CREATE OR REPLACE FUNCTION app.mark_order_paid(p_sub_account_id uuid, p_provider text, p_provider_ref text, p_payment_id text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  o record;
  v_contact uuid;
  v_tags text[];
  v_bump_name text;
  v_total int;
BEGIN
  SELECT * INTO o FROM public.orders
  WHERE sub_account_id = p_sub_account_id AND provider = p_provider AND (provider_ref = p_provider_ref OR fallback_ref = p_provider_ref)
  FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- Counted once: the pop-up's answer, the webhook, the return page and the jobs tick can all report the same payment (and
  -- a gateway can send a webhook again after a refund, which must not make the order paid again).
  IF o.status IN ('paid', 'refunded') THEN RETURN o.id; END IF;

  SELECT coalesce(p.tags, '{}') || ARRAY['customer'] INTO v_tags FROM public.products p WHERE p.id = o.product_id;
  IF o.bump_product_id IS NOT NULL THEN
    SELECT b.name, v_tags || coalesce(b.tags, '{}') INTO v_bump_name, v_tags FROM public.products b WHERE b.id = o.bump_product_id;
  END IF;
  IF o.subscription_id IS NOT NULL THEN
    SELECT s.total_count INTO v_total FROM public.subscriptions s WHERE s.id = o.subscription_id;
  END IF;
  -- A document's payment belongs to the document's contact (the client's details on it may be a company's).
  IF o.document_id IS NOT NULL AND o.contact_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = o.contact_id) THEN
    v_contact := o.contact_id;
    UPDATE public.contacts c SET tags = ARRAY(SELECT DISTINCT unnest(c.tags || ARRAY['customer'])) WHERE c.id = v_contact;
  -- A checkout right after a funnel's form (the hand-off linked it): that form's contact.
  ELSIF o.document_id IS NULL AND o.parent_order_id IS NULL AND o.subscription_id IS NULL AND o.contact_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = o.contact_id AND c.sub_account_id = o.sub_account_id) THEN
    v_contact := o.contact_id;
    UPDATE public.contacts c SET tags = ARRAY(SELECT DISTINCT unnest(c.tags || coalesce(v_tags, ARRAY['customer']))) WHERE c.id = v_contact;
  ELSE
  v_contact := app.upsert_public_contact(o.agency_id, o.sub_account_id,
    jsonb_build_object('first_name', split_part(o.customer ->> 'name', ' ', 1),
      'last_name', nullif(substr(o.customer ->> 'name', length(split_part(o.customer ->> 'name', ' ', 1)) + 2), ''),
      'email', o.customer ->> 'email', 'phone', o.customer ->> 'phone'),
    coalesce(v_tags, ARRAY['customer']), 'Payment: ' || o.product_name);
  END IF;
  UPDATE public.orders SET status = 'paid', paid_at = now(), provider_payment_id = left(p_payment_id, 200), contact_id = v_contact,
    -- The reference that was paid becomes the order's (refunds and one-click offers look the payment up by it).
    provider_ref = p_provider_ref,
    fallback_ref = CASE WHEN o.fallback_ref = p_provider_ref THEN o.provider_ref ELSE o.fallback_ref END
  WHERE id = o.id;
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
  VALUES (o.agency_id, o.sub_account_id, v_contact,
    'Paid ' || o.currency || ' ' || to_char(o.amount / 100.0, 'FM999999990.00') || ' for "' || o.product_name || '"'
      || CASE WHEN o.subscription_seq IS NOT NULL THEN ' (payment ' || o.subscription_seq || coalesce(' of ' || v_total, '') || ')' ELSE '' END
      || CASE WHEN v_bump_name IS NOT NULL THEN ' + order bump "' || v_bump_name || '"' ELSE '' END
      || CASE WHEN o.coupon_code IS NOT NULL THEN ' with coupon ' || o.coupon_code || ' (' || to_char(o.discount / 100.0, 'FM999999990.00') || ' off)' ELSE '' END
      || ' (' || initcap(o.provider) || ' ' || coalesce(p_payment_id, '') || ')');
  RETURN o.id;
END;
$function$;
--> statement-breakpoint

-- What the server needs to open (or open again) a pending order's payment (withService): the buyer, what they're buying
-- and its fallback. Never the gateway's keys (get_order has those).
CREATE FUNCTION app.order_payment_details(p_order_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'customer', o.customer,
    'title', left(CASE WHEN o.quantity > 1 THEN o.quantity || ' × ' ELSE '' END || o.product_name || coalesce(' + ' || b.name, ''), 250),
    'productId', o.product_id,
    'documentId', o.document_id,
    'fallbackRef', o.fallback_ref,
    'checkoutUrl', o.checkout_url,
    'subscription', o.subscription_id IS NOT NULL,
    'createdAt', o.created_at)
  FROM public.orders o
  LEFT JOIN public.products b ON b.id = o.bump_product_id
  WHERE o.id = p_order_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.order_payment_details(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.order_payment_details(uuid) TO app_service;
--> statement-breakpoint

-- Records the gateway's own payment page made as a pending order's fallback (withService). The first one stays: returns
-- the page to send the buyer to, null when the order isn't pending any more.
CREATE FUNCTION app.order_set_fallback(p_order_id uuid, p_ref text, p_url text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE o record;
BEGIN
  IF length(p_ref) > 200 OR length(p_url) > 2000 THEN RAISE EXCEPTION 'too large' USING ERRCODE = '22001'; END IF;
  SELECT id, status, fallback_ref, checkout_url INTO o FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND OR o.status <> 'pending' THEN RETURN NULL; END IF;
  -- (An offer started again after a day has a new reference and our own fallback address again: made anew.)
  IF o.fallback_ref IS NOT NULL AND o.checkout_url NOT LIKE '%/api/pay/fallback/%' THEN RETURN o.checkout_url; END IF;
  UPDATE public.orders SET fallback_ref = p_ref, checkout_url = p_url WHERE id = o.id;
  RETURN p_url;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.order_set_fallback(uuid, text, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.order_set_fallback(uuid, text, text) TO app_service;
--> statement-breakpoint

-- The jobs tick: pending one-time orders of the last 3 days whose gateway should be asked now whether they were paid (the
-- buyer closed the tab and no webhook came). Less often as they get older: every 5 minutes in the first hour, every 2
-- hours in the first day, then every 8 hours. Marks them asked, so two ticks never take the same one.
CREATE FUNCTION app.orders_to_check(p_limit int DEFAULT 10) RETURNS SETOF uuid
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.orders SET checked_at = now() WHERE id IN (
    SELECT o.id FROM public.orders o
    WHERE o.status = 'pending' AND o.subscription_id IS NULL AND o.amount > 0
      AND o.created_at > now() - interval '3 days' AND o.created_at < now() - interval '2 minutes'
      AND (o.checked_at IS NULL OR o.checked_at < now() - CASE
        WHEN o.created_at > now() - interval '1 hour' THEN interval '5 minutes'
        WHEN o.created_at > now() - interval '1 day' THEN interval '2 hours'
        ELSE interval '8 hours' END)
      AND EXISTS (SELECT 1 FROM public.payment_accounts a WHERE a.sub_account_id = o.sub_account_id AND a.provider = o.provider)
    ORDER BY o.checked_at NULLS FIRST, o.created_at DESC
    LIMIT least(greatest(coalesce(p_limit, 10), 1), 50)
    FOR UPDATE SKIP LOCKED)
  RETURNING id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.orders_to_check(int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.orders_to_check(int) TO app_service;
--> statement-breakpoint

-- PayU takes a transaction id once: another try after a failed or cancelled one gets a new reference (withService, after
-- asking PayU that the last one wasn't paid). The last one stays as the order's other reference.
CREATE FUNCTION app.order_new_ref(p_order_id uuid, p_old_ref text, p_ref text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE o record;
BEGIN
  IF length(p_ref) > 200 THEN RAISE EXCEPTION 'too large' USING ERRCODE = '22001'; END IF;
  SELECT id, status, provider, provider_ref INTO o FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND OR o.provider <> 'payu' OR o.status <> 'pending' THEN RETURN NULL; END IF;
  -- Another tab got there first: its new reference is the one to use.
  IF o.provider_ref <> p_old_ref THEN RETURN o.provider_ref; END IF;
  UPDATE public.orders SET provider_ref = p_ref, fallback_ref = p_old_ref WHERE id = o.id;
  RETURN p_ref;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.order_new_ref(uuid, text, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.order_new_ref(uuid, text, text) TO app_service;
