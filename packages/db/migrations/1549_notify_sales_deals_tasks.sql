CREATE INDEX "contact_tasks_due_idx" ON "contact_tasks" USING btree ("due_at") WHERE "contact_tasks"."status" = 'open' and "contact_tasks"."assigned_user_id" is not null;--> statement-breakpoint
-- Alerts about sales, payments, won deals and tasks (docs/PUSH.md "Sales and payments", "Deals and tasks"). The list
-- comes from packages/core/src/notification-types.ts.
INSERT INTO public.notification_types (key, push, email, in_app) VALUES
  ('message_whatsapp', true, false, true),
  ('message_email', true, false, true),
  ('message_social', true, false, true),
  ('message_other', true, false, true),
  ('appointment_booked', true, false, true),
  ('appointment_rescheduled', true, false, true),
  ('appointment_cancelled', true, false, true),
  ('appointment_no_show', true, false, true),
  ('form_submitted', true, false, true),
  ('sale', true, false, true),
  ('payment_received', true, false, true),
  ('payment_failed', true, false, true),
  ('payment_refunded', true, false, true),
  ('deal_won', true, false, true),
  ('task_assigned', true, false, true),
  ('task_due', true, false, true),
  ('note_mention', true, true, true),
  ('doc_mention', true, true, true),
  ('doc_comment', true, true, true),
  ('social_approval_requested', true, true, true),
  ('social_approval_decided', true, true, true),
  ('social_post_failed', true, true, true),
  ('assignment_submitted', true, true, true),
  ('community_reward', true, true, true),
  ('whatsapp_qr_unlinked', true, true, true),
  ('intake_submitted', true, false, true),
  ('onboarding_complete', true, true, true)
