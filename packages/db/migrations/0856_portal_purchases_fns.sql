-- Member portal → My account → Purchases: the signed-in buyer's paid (and refunded) orders, newest first, with their
-- GST invoice and any credit notes, so they can open and print them (docs/PAYMENTS.md "Member portal purchases").
-- Only the app server calls it, after checking the student session (granted to app_service, never anon or users).
CREATE OR REPLACE FUNCTION app.student_orders(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(x.j ORDER BY x.paid_at DESC NULLS LAST), '[]'::jsonb)
  FROM (
    SELECT o.paid_at, jsonb_build_object(
      'id', o.id, 'product_name', o.product_name, 'amount', o.amount, 'refunded_amount', o.refunded_amount,
      'currency', o.currency, 'status', o.status, 'paid_at', o.paid_at, 'subscription_seq', o.subscription_seq,
      'invoice', (SELECT jsonb_build_object('id', i.id, 'number', i.number) FROM public.invoices i
                  WHERE i.order_id = o.id AND i.sub_account_id = o.sub_account_id ORDER BY i.issued_at DESC LIMIT 1),
      'credit_notes', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'number', c.number) ORDER BY c.issued_at), '[]'::jsonb)
                       FROM public.credit_notes c JOIN public.invoices i ON i.id = c.invoice_id
                       WHERE i.order_id = o.id AND c.sub_account_id = o.sub_account_id AND c.cancelled_at IS NULL)) AS j
    FROM public.orders o
    WHERE o.sub_account_id = p_sub_account_id AND o.contact_id = p_contact_id AND o.status IN ('paid', 'refunded')
    ORDER BY o.paid_at DESC NULLS LAST
    LIMIT 100
  ) x;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_orders(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_orders(uuid, uuid) TO app_service;
