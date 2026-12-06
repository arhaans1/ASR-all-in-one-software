-- Recurring invoices (docs/DOCUMENTS.md "Recurring invoices"): an invoice template sent to one client on a schedule.
-- Payments users read them; people with payments.manage add, change, pause and remove them. Only the jobs tick makes the
-- invoices (app_service).
ALTER TABLE public.billing_document_templates ADD CONSTRAINT billing_document_templates_id_sub_account_key UNIQUE (id, sub_account_id);
--> statement-breakpoint
ALTER TABLE public.billing_recurring_invoices ADD CONSTRAINT billing_recurring_invoices_id_sub_account_key UNIQUE (id, sub_account_id);
--> statement-breakpoint
ALTER TABLE public.billing_recurring_invoices ADD CONSTRAINT billing_recurring_invoices_template_fk FOREIGN KEY (template_id, sub_account_id)
  REFERENCES public.billing_document_templates (id, sub_account_id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE public.billing_recurring_invoices ADD CONSTRAINT billing_recurring_invoices_contact_fk FOREIGN KEY (contact_id, sub_account_id)
  REFERENCES public.contacts (id, sub_account_id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE public.billing_recurring_invoices ADD CONSTRAINT billing_recurring_invoices_company_fk FOREIGN KEY (company_id, sub_account_id)
  REFERENCES public.companies (id, sub_account_id) ON DELETE SET NULL (company_id);
--> statement-breakpoint
ALTER TABLE public.billing_recurring_invoices ADD CONSTRAINT billing_recurring_invoices_last_document_fk FOREIGN KEY (last_document_id, sub_account_id)
  REFERENCES public.billing_documents (id, sub_account_id) ON DELETE SET NULL (last_document_id);
--> statement-breakpoint
ALTER TABLE public.billing_documents ADD CONSTRAINT billing_documents_recurring_fk FOREIGN KEY (recurring_id, sub_account_id)
  REFERENCES public.billing_recurring_invoices (id, sub_account_id) ON DELETE SET NULL (recurring_id);
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.billing_recurring_invoices FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.billing_recurring_invoices FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
ALTER TABLE public.billing_recurring_invoices ALTER COLUMN created_by SET DEFAULT auth.uid();
--> statement-breakpoint
ALTER TABLE public.billing_recurring_invoices ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY billing_recurring_invoices_select ON public.billing_recurring_invoices FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'payments'));
--> statement-breakpoint
CREATE POLICY billing_recurring_invoices_insert ON public.billing_recurring_invoices FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'payments') AND app.can(sub_account_id, 'payments.manage'));
--> statement-breakpoint
CREATE POLICY billing_recurring_invoices_update ON public.billing_recurring_invoices FOR UPDATE TO authenticated
  USING (app.has_module(sub_account_id, 'payments') AND app.can(sub_account_id, 'payments.manage'))
  WITH CHECK (app.has_module(sub_account_id, 'payments') AND app.can(sub_account_id, 'payments.manage'));
--> statement-breakpoint
CREATE POLICY billing_recurring_invoices_delete ON public.billing_recurring_invoices FOR DELETE TO authenticated
  USING (app.has_module(sub_account_id, 'payments') AND app.can(sub_account_id, 'payments.manage'));
--> statement-breakpoint
REVOKE ALL ON public.billing_recurring_invoices FROM anon;
--> statement-breakpoint
-- The team doesn't change the count or the last invoice: only the tick does (a new row starts at 0: the check trigger).
REVOKE UPDATE, TRUNCATE ON public.billing_recurring_invoices FROM authenticated;
--> statement-breakpoint
GRANT UPDATE (template_id, contact_id, client, company_id, every, unit, start_on, next_on, max_count, auto_send, status, last_error)
  ON public.billing_recurring_invoices TO authenticated;
--> statement-breakpoint

