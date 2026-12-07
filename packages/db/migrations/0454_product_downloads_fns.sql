-- Digital downloads, server only (withService): the files a paid order or subscription gives on the thank-you page,
-- and {{order.download_link}} in automations (the contact's latest paid purchase with a file).

-- The files of a paid order (its product, order bump and paid upsells / downsells) or of an active / completed
-- subscription. Nothing for unpaid or refunded ones.
CREATE FUNCTION app.paid_downloads(p_order uuid, p_subscription uuid)
RETURNS TABLE (name text, url text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(p.download_name, p.name), p.download_url
  FROM (
    SELECT o.product_id AS pid, 1 AS pos, o.created_at FROM public.orders o WHERE o.id = p_order AND o.status = 'paid'
    UNION ALL
    SELECT o.bump_product_id, 2, o.created_at FROM public.orders o WHERE o.id = p_order AND o.status = 'paid' AND o.bump_product_id IS NOT NULL
    UNION ALL
    SELECT x.product_id, 3, x.created_at FROM public.orders x JOIN public.orders o ON o.id = x.parent_order_id AND o.sub_account_id = x.sub_account_id
    WHERE o.id = p_order AND o.status = 'paid' AND x.status = 'paid'
    UNION ALL
    SELECT s.product_id, 1, s.created_at FROM public.subscriptions s WHERE s.id = p_subscription AND s.status IN ('active', 'completed')
  ) q
  JOIN public.products p ON p.id = q.pid
  WHERE p.download_url IS NOT NULL
  ORDER BY q.pos, q.created_at;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.paid_downloads(uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.paid_downloads(uuid, uuid) TO app_service;
--> statement-breakpoint

-- {{order.download_link}} / {{order.download_name}}: the run's contact's latest paid purchase (order, its bump, or an
-- active / completed subscription) whose product has a file, preferring the "Payment received" trigger's product.
CREATE FUNCTION app.workflow_download(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('name', coalesce(p.download_name, p.name), 'url', p.download_url)
  FROM public.workflow_enrollments e
  JOIN public.workflows w ON w.id = e.workflow_id
  JOIN LATERAL (
    SELECT o.product_id AS pid, o.created_at FROM public.orders o
    WHERE o.sub_account_id = e.sub_account_id AND o.contact_id = e.contact_id AND o.status = 'paid'
    UNION ALL
    SELECT o.bump_product_id, o.created_at FROM public.orders o
    WHERE o.sub_account_id = e.sub_account_id AND o.contact_id = e.contact_id AND o.status = 'paid' AND o.bump_product_id IS NOT NULL
    UNION ALL
    SELECT s.product_id, s.created_at FROM public.subscriptions s
    WHERE s.sub_account_id = e.sub_account_id AND s.contact_id = e.contact_id AND s.status IN ('active', 'completed')
  ) q ON true
  JOIN public.products p ON p.id = q.pid AND p.sub_account_id = e.sub_account_id
  WHERE e.id = p_id AND p.download_url IS NOT NULL
  ORDER BY (p.id::text = coalesce(w.trigger ->> 'productId', '') OR coalesce(w.trigger -> 'productIds', '[]'::jsonb) ? p.id::text) DESC, q.created_at DESC
  LIMIT 1;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_download(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_download(uuid) TO app_service;
