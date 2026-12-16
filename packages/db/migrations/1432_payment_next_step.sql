ALTER TABLE "products" ADD COLUMN "failed_url" text;--> statement-breakpoint
-- A product's "payment failed" page (docs/PAYMENTS.md "When a payment fails"): https only, like the thank-you page.
ALTER TABLE public.products ADD CONSTRAINT products_failed_url_https CHECK (failed_url IS NULL OR (failed_url ~ '^https://' AND length(failed_url) <= 500));
--> statement-breakpoint

-- The live address of a published page on the client's own verified domain (docs/FUNNELS.md "Checkout on your domain"):
-- after paying, the buyer goes on to the funnel's next step there, and {{funnel.watch_link}} points there. The domain:
-- the page's website's domain, else one whose home page is this page or a page of the same funnel, else the account's
-- oldest active site domain that isn't another website's. Null: none (the app's address is used). Only app_service.
CREATE FUNCTION app.page_live_host(p_sub_account_id uuid, p_slug text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH pg AS (
    SELECT p.id, p.website_id FROM public.pages p
    WHERE p.sub_account_id = p_sub_account_id AND p.slug = p_slug AND p.published_content IS NOT NULL
  ), funnel_pages AS (
    SELECT DISTINCT s2.page_id
    FROM pg
    JOIN public.funnel_steps s1 ON s1.page_id = pg.id AND s1.sub_account_id = p_sub_account_id
    JOIN public.funnel_steps s2 ON s2.funnel_id = s1.funnel_id AND s2.page_id IS NOT NULL
  )
  SELECT d.hostname
  FROM pg
  JOIN public.domains d ON d.sub_account_id = p_sub_account_id AND d.status = 'active' AND d.purpose = 'site'
  LEFT JOIN public.websites w ON w.domain_id = d.id
  WHERE app.sub_account_live(p_sub_account_id) AND (w.id IS NULL OR w.id IS NOT DISTINCT FROM pg.website_id)
  ORDER BY
    (w.id IS NOT NULL) DESC,
    coalesce(d.home_page_id = pg.id, false) DESC,
    coalesce(d.home_page_id IN (SELECT page_id FROM funnel_pages), false) DESC,
    d.created_at, d.hostname
  LIMIT 1;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.page_live_host(uuid, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.page_live_host(uuid, text) TO app_service;
--> statement-breakpoint

-- A funnel's live domain (docs/FUNNELS.md "Checkout on your domain"): the domain of its first published page step, so
-- its checkout link (/pay/<product>) is on the same domain as its pages and the visitor's id, click id and campaign stay
-- with them. funnel_host is internal; funnel_live_host is the team's (funnels.view), product_live_host the server's
-- (a "Checkout abandoned" message's {{order.checkout_link}}: the funnels that sell the product, live ones first).
CREATE FUNCTION app.funnel_host(p_funnel_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT x.h FROM (
    SELECT app.page_live_host(s.sub_account_id, pg.slug) AS h, s.position, s.created_at
    FROM public.funnel_steps s
    JOIN public.pages pg ON pg.id = s.page_id AND pg.sub_account_id = s.sub_account_id AND pg.published_content IS NOT NULL
    WHERE s.funnel_id = p_funnel_id
  ) x WHERE x.h IS NOT NULL ORDER BY x.position, x.created_at LIMIT 1;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.funnel_host(uuid) FROM public;
--> statement-breakpoint
CREATE FUNCTION app.funnel_live_host(p_funnel_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.funnel_host(f.id) FROM public.funnels f
  WHERE f.id = p_funnel_id AND app.can(f.sub_account_id, 'funnels.view');
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.funnel_live_host(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.funnel_live_host(uuid) TO authenticated;
--> statement-breakpoint
CREATE FUNCTION app.product_live_host(p_sub_account_id uuid, p_product_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT x.h FROM (
    SELECT app.funnel_host(f.id) AS h, f.status, f.updated_at
    FROM public.funnels f
    WHERE f.sub_account_id = p_sub_account_id
      AND (f.settings ->> 'offerProductId' = p_product_id::text OR f.assets ->> 'productId' = p_product_id::text)
  ) x WHERE x.h IS NOT NULL ORDER BY (x.status = 'published') DESC, x.updated_at DESC LIMIT 1;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.product_live_host(uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.product_live_host(uuid, uuid) TO app_service;
--> statement-breakpoint

-- After the provider's payment page (/pay/return): who paid (or tried to), the product's "payment failed" page and the
-- checkout's tracking, so the next step (or the failed page) knows the same person and campaign (docs/PAYMENTS.md
-- "After paying: the next step"). The person is only the order's own contact: the one the form's signed hand-off linked
-- (checkout_link_contact) or the one paying recorded (mark_order_paid); never one found by a typed email, so an unpaid
-- checkout with someone else's email learns nothing about them. `o` an order, `s` a subscription. Only app_service.
CREATE FUNCTION app.payment_next_step(p_kind text, p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record;
BEGIN
  IF p_kind = 'o' THEN
    SELECT o.sub_account_id, o.product_id, o.contact_id, o.status, o.tracking, p.failed_url
    INTO r FROM public.orders o LEFT JOIN public.products p ON p.id = o.product_id AND p.sub_account_id = o.sub_account_id
    WHERE o.id = p_id;
  ELSIF p_kind = 's' THEN
    SELECT s.sub_account_id, s.product_id, s.contact_id, s.status, s.tracking, p.failed_url
    INTO r FROM public.subscriptions s LEFT JOIN public.products p ON p.id = s.product_id AND p.sub_account_id = s.sub_account_id
    WHERE s.id = p_id;
  ELSE
    RETURN NULL;
  END IF;
  IF NOT FOUND OR NOT app.sub_account_live(r.sub_account_id) THEN RETURN NULL; END IF;
  RETURN jsonb_build_object(
    'sub_account_id', r.sub_account_id,
    'product_id', r.product_id,
    'contact_id', r.contact_id,
    'status', r.status,
    'failed_url', r.failed_url,
    'tracking', coalesce(r.tracking, '{}'::jsonb));
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.payment_next_step(text, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.payment_next_step(text, uuid) TO app_service;
--> statement-breakpoint

-- The watch page's after-payment reference (?asr_ty=) opens the locked video for 24 hours after the payment, and only
-- while the order is paid (docs/FUNNELS.md "Paid VSL call booking"). The page then keeps a signed watch-pass cookie,
-- and the buyer's own watch link (?v=) works as before.
CREATE OR REPLACE FUNCTION app.vsl_watch_open(p_page uuid, p_contact uuid, p_order uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE pg record; o record; c record; r record; v_contact uuid;
BEGIN
  SELECT * INTO pg FROM app.vsl_watch_page(p_page);
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF p_order IS NOT NULL THEN
    SELECT id, sub_account_id, contact_id, product_id, status, paid_at INTO o FROM public.orders WHERE id = p_order;
    IF NOT FOUND OR o.sub_account_id <> pg.sub_account_id OR o.status <> 'paid' OR o.contact_id IS NULL THEN RETURN NULL; END IF;
    IF o.paid_at IS NOT NULL AND o.paid_at < now() - interval '24 hours' THEN RETURN NULL; END IF;
    IF pg.product_id IS NOT NULL AND o.product_id::text IS DISTINCT FROM pg.product_id THEN RETURN NULL; END IF;
    v_contact := o.contact_id;
  ELSE
    v_contact := p_contact;
  END IF;
  SELECT id, first_name INTO c FROM public.contacts WHERE id = v_contact AND sub_account_id = pg.sub_account_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT watched_seconds, position_seconds, unlocked_at INTO r FROM public.vsl_watch_progress WHERE page_id = p_page AND contact_id = c.id;
  RETURN jsonb_build_object(
    'contact_id', c.id,
    'first_name', coalesce(c.first_name, ''),
    'watched', coalesce(r.watched_seconds, 0),
    'position', coalesce(r.position_seconds, 0),
    'unlock_seconds', pg.unlock_seconds,
    'unlocked', r.unlocked_at IS NOT NULL OR pg.unlock_seconds = 0);
END; $$;
