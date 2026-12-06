-- Payment reminders for invoices (docs/DOCUMENTS.md "Payment reminders"): the jobs tick emails the client before, on and
-- after an unpaid invoice's due date (or its next schedule part's), on the days the account picked, from the account's
-- own email. Each reminder is a row, so it's sent once.
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.billing_document_reminders FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.billing_document_reminders ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Payments users see which reminders went; only the tick (app_service) adds them.
CREATE POLICY billing_document_reminders_select ON public.billing_document_reminders FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'payments'));
--> statement-breakpoint
REVOKE ALL ON public.billing_document_reminders FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.billing_document_reminders FROM authenticated;
--> statement-breakpoint

-- What an unpaid invoice's next reminder is about: the next unpaid part of its schedule (its due date, what's left of it
-- and its name), or, without a schedule, the invoice's due date and balance. Nulls when there's nothing to remind about.
CREATE FUNCTION app.document_reminder_target(d public.billing_documents, OUT due_date date, OUT amount int, OUT part text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_balance int; v_parts jsonb; p jsonb; n bigint;
BEGIN
  IF d.paid_at IS NOT NULL OR d.kind <> 'invoice' THEN RETURN; END IF;
  v_balance := greatest(d.total - app.document_paid_so_far(d.id), 0);
  IF d.payment_schedule IS NULL THEN
    due_date := d.due_date;
    amount := v_balance;
    RETURN;
  END IF;
  v_parts := app.document_schedule(d);
  SELECT e.x, e.i INTO p, n FROM jsonb_array_elements(v_parts) WITH ORDINALITY AS e(x, i) WHERE (e.x->>'left')::int > 0 ORDER BY e.i LIMIT 1;
  IF p IS NULL THEN RETURN; END IF;
  due_date := (p->>'dueDate')::date;
  amount := least(v_balance, (p->>'left')::int);
  part := coalesce(nullif(btrim(p->>'label'), ''), 'part ' || n || ' of ' || jsonb_array_length(v_parts));
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_reminder_target(public.billing_documents) FROM public, anon, authenticated;
--> statement-breakpoint

-- The reminders to send now: sent (or viewed) unpaid invoices with reminders on, in active accounts that turned them on,
-- whose client has an email, from 9 am in the account's time zone. The reminder day is the latest of the account's days
-- that's today or up to two days ago (a missed tick catches up), after the invoice was sent, and not already sent (nor a
-- later one for the same due date). days: today minus the due date (-3: due in three days).
CREATE FUNCTION app.document_reminders_due(p_limit int)
RETURNS TABLE (id uuid, sub_account_id uuid, contact_id uuid, email text, first_name text, number text, due_date date,
  offset_days int, days int, amount int, currency text, business text, part text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT d.id, d.sub_account_id, d.contact_id, c.email, c.first_name, d.number, t.due_date, o.offset_days,
    (l.ts::date - t.due_date)::int, t.amount, d.currency, s.name, t.part
  FROM public.billing_documents d
  JOIN public.billing_settings bs ON bs.sub_account_id = d.sub_account_id AND bs.reminders_enabled
  JOIN public.sub_accounts s ON s.id = d.sub_account_id AND s.status = 'active'
  JOIN public.contacts c ON c.id = d.contact_id AND coalesce(c.email, '') <> ''
  CROSS JOIN LATERAL (SELECT now() AT TIME ZONE coalesce(nullif(s.timezone, ''), 'Asia/Kolkata') AS ts,
    coalesce(d.sent_at, d.created_at) AT TIME ZONE coalesce(nullif(s.timezone, ''), 'Asia/Kolkata') AS sent) l
  CROSS JOIN LATERAL app.document_reminder_target(d) t
  CROSS JOIN LATERAL (
    SELECT max(x) AS offset_days FROM unnest(bs.reminder_days) x
    WHERE t.due_date + x <= l.ts::date AND t.due_date + x >= l.ts::date - 2 AND t.due_date + x > l.sent::date
  ) o
  WHERE d.kind = 'invoice' AND d.status IN ('sent', 'viewed') AND d.paid_at IS NULL AND d.reminders
    AND t.due_date IS NOT NULL AND t.amount > 0 AND o.offset_days IS NOT NULL AND extract(hour FROM l.ts) >= 9
    AND NOT EXISTS (SELECT 1 FROM public.billing_document_reminders r
      WHERE r.document_id = d.id AND r.due_date = t.due_date AND r.offset_days >= o.offset_days)
  ORDER BY t.due_date, d.id
  LIMIT least(greatest(p_limit, 1), 200);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_reminders_due(int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.document_reminders_due(int) TO app_service;
--> statement-breakpoint

-- Records a reminder before it's sent; false when it was already sent (another tick got there first).
CREATE FUNCTION app.document_reminder_claim(p_id uuid, p_due date, p_offset int, p_amount int) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  WITH ins AS (
    INSERT INTO public.billing_document_reminders (agency_id, sub_account_id, document_id, due_date, offset_days, amount)
    SELECT d.agency_id, d.sub_account_id, d.id, p_due, p_offset, p_amount FROM public.billing_documents d WHERE d.id = p_id
    ON CONFLICT (document_id, due_date, offset_days) DO NOTHING
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM ins);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_reminder_claim(uuid, date, int, int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.document_reminder_claim(uuid, date, int, int) TO app_service;