ON CONFLICT (key) DO UPDATE SET push = excluded.push, email = excluded.email, in_app = excluded.in_app;
--> statement-breakpoint
-- "₹1,24,999" or "$49.50" from an amount in paise / cents, like the app shows it (no ".00" on whole amounts).
CREATE FUNCTION app.money_text(p_minor bigint, p_currency text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path TO ''
AS $$
  SELECT CASE WHEN p_minor < 0 THEN '-' ELSE '' END
    || CASE upper(p_currency) WHEN 'INR' THEN '₹' WHEN 'USD' THEN '$' WHEN 'EUR' THEN '€' WHEN 'GBP' THEN '£' ELSE upper(p_currency) || ' ' END
    || CASE WHEN length(w) > 3 THEN regexp_replace(left(w, -3), '(\d)(?=(\d\d)+$)', '\1,', 'g') || ',' || right(w, 3) ELSE w END
    || CASE WHEN abs(p_minor) % 100 = 0 THEN '' ELSE '.' || lpad((abs(p_minor) % 100)::text, 2, '0') END
  FROM (SELECT (abs(p_minor) / 100)::text AS w) x;
$$;
--> statement-breakpoint
-- As before (1548), but silent while contacts are merged or a merge is undone: rows that only change contact aren't news.
CREATE OR REPLACE FUNCTION app.add_account_alerts(p_agency uuid, p_sub_account uuid, p_users uuid[], p_kind text, p_title text, p_body text, p_link text)
RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path TO ''
AS $$
  INSERT INTO public.team_notifications (agency_id, sub_account_id, user_id, kind, title, body, link)
  SELECT p_agency, p_sub_account, u, p_kind, left(p_title, 200), left(p_body, 2000), p_link
  FROM (SELECT DISTINCT unnest(p_users) AS u) x
  WHERE u IS NOT NULL AND u IS DISTINCT FROM auth.uid() AND coalesce(current_setting('app.merging', true), '') <> 'on';
$$;
--> statement-breakpoint
-- Everyone on the account who can see Payments (its owners always can), except whoever did it.
CREATE FUNCTION app.add_payment_alerts(p_agency uuid, p_sub_account uuid, p_kind text, p_title text, p_body text, p_link text, p_by uuid)
RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path TO ''
AS $$
  SELECT app.add_account_alerts(p_agency, p_sub_account,
    ARRAY(SELECT r FROM app.account_alert_recipients(p_sub_account, 'payments.view', 'payments', NULL, NULL, true) r WHERE r IS DISTINCT FROM p_by),
    p_kind, p_title, p_body, p_link);
$$;
--> statement-breakpoint
-- An order was paid. A first payment is a sale; an invoice's payment, a renewal or a later instalment is a payment.
CREATE FUNCTION app.order_paid_alert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $$
DECLARE
  v_sale boolean := NEW.document_id IS NULL AND coalesce(NEW.subscription_seq, 1) = 1;
  v_who text;
BEGIN
  IF coalesce(NEW.paid_at, now()) <= now() - interval '1 day' THEN RETURN NULL; END IF; -- old orders brought in later
  v_who := coalesce(nullif(trim(NEW.customer ->> 'name'), ''), app.contact_alert_name(NEW.contact_id), nullif(NEW.customer ->> 'email', ''), 'Someone');
  PERFORM app.add_payment_alerts(NEW.agency_id, NEW.sub_account_id, CASE WHEN v_sale THEN 'sale' ELSE 'payment_received' END,
    CASE WHEN v_sale THEN 'New sale: ' ELSE 'Payment received: ' END || CASE WHEN NEW.amount = 0 THEN 'Free' ELSE app.money_text(NEW.amount, NEW.currency) END,
    NEW.product_name || ' · ' || left(v_who, 120) || CASE WHEN NEW.subscription_seq > 1 THEN ' · Payment ' || NEW.subscription_seq ELSE '' END,
    '/s/' || NEW.sub_account_id || '/payments/transactions/' || NEW.id, NULL);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'order alert failed: %', SQLERRM;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER order_paid_alert AFTER UPDATE OF status ON public.orders FOR EACH ROW
  WHEN (NEW.status = 'paid' AND OLD.status IS DISTINCT FROM 'paid' AND OLD.status <> 'refunded') EXECUTE FUNCTION app.order_paid_alert();
--> statement-breakpoint
-- A payment someone wrote down on an invoice by hand (online ones are orders, above).
CREATE FUNCTION app.document_payment_alert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $$
DECLARE d record;
BEGIN
  SELECT b.title, b.number, b.currency, b.contact_id INTO d FROM public.billing_documents b WHERE b.id = NEW.document_id;
  PERFORM app.add_payment_alerts(NEW.agency_id, NEW.sub_account_id, 'payment_received', 'Payment received: ' || app.money_text(NEW.amount, d.currency),
    coalesce(nullif(d.title, ''), d.number, 'Invoice') || coalesce(' · ' || app.contact_alert_name(d.contact_id), ''),
    '/s/' || NEW.sub_account_id || '/payments/documents/' || NEW.document_id, NEW.created_by);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'document payment alert failed: %', SQLERRM;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER document_payment_alert AFTER INSERT ON public.billing_document_payments FOR EACH ROW WHEN (NEW.order_id IS NULL) EXECUTE FUNCTION app.document_payment_alert();
--> statement-breakpoint
CREATE FUNCTION app.payment_failed_alert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $$
DECLARE v_product text;
BEGIN
  SELECT s.product_name INTO v_product FROM public.subscriptions s WHERE s.id = NEW.subscription_id;
  PERFORM app.add_payment_alerts(NEW.agency_id, NEW.sub_account_id, 'payment_failed', 'Payment failed: ' || app.money_text(NEW.amount, NEW.currency),
    coalesce(v_product, 'Subscription') || coalesce(' · ' || app.contact_alert_name(NEW.contact_id), '') || coalesce('. ' || left(NEW.reason, 300), ''),
    '/s/' || NEW.sub_account_id || CASE WHEN NEW.contact_id IS NULL THEN '/payments' ELSE '/contacts/' || NEW.contact_id || '?tab=overview' END, NULL);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'failed payment alert failed: %', SQLERRM;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER payment_failed_alert AFTER INSERT ON public.subscription_payment_failures FOR EACH ROW EXECUTE FUNCTION app.payment_failed_alert();
--> statement-breakpoint
CREATE FUNCTION app.refund_alert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $$
DECLARE o record;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.status = 'succeeded' THEN RETURN NULL; END IF;
  SELECT x.product_name, x.contact_id, x.customer INTO o FROM public.orders x WHERE x.id = NEW.order_id;
  PERFORM app.add_payment_alerts(NEW.agency_id, NEW.sub_account_id, 'payment_refunded', 'Refunded: ' || app.money_text(NEW.amount, NEW.currency),
    coalesce(o.product_name, 'Order') || ' · ' || coalesce(nullif(trim(o.customer ->> 'name'), ''), app.contact_alert_name(o.contact_id), 'Someone'),
    '/s/' || NEW.sub_account_id || '/payments/transactions/' || NEW.order_id, NEW.requested_by);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'refund alert failed: %', SQLERRM;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER refund_alert AFTER INSERT OR UPDATE OF status ON public.refunds FOR EACH ROW WHEN (NEW.status = 'succeeded') EXECUTE FUNCTION app.refund_alert();
--> statement-breakpoint
-- Won, or moved to a stage called "Won" ("Closed won", ...). Once per win, and not for deals added already won (imports).
CREATE FUNCTION app.deal_won_alert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $$
DECLARE
  v_was boolean := OLD.status = 'won' OR EXISTS (SELECT 1 FROM public.pipeline_stages s WHERE s.id = OLD.stage_id AND s.name ~* '\mwon\M');
  v_is boolean := NEW.status = 'won' OR (NEW.status = 'open' AND EXISTS (SELECT 1 FROM public.pipeline_stages s WHERE s.id = NEW.stage_id AND s.name ~* '\mwon\M'));
BEGIN
  IF v_was OR NOT v_is THEN RETURN NULL; END IF;
  PERFORM app.add_account_alerts(NEW.agency_id, NEW.sub_account_id,
    ARRAY(SELECT app.account_alert_recipients(NEW.sub_account_id, 'opportunities.view', 'opportunities',
      array_append(coalesce(app.contact_users(NEW.contact_id), '{}'::uuid[]), NEW.owner_user_id), NULL, true)),
    'deal_won', 'Deal won: ' || NEW.title,
    concat_ws(' · ', CASE WHEN NEW.value > 0 THEN app.money_text(round(NEW.value * 100)::bigint, NEW.currency) END, app.contact_alert_name(NEW.contact_id)),
    '/s/' || NEW.sub_account_id || '/opportunities?deal=' || NEW.id);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'deal alert failed: %', SQLERRM;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER deal_won_alert AFTER UPDATE OF status, stage_id ON public.opportunities FOR EACH ROW EXECUTE FUNCTION app.deal_won_alert();
--> statement-breakpoint
-- A contact's task given to someone: only that person, and only when they can open contacts there.
CREATE FUNCTION app.task_assigned_alert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $$
BEGIN
  IF NEW.assigned_user_id IS NULL OR NEW.status <> 'open' THEN RETURN NULL; END IF;
  IF TG_OP = 'UPDATE' AND NEW.assigned_user_id IS NOT DISTINCT FROM OLD.assigned_user_id THEN RETURN NULL; END IF;
  PERFORM app.add_account_alerts(NEW.agency_id, NEW.sub_account_id,
    ARRAY(SELECT r FROM app.account_alert_recipients(NEW.sub_account_id, 'contacts.view', 'contacts', '{}'::uuid[], ARRAY[NEW.assigned_user_id], false) r WHERE r = NEW.assigned_user_id),
    'task_assigned', 'New task: ' || NEW.title,
    concat_ws(' · ', app.contact_alert_name(NEW.contact_id),
      (SELECT 'Due ' || to_char(NEW.due_at AT TIME ZONE coalesce(s.timezone, 'Asia/Kolkata'), 'Dy FMDD Mon, FMHH12:MI am') FROM public.sub_accounts s WHERE s.id = NEW.sub_account_id AND NEW.due_at IS NOT NULL)),
    '/s/' || NEW.sub_account_id || '/contacts/' || NEW.contact_id || '?tab=overview&task=' || NEW.id);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'task alert failed: %', SQLERRM;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER task_assigned_alert AFTER INSERT OR UPDATE OF assigned_user_id ON public.contact_tasks FOR EACH ROW EXECUTE FUNCTION app.task_assigned_alert();
--> statement-breakpoint
-- A project's task given to someone. Filling in a whole project gives one alert, not one per task.
CREATE FUNCTION app.project_task_assigned_alert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $$
DECLARE
  v_project text;
  v_link text := '/s/' || NEW.sub_account_id || '/projects/' || NEW.project_id;
BEGIN
  IF NEW.assignee_id IS NULL OR NEW.done THEN RETURN NULL; END IF;
  IF TG_OP = 'UPDATE' AND NEW.assignee_id IS NOT DISTINCT FROM OLD.assignee_id THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM public.team_notifications n WHERE n.user_id = NEW.assignee_id AND n.sub_account_id = NEW.sub_account_id AND n.kind = 'task_assigned'
    AND n.link = v_link AND n.read_at IS NULL AND n.created_at > now() - interval '1 hour') THEN RETURN NULL; END IF;
  SELECT p.name INTO v_project FROM public.projects p WHERE p.id = NEW.project_id;
  PERFORM app.add_account_alerts(NEW.agency_id, NEW.sub_account_id,
    ARRAY(SELECT r FROM app.account_alert_recipients(NEW.sub_account_id, 'projects.view', 'projects', '{}'::uuid[], ARRAY[NEW.assignee_id], false) r WHERE r = NEW.assignee_id),
    'task_assigned', 'New task: ' || NEW.name, coalesce(v_project, 'Project'), v_link);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'project task alert failed: %', SQLERRM;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER project_task_assigned_alert AFTER INSERT OR UPDATE OF assignee_id ON public.project_tasks FOR EACH ROW EXECUTE FUNCTION app.project_task_assigned_alert();
