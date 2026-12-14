-- ── Contact lifecycle stage (docs/CONTACTS.md "Lifecycle stage") ──────────────────────────────────────────
-- Set automatically from payments and deals, never by hand. Highest wins:
--   customer       a successful payment (an order with an amount, a payment on an invoice, a paid invoice)
--                  or a won deal in the last 12 months
--   past_customer  paid or won earlier, nothing in the last 12 months
--   prospect       an open deal
--   lead           everything else
-- Fully refunded orders (status 'refunded') and void invoices don't count.

-- The stage and why (the newest win, else the newest open deal). Internal: no guard, so only the functions
-- below (which check the person can see the contact) call it.
CREATE FUNCTION app.lifecycle_of(p_sub_account_id uuid, p_contact_id uuid)
RETURNS TABLE(stage text, basis text, basis_at timestamptz, ref_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH wins AS (
    (SELECT o.paid_at AS at, 'payment'::text AS basis, o.id AS ref FROM public.orders o
      WHERE o.contact_id = p_contact_id AND o.sub_account_id = p_sub_account_id
        AND o.status = 'paid' AND o.amount > 0 AND o.paid_at IS NOT NULL
      ORDER BY o.paid_at DESC LIMIT 1)
    UNION ALL
    (SELECT p.paid_at, 'invoice', d.id FROM public.billing_document_payments p
      JOIN public.billing_documents d ON d.id = p.document_id AND d.sub_account_id = p.sub_account_id
      WHERE d.contact_id = p_contact_id AND d.sub_account_id = p_sub_account_id AND d.status <> 'void' AND p.amount > 0
      ORDER BY p.paid_at DESC LIMIT 1)
    UNION ALL
    (SELECT d.paid_at, 'invoice', d.id FROM public.billing_documents d
      WHERE d.contact_id = p_contact_id AND d.sub_account_id = p_sub_account_id
        AND d.kind = 'invoice' AND d.status = 'paid' AND d.paid_at IS NOT NULL
      ORDER BY d.paid_at DESC LIMIT 1)
    UNION ALL
    (SELECT op.won_at, 'deal_won', op.id FROM public.opportunities op
      WHERE op.contact_id = p_contact_id AND op.sub_account_id = p_sub_account_id
        AND op.status = 'won' AND op.won_at IS NOT NULL
      ORDER BY op.won_at DESC LIMIT 1)
  ),
  last_win AS (SELECT * FROM wins ORDER BY at DESC LIMIT 1),
  open_deal AS (
    SELECT op.created_at AS at, op.id AS ref FROM public.opportunities op
    WHERE op.contact_id = p_contact_id AND op.sub_account_id = p_sub_account_id AND op.status = 'open'
    ORDER BY op.created_at DESC LIMIT 1
  )
  SELECT
    CASE WHEN lw.at >= now() - interval '12 months' THEN 'customer'
         WHEN lw.at IS NOT NULL THEN 'past_customer'
         WHEN od.ref IS NOT NULL THEN 'prospect'
         ELSE 'lead' END,
    CASE WHEN lw.at IS NOT NULL THEN lw.basis WHEN od.ref IS NOT NULL THEN 'deal_open' END,
    coalesce(lw.at, od.at),
    coalesce(lw.ref, od.ref)
  FROM (SELECT 1) one LEFT JOIN last_win lw ON true LEFT JOIN open_deal od ON true;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.lifecycle_of(uuid, uuid) FROM public;
--> statement-breakpoint

-- A contact's stage, for the contacts list (column, filter) and MCP: null unless the person can see the contact
-- (the same check as the contacts policy).
CREATE FUNCTION app.contact_stage(p_sub_account_id uuid, p_contact_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT l.stage FROM app.lifecycle_of(p_sub_account_id, p_contact_id) l
  WHERE app.has_module(p_sub_account_id, 'contacts')
    AND EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = p_contact_id AND c.sub_account_id = p_sub_account_id)
    AND app.contact_in_scope(p_sub_account_id, p_contact_id);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.contact_stage(uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.contact_stage(uuid, uuid) TO authenticated;
--> statement-breakpoint

-- The stage with the reason, for the contact page's tooltip. The amount and the deal's name only for people with
-- that module (Payments for payments and invoices, Opportunities for deals); the stage and date for everyone who
-- can see the contact.
CREATE FUNCTION app.contact_lifecycle(p_contact_id uuid)
RETURNS TABLE(stage text, basis text, basis_at timestamptz, amount bigint, currency text, label text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT l.stage, l.basis, l.basis_at,
    CASE
      WHEN l.basis = 'payment' AND app.has_module(c.sub_account_id, 'payments') THEN (SELECT o.amount::bigint FROM public.orders o WHERE o.id = l.ref_id)
      WHEN l.basis = 'invoice' AND app.has_module(c.sub_account_id, 'payments') THEN (SELECT d.total::bigint FROM public.billing_documents d WHERE d.id = l.ref_id)
      WHEN l.basis IN ('deal_won', 'deal_open') AND app.has_module(c.sub_account_id, 'opportunities') THEN (SELECT round(op.value * 100)::bigint FROM public.opportunities op WHERE op.id = l.ref_id)
    END,
    CASE
      WHEN l.basis = 'payment' AND app.has_module(c.sub_account_id, 'payments') THEN (SELECT o.currency FROM public.orders o WHERE o.id = l.ref_id)
      WHEN l.basis = 'invoice' AND app.has_module(c.sub_account_id, 'payments') THEN (SELECT d.currency FROM public.billing_documents d WHERE d.id = l.ref_id)
      WHEN l.basis IN ('deal_won', 'deal_open') AND app.has_module(c.sub_account_id, 'opportunities') THEN (SELECT op.currency FROM public.opportunities op WHERE op.id = l.ref_id)
    END,
    CASE
      WHEN l.basis = 'invoice' AND app.has_module(c.sub_account_id, 'payments') THEN (SELECT d.number FROM public.billing_documents d WHERE d.id = l.ref_id)
      WHEN l.basis IN ('deal_won', 'deal_open') AND app.has_module(c.sub_account_id, 'opportunities') THEN (SELECT op.title FROM public.opportunities op WHERE op.id = l.ref_id)
    END
  FROM public.contacts c
  CROSS JOIN LATERAL app.lifecycle_of(c.sub_account_id, c.id) l
  WHERE c.id = p_contact_id
    AND app.has_module(c.sub_account_id, 'contacts')
    AND app.contact_in_scope(c.sub_account_id, c.id);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.contact_lifecycle(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.contact_lifecycle(uuid) TO authenticated;
