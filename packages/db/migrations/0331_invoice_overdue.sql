-- "Invoice overdue" trigger (GHL's invoice overdue / payment reminder triggers): a sent or viewed invoice of a contact
-- that is still unpaid `days` days after its due date (0 = on the due date; up to 365), by the client account's own
-- calendar (its time zone). Starts once per invoice and due date (context.invoiceOverdue), so moving the due date
-- starts it again; {{invoice.*}} merge fields read context.invoiceId. Only invoices that became due in the last 7
-- days count, so turning the automation on doesn't reach back to old invoices. A contact already in the automation is
-- tried again on a later run. Run from the jobs tick; up to 200 per automation per run.
CREATE FUNCTION app.run_invoice_overdue_triggers() RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE w record; v_n int := 0; v_added int; v_days int; v_today date;
BEGIN
  FOR w IN
    SELECT wf.id, wf.agency_id, wf.sub_account_id, wf.trigger, s.timezone FROM public.workflows wf
    JOIN public.sub_accounts s ON s.id = wf.sub_account_id
    WHERE wf.status = 'active' AND wf.trigger ->> 'type' = 'invoice_overdue'
      AND app.feature_state(wf.sub_account_id, 'automations') = 'enabled'
    FOR UPDATE OF wf SKIP LOCKED
  LOOP
    v_days := least(greatest(coalesce(nullif(w.trigger ->> 'days', '')::int, 1), 0), 365);
    v_today := (now() AT TIME ZONE w.timezone)::date;
    WITH due AS (
      SELECT DISTINCT ON (d.contact_id) d.id, d.contact_id, d.id::text || '@' || d.due_date::text AS k
      FROM public.billing_documents d
      WHERE d.sub_account_id = w.sub_account_id AND d.kind = 'invoice' AND d.status IN ('sent', 'viewed')
        AND d.contact_id IS NOT NULL AND d.due_date IS NOT NULL
        AND d.due_date + v_days <= v_today AND d.due_date + v_days > v_today - 7
        AND NOT EXISTS (
          SELECT 1 FROM public.workflow_enrollments e
          WHERE e.workflow_id = w.id AND e.contact_id = d.contact_id AND e.context ->> 'invoiceOverdue' = d.id::text || '@' || d.due_date::text)
        AND NOT EXISTS (SELECT 1 FROM public.workflow_enrollments e WHERE e.workflow_id = w.id AND e.contact_id = d.contact_id AND e.status = 'active')
      ORDER BY d.contact_id, d.due_date
      LIMIT 200
    ), ins AS (
      INSERT INTO public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id, context)
      SELECT w.agency_id, w.sub_account_id, w.id, d.contact_id, jsonb_build_object('invoiceOverdue', d.k, 'invoiceId', d.id)
      FROM due d
      ON CONFLICT (workflow_id, contact_id) WHERE status = 'active' DO NOTHING
      RETURNING id, contact_id
    ), ev AS (
      INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, kind, detail)
      SELECT w.agency_id, w.sub_account_id, w.id, ins.id, ins.contact_id, 'enrolled', 'invoice_overdue' FROM ins
      RETURNING 1
    )
    SELECT count(*) INTO v_added FROM ev;
    v_n := v_n + v_added;
  END LOOP;
  RETURN v_n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.run_invoice_overdue_triggers() FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.run_invoice_overdue_triggers() TO app_service;
--> statement-breakpoint
-- {{invoice.*}} merge fields: the invoice this run started from (context.invoiceId), in the run's own account.
CREATE FUNCTION app.workflow_invoice(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', d.id, 'number', d.number, 'title', d.title, 'total', d.total, 'paid_amount', coalesce(d.paid_amount, 0),
    'currency', d.currency, 'due_date', d.due_date, 'issue_date', d.issue_date, 'status', d.status)
  FROM public.workflow_enrollments e
  JOIN public.billing_documents d ON d.id::text = e.context ->> 'invoiceId' AND d.sub_account_id = e.sub_account_id
  WHERE e.id = p_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_invoice(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_invoice(uuid) TO app_service;
