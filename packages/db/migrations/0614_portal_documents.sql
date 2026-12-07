-- The student portal's "Invoices and documents" (docs/DOCUMENTS.md "In the client portal"): a signed-in contact sees the
-- proposals, estimates, contracts and invoices the account sent them (never drafts or voided ones), newest first, with
-- what's left to pay and the next due date. The portal opens each on its signed link (/doc/<token>).
CREATE FUNCTION app.student_documents(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(x.doc ORDER BY x.sent DESC, x.id), '[]'::jsonb)
  FROM (
    SELECT d.id, coalesce(d.sent_at, d.created_at) AS sent,
      jsonb_build_object('id', d.id, 'kind', d.kind, 'number', d.number, 'title', d.title, 'status', d.status,
        'currency', d.currency, 'total', d.total, 'issueDate', d.issue_date,
        'left', CASE WHEN d.kind = 'invoice' AND d.paid_at IS NULL THEN greatest(0, d.total - app.document_paid_so_far(d.id)) ELSE 0 END,
        'dueDate', CASE WHEN d.kind = 'invoice' AND d.paid_at IS NULL
          THEN coalesce((SELECT (p ->> 'dueDate')::date FROM jsonb_array_elements(app.document_schedule(d)) p WHERE (p ->> 'left')::bigint > 0 LIMIT 1), d.due_date)
          ELSE d.due_date END) AS doc
    FROM public.billing_documents d
    JOIN public.sub_accounts s ON s.id = d.sub_account_id AND s.status = 'active'
    WHERE d.sub_account_id = p_sub_account_id AND d.contact_id = p_contact_id AND d.status NOT IN ('draft', 'void')
    ORDER BY coalesce(d.sent_at, d.created_at) DESC, d.id
    LIMIT 100
  ) x;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_documents(uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_documents(uuid, uuid) TO app_service;