-- The nth invoice's date after the first one (n periods on, from the first date, so the 31st stays the month's end).
CREATE FUNCTION app.recurring_invoice_date(p_start date, p_every int, p_unit text, p_n int) RETURNS date
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT (p_start + make_interval(weeks => CASE WHEN p_unit = 'week' THEN p_every * p_n ELSE 0 END,
    months => CASE WHEN p_unit = 'month' THEN p_every * p_n ELSE 0 END,
    years => CASE WHEN p_unit = 'year' THEN p_every * p_n ELSE 0 END))::date;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.recurring_invoice_date(date, int, text, int) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.recurring_invoice_date(date, int, text, int) TO authenticated, app_service;
--> statement-breakpoint

-- Only invoice templates of the same account; a new one starts from its first date (not in the past).
CREATE FUNCTION app.billing_recurring_invoice_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.billing_document_templates t WHERE t.id = NEW.template_id AND t.sub_account_id = NEW.sub_account_id AND t.kind = 'invoice') THEN
    RAISE EXCEPTION 'pick an invoice template' USING ERRCODE = '22023';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.start_on < (now() AT TIME ZONE 'Asia/Kolkata')::date - 1 THEN
      RAISE EXCEPTION 'the first invoice can''t be in the past' USING ERRCODE = '22023';
    END IF;
    NEW.next_on := NEW.start_on;
    NEW.count := 0;
    NEW.last_document_id := NULL;
    NEW.last_error := NULL;
  END IF;
  IF NEW.max_count IS NOT NULL AND NEW.count >= NEW.max_count AND NEW.status = 'active' THEN NEW.status := 'ended'; END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.billing_recurring_invoice_check() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER recurring_check BEFORE INSERT OR UPDATE ON public.billing_recurring_invoices FOR EACH ROW EXECUTE FUNCTION app.billing_recurring_invoice_check();
--> statement-breakpoint