--> statement-breakpoint
-- Every-minute tick: contacts' tasks whose time came in the last hour and are still open. Each due time alerts once.
CREATE FUNCTION app.task_due_alerts(p_limit int) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO ''
AS $$
DECLARE
  k record;
  v_link text;
  n int := 0;
BEGIN
  FOR k IN
    SELECT x.* FROM public.contact_tasks x
    WHERE x.status = 'open' AND x.assigned_user_id IS NOT NULL AND x.due_at <= now() AND x.due_at > now() - interval '1 hour'
      AND NOT EXISTS (SELECT 1 FROM public.team_notifications t WHERE t.user_id = x.assigned_user_id AND t.sub_account_id = x.sub_account_id AND t.kind = 'task_due'
        AND t.link LIKE '%&task=' || x.id AND t.created_at >= x.due_at) -- by the task: a merge may move it to another contact
    ORDER BY x.due_at
    LIMIT greatest(1, least(coalesce(p_limit, 200), 1000))
    FOR UPDATE SKIP LOCKED
  LOOP
    v_link := '/s/' || k.sub_account_id || '/contacts/' || k.contact_id || '?tab=overview&task=' || k.id;
    PERFORM app.add_account_alerts(k.agency_id, k.sub_account_id,
      ARRAY(SELECT r FROM app.account_alert_recipients(k.sub_account_id, 'contacts.view', 'contacts', '{}'::uuid[], ARRAY[k.assigned_user_id], false) r WHERE r = k.assigned_user_id),
      'task_due', 'Task due: ' || k.title, coalesce(app.contact_alert_name(k.contact_id), 'Contact'), v_link);
    n := n + 1;
  END LOOP;
  RETURN n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.money_text(bigint, text), app.add_payment_alerts(uuid, uuid, text, text, text, text, uuid), app.order_paid_alert(), app.document_payment_alert(),
  app.payment_failed_alert(), app.refund_alert(), app.deal_won_alert(), app.task_assigned_alert(), app.project_task_assigned_alert(), app.task_due_alerts(int) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.task_due_alerts(int) TO app_service;
