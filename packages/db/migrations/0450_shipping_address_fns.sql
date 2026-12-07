-- Shipping address at checkout (docs/PAYMENTS.md "Shipping address").
-- Whether a product's checkout asks for an address (public checkout page and the checkout start, withService).
CREATE FUNCTION app.product_collects_address(p_product uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((SELECT p.collect_address FROM public.products p WHERE p.id = p_product), false);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.product_collects_address(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.product_collects_address(uuid) TO app_service;
--> statement-breakpoint
-- Saves the address on a checkout that was just started (withService, right after create_checkout_order or
-- create_subscription_checkout): only while it is pending, has none yet, and its product asks for one.
CREATE FUNCTION app.save_checkout_address(p_kind text, p_id uuid, p_address jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  n int;
BEGIN
  IF jsonb_typeof(p_address) IS DISTINCT FROM 'object' OR pg_column_size(p_address) > 2000 THEN
    RAISE EXCEPTION 'invalid address' USING ERRCODE = '22023';
  END IF;
  IF p_kind = 'order' THEN
    UPDATE public.orders o SET shipping_address = p_address
    FROM public.products p
    WHERE o.id = p_id AND p.id = o.product_id AND p.collect_address AND o.status = 'pending' AND o.shipping_address IS NULL;
  ELSIF p_kind = 'subscription' THEN
    UPDATE public.subscriptions s SET shipping_address = p_address
    FROM public.products p
    WHERE s.id = p_id AND p.id = s.product_id AND p.collect_address AND s.status = 'pending' AND s.shipping_address IS NULL;
  ELSE
    RAISE EXCEPTION 'unknown kind %', p_kind USING ERRCODE = '22023';
  END IF;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.save_checkout_address(text, uuid, jsonb) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.save_checkout_address(text, uuid, jsonb) TO app_service;
--> statement-breakpoint
-- An upsell or downsell ships to the address of the order it follows, when its product asks for one.
CREATE FUNCTION app.offer_order_address() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.parent_order_id IS NOT NULL AND NEW.shipping_address IS NULL
     AND (SELECT p.collect_address FROM public.products p WHERE p.id = NEW.product_id) THEN
    NEW.shipping_address := (SELECT o.shipping_address FROM public.orders o WHERE o.id = NEW.parent_order_id);
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.offer_order_address() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER orders_offer_address BEFORE INSERT ON public.orders FOR EACH ROW EXECUTE FUNCTION app.offer_order_address();