-- The recurring invoices to make now: active ones whose date has come in the account's time zone (from 9 am there), in
-- active accounts, with what the server needs to fill the template's merge fields.
CREATE FUNCTION app.recurring_invoices_due(p_limit int)
RETURNS TABLE (id uuid, sub_account_id uuid, contact_id uuid, next_on date, auto_send boolean, email text,
  template jsonb, contact jsonb, custom_values jsonb, business text, agency text, timezone text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT r.id, r.sub_account_id, r.contact_id, r.next_on, r.auto_send, nullif(c.email, ''),
    jsonb_build_object('title', t.title, 'lines', t.lines, 'body', t.body, 'notes', t.notes, 'terms', t.terms),
    jsonb_build_object('firstName', c.first_name, 'lastName', c.last_name, 'email', c.email, 'phone', c.phone,
      'companyName', coalesce(r.client ->> 'companyName', c.company_name)),
    coalesce((SELECT jsonb_object_agg(v.key, v.value) FROM public.custom_values v WHERE v.sub_account_id = r.sub_account_id), '{}'::jsonb),
    s.name, a.name, coalesce(nullif(s.timezone, ''), 'Asia/Kolkata')
  FROM public.billing_recurring_invoices r
  JOIN public.billing_document_templates t ON t.id = r.template_id
  JOIN public.contacts c ON c.id = r.contact_id
  JOIN public.sub_accounts s ON s.id = r.sub_account_id AND s.status = 'active'
  JOIN public.agencies a ON a.id = s.agency_id
  CROSS JOIN LATERAL (SELECT now() AT TIME ZONE coalesce(nullif(s.timezone, ''), 'Asia/Kolkata') AS ts) l
  WHERE r.status = 'active' AND r.next_on <= l.ts::date AND extract(hour FROM l.ts) >= 9
  ORDER BY r.next_on, r.id
  LIMIT least(greatest(p_limit, 1), 100);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.recurring_invoices_due(int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.recurring_invoices_due(int) TO app_service;
--> statement-breakpoint

-- Makes the invoice for the date p_on (once: the row is locked and its date must still be p_on): the template's lines
-- and text as filled by the server (p_doc: title, lines, notes, terms), the template's GST setting, options, due days and
-- schedule, dated p_on, for the recurring invoice's client. Sent (ready for its link) when it's emailed automatically,
-- else a draft. Moves on to the series' next date after p_on, and ends after the last one (the check trigger). Returns the invoice, or null if there's nothing
-- to do.
CREATE FUNCTION app.recurring_invoice_issue(p_id uuid, p_on date, p_doc jsonb)
RETURNS TABLE (document_id uuid, number text, total int, currency text, due_date date, sent boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE r public.billing_recurring_invoices; t public.billing_document_templates; d public.billing_documents; v_schedule jsonb;
BEGIN
  SELECT * INTO r FROM public.billing_recurring_invoices WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR r.status <> 'active' OR r.next_on <> p_on THEN RETURN; END IF;
  SELECT * INTO t FROM public.billing_document_templates WHERE id = r.template_id;
  IF jsonb_array_length(coalesce(p_doc -> 'lines', '[]'::jsonb)) = 0 THEN
    RAISE EXCEPTION 'The template has no lines.' USING ERRCODE = '22023';
  END IF;
  IF t.payment_schedule IS NOT NULL THEN
    SELECT jsonb_agg(jsonb_build_object('percent', e -> 'percent', 'dueDate', (p_on + (e ->> 'days')::int)::text, 'label', e -> 'label') ORDER BY n)
    INTO v_schedule FROM jsonb_array_elements(t.payment_schedule) WITH ORDINALITY AS x(e, n);
  END IF;
  INSERT INTO public.billing_documents (agency_id, sub_account_id, kind, title, status, contact_id, company_id, client, gst_mode,
    currency, lines, body, notes, terms, show_bank_details, payment_link, issue_date, due_date, payment_schedule, recurring_id, created_by)
  VALUES (r.agency_id, r.sub_account_id, 'invoice', left(nullif(p_doc ->> 'title', ''), 200), 'draft', r.contact_id, r.company_id, r.client,
    t.gst_mode, 'INR', p_doc -> 'lines', nullif(p_doc ->> 'body', ''), nullif(p_doc ->> 'notes', ''), nullif(p_doc ->> 'terms', ''),
    t.show_bank_details, t.payment_link, p_on, CASE WHEN t.due_days IS NULL THEN NULL ELSE p_on + t.due_days END, v_schedule, r.id, r.created_by)
  RETURNING * INTO d;
  IF d.gst_mode = 'gst' AND coalesce(d.seller ->> 'gstin', '') = '' THEN
    RAISE EXCEPTION 'Add your GSTIN in Business profile to send GST invoices, or make the template non-GST.' USING ERRCODE = '22023';
  END IF;
  IF r.auto_send THEN
    UPDATE public.billing_documents SET status = 'sent', sent_at = now() WHERE id = d.id RETURNING * INTO d;
  END IF;
  UPDATE public.billing_recurring_invoices SET count = r.count + 1, last_document_id = d.id, last_error = NULL,
    next_on = (SELECT min(x.on_date) FROM generate_series(1, 2000) k
      CROSS JOIN LATERAL (SELECT app.recurring_invoice_date(r.start_on, r.every, r.unit, k) AS on_date) x WHERE x.on_date > p_on)
  WHERE id = r.id;
  RETURN QUERY SELECT d.id, d.number, d.total, d.currency, d.due_date, r.auto_send;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.recurring_invoice_issue(uuid, date, jsonb) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.recurring_invoice_issue(uuid, date, jsonb) TO app_service;
--> statement-breakpoint

-- An invoice couldn't be made (e.g. no GSTIN): the recurring invoice pauses with the reason, for the team to fix and resume.
CREATE FUNCTION app.recurring_invoice_failed(p_id uuid, p_on date, p_error text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.billing_recurring_invoices SET status = 'paused', last_error = left(p_error, 500)
  WHERE id = p_id AND status = 'active' AND next_on = p_on;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.recurring_invoice_failed(uuid, date, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.recurring_invoice_failed(uuid, date, text) TO app_service;
