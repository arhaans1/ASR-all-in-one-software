-- Refunds (docs/PAYMENTS.md "Refunds"). Someone with payments.refund asks for a refund (a row in
-- refunds, status pending); the server sends it to the client's own Razorpay or Stripe with the
-- client's keys (refund_claim → provider → refund_finish). Refunds made in the provider's
-- dashboard arrive by signed webhook (record_provider_refund).

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.refunds FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON public.refunds FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.refunds ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.refunds FROM anon;
--> statement-breakpoint
REVOKE UPDATE, TRUNCATE ON public.refunds FROM authenticated;
--> statement-breakpoint
CREATE POLICY refunds_select ON public.refunds FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'payments'));
--> statement-breakpoint
-- Only a request: the server does the rest. Status, source and results can't be set by the user.
CREATE POLICY refunds_insert ON public.refunds FOR INSERT TO authenticated
  WITH CHECK (app.can(sub_account_id, 'payments.refund') AND source = 'app' AND status = 'pending'
    AND requested_by = auth.uid() AND provider_refund_id IS NULL AND error IS NULL);
--> statement-breakpoint

-- A request must be for a paid order of the same account, within what's left to refund, with no
-- other refund of that order still on its way.
CREATE FUNCTION app.check_refund() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE o record; v_left int;
BEGIN
  IF NEW.source <> 'app' THEN RETURN NEW; END IF;
  SELECT * INTO o FROM public.orders WHERE id = NEW.order_id AND sub_account_id = NEW.sub_account_id FOR UPDATE;
  IF NOT FOUND OR o.agency_id <> NEW.agency_id THEN RAISE EXCEPTION 'order not found' USING ERRCODE = '22023'; END IF;
  IF o.status <> 'paid' THEN RAISE EXCEPTION 'only paid orders can be refunded' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM public.refunds r WHERE r.order_id = o.id AND r.status IN ('pending', 'processing')) THEN
    RAISE EXCEPTION 'a refund of this order is already on its way' USING ERRCODE = '22023';
  END IF;
  v_left := o.amount - o.refunded_amount;
  IF NEW.amount > v_left THEN
    RAISE EXCEPTION 'you can refund at most % %', o.currency, to_char(v_left / 100.0, 'FM999999990.00') USING ERRCODE = '22023';
  END IF;
  NEW.currency := o.currency;
  NEW.reason := left(nullif(trim(NEW.reason), ''), 500);
  -- Access is only taken away when the order ends up fully refunded.
  NEW.revoke_access := NEW.revoke_access AND NEW.amount = v_left;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.check_refund() FROM public;
--> statement-breakpoint
CREATE TRIGGER check_refund BEFORE INSERT ON public.refunds FOR EACH ROW EXECUTE FUNCTION app.check_refund();
--> statement-breakpoint

-- A refund that went through: the order's refunded total, a contact note and, once the order is
-- fully refunded, "Payment refunded" automations and (if asked) the access the order gave.
CREATE FUNCTION app.apply_refund(p_refund_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; o record; v_full boolean; v_revoked boolean := false; v_products uuid[];
BEGIN
  SELECT * INTO r FROM public.refunds WHERE id = p_refund_id;
  SELECT * INTO o FROM public.orders WHERE id = r.order_id FOR UPDATE;
  UPDATE public.orders SET refunded_amount = least(amount, refunded_amount + r.amount),
    status = CASE WHEN refunded_amount + r.amount >= amount THEN 'refunded' ELSE status END
  WHERE id = o.id
  RETURNING status = 'refunded' INTO v_full;
  v_products := array_remove(ARRAY[o.product_id, o.bump_product_id], NULL);

  IF v_full AND r.revoke_access AND o.contact_id IS NOT NULL THEN
    -- Only what a payment gave: access added by hand or by an automation stays.
    UPDATE public.course_enrollments e SET status = 'revoked'
    WHERE e.contact_id = o.contact_id AND e.source = 'payment' AND e.status = 'active'
      AND e.course_id IN (SELECT p.course_id FROM public.products p WHERE p.id = ANY (v_products) AND p.course_id IS NOT NULL);
    UPDATE public.community_members m SET status = 'removed'
    WHERE m.contact_id = o.contact_id AND m.source = 'payment' AND m.status = 'active'
      AND m.community_id IN (SELECT p.community_id FROM public.products p WHERE p.id = ANY (v_products) AND p.community_id IS NOT NULL);
    v_revoked := true;
  END IF;

  IF o.contact_id IS NOT NULL THEN
    INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
    VALUES (o.agency_id, o.sub_account_id, o.contact_id, left(
      'Refunded ' || o.currency || ' ' || to_char(r.amount / 100.0, 'FM999999990.00') || ' of "' || o.product_name || '"'
        || CASE WHEN v_full THEN ' (refunded in full)' ELSE '' END
        || CASE WHEN r.reason IS NOT NULL THEN ': ' || r.reason ELSE '' END
        || CASE WHEN v_revoked THEN '. Course and community access removed' ELSE '' END
        || CASE WHEN r.source = 'provider' THEN ' (in the ' || initcap(o.provider) || ' dashboard)' ELSE '' END
        || CASE WHEN r.provider_refund_id IS NOT NULL THEN ' [' || r.provider_refund_id || ']' ELSE '' END, 1000));
    IF v_full THEN
      PERFORM app.enroll_contact(o.sub_account_id, o.contact_id, 'order_refunded', o.product_id::text, NULL);
      IF o.bump_product_id IS NOT NULL THEN
        PERFORM app.enroll_contact(o.sub_account_id, o.contact_id, 'order_refunded', o.bump_product_id::text, NULL);
      END IF;
    END IF;
  END IF;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.apply_refund(uuid) FROM public;
--> statement-breakpoint

-- The provider said a refund we counted didn't go through after all: take it off the order.
-- Access that was removed isn't given back automatically (the note says so).
CREATE FUNCTION app.reverse_refund(p_refund_id uuid, p_error text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; o record;
BEGIN
  SELECT * INTO r FROM public.refunds WHERE id = p_refund_id FOR UPDATE;
  IF r.status <> 'succeeded' THEN RETURN; END IF;
  UPDATE public.refunds SET status = 'failed', error = left(p_error, 500) WHERE id = r.id;
  UPDATE public.orders SET refunded_amount = greatest(0, refunded_amount - r.amount), status = CASE WHEN status = 'refunded' THEN 'paid' ELSE status END
  WHERE id = r.order_id
  RETURNING * INTO o;
  IF o.contact_id IS NOT NULL THEN
    INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
    VALUES (o.agency_id, o.sub_account_id, o.contact_id,
      'The refund of ' || o.currency || ' ' || to_char(r.amount / 100.0, 'FM999999990.00') || ' for "' || o.product_name || '" failed at '
        || initcap(o.provider) || CASE WHEN r.revoke_access THEN '. Access that was removed was not given back' ELSE '' END);
  END IF;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.reverse_refund(uuid, text) FROM public;
--> statement-breakpoint

-- Server: take a pending request (once) and get what's needed to send it.
CREATE FUNCTION app.refund_claim(p_refund_id uuid)
RETURNS TABLE (refund_id uuid, order_id uuid, sub_account_id uuid, provider text, provider_ref text, provider_payment_id text,
  amount int, currency text, reason text, public_key text, encrypted_secret text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record;
BEGIN
  UPDATE public.refunds f SET status = 'processing'
  WHERE f.id = p_refund_id AND f.status = 'pending' AND f.source = 'app'
  RETURNING f.* INTO r;
  IF NOT FOUND THEN RETURN; END IF;
  RETURN QUERY
  SELECT r.id, o.id, o.sub_account_id, o.provider, o.provider_ref, o.provider_payment_id, r.amount, r.currency, r.reason,
    a.public_key, a.encrypted_secret
  FROM public.orders o
  LEFT JOIN public.payment_accounts a ON a.sub_account_id = o.sub_account_id AND a.provider = o.provider
  WHERE o.id = r.order_id;
END; $$;
--> statement-breakpoint

-- Server: the provider's answer. p_payment_id fills in the order's payment id when it was missing.
CREATE FUNCTION app.refund_finish(p_refund_id uuid, p_ok boolean, p_provider_refund_id text, p_error text, p_payment_id text)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record;
BEGIN
  SELECT * INTO r FROM public.refunds WHERE id = p_refund_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF r.status <> 'processing' THEN RETURN r.status; END IF;
  IF p_payment_id IS NOT NULL THEN
    UPDATE public.orders SET provider_payment_id = left(p_payment_id, 200) WHERE id = r.order_id AND provider_payment_id IS NULL;
  END IF;
  IF p_ok THEN
    UPDATE public.refunds SET status = 'succeeded', provider_refund_id = left(p_provider_refund_id, 200) WHERE id = r.id;
    PERFORM app.apply_refund(r.id);
    RETURN 'succeeded';
  END IF;
  UPDATE public.refunds SET status = 'failed', error = left(coalesce(p_error, 'The payment provider refused the refund.'), 500) WHERE id = r.id;
  RETURN 'failed';
END; $$;
--> statement-breakpoint

-- Server, after a verified webhook: a refund the provider made or confirmed. p_app_refund_id is
-- our id when the refund was sent from the app (we put it in the provider's notes / metadata).
CREATE FUNCTION app.record_provider_refund(p_sub_account_id uuid, p_provider text, p_payment_id text, p_provider_refund_id text,
  p_amount int, p_app_refund_id uuid, p_ok boolean)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; o record; v_rid uuid; v_id uuid; v_amount int;
BEGIN
  IF p_app_refund_id IS NOT NULL THEN
    SELECT f.id INTO v_rid FROM public.refunds f WHERE f.id = p_app_refund_id AND f.sub_account_id = p_sub_account_id;
  END IF;
  IF v_rid IS NULL AND p_provider_refund_id IS NOT NULL THEN
    SELECT f.id INTO v_rid FROM public.refunds f WHERE f.sub_account_id = p_sub_account_id AND f.provider_refund_id = p_provider_refund_id;
  END IF;

  IF v_rid IS NOT NULL THEN
    SELECT * INTO r FROM public.refunds WHERE id = v_rid FOR UPDATE;
    -- A request marked failed because the provider couldn't be reached can still turn out to have gone through.
    IF r.status IN ('pending', 'processing') OR (r.status = 'failed' AND p_ok) THEN
      IF p_ok THEN
        UPDATE public.refunds SET status = 'succeeded', error = NULL, provider_refund_id = coalesce(provider_refund_id, left(p_provider_refund_id, 200)) WHERE id = r.id;
        PERFORM app.apply_refund(r.id);
      ELSE
        UPDATE public.refunds SET status = 'failed', error = 'The payment provider couldn''t complete this refund.' WHERE id = r.id;
      END IF;
    ELSIF r.status = 'succeeded' AND NOT p_ok THEN
      PERFORM app.reverse_refund(r.id, 'The payment provider couldn''t complete this refund.');
    END IF;
    RETURN r.id;
  END IF;

  -- Made in the provider's dashboard.
  IF NOT p_ok OR p_payment_id IS NULL OR p_provider_refund_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO o FROM public.orders
  WHERE sub_account_id = p_sub_account_id AND provider = p_provider AND provider_payment_id = p_payment_id AND status IN ('paid', 'refunded')
  FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_amount := least(p_amount, o.amount - o.refunded_amount);
  IF v_amount <= 0 THEN RETURN NULL; END IF;
  INSERT INTO public.refunds (agency_id, sub_account_id, order_id, amount, currency, source, status, provider_refund_id)
  VALUES (o.agency_id, o.sub_account_id, o.id, v_amount, o.currency, 'provider', 'succeeded', left(p_provider_refund_id, 200))
  RETURNING id INTO v_id;
  PERFORM app.apply_refund(v_id);
  RETURN v_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.refund_claim(uuid), app.refund_finish(uuid, boolean, text, text, text),
  app.record_provider_refund(uuid, text, text, text, int, uuid, boolean) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.refund_claim(uuid), app.refund_finish(uuid, boolean, text, text, text),
  app.record_provider_refund(uuid, text, text, text, int, uuid, boolean) TO app_service;
--> statement-breakpoint

-- "Payment refunded in full" can start automations (narrowed to one product).
CREATE OR REPLACE FUNCTION app.enroll_contact(p_sub_account_id uuid, p_contact_id uuid, p_type text, p_ref text, p_tag text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record;
BEGIN
  -- The same event may complete other runs first (exit goals).
  PERFORM app.exit_workflows(p_sub_account_id, p_contact_id, p_type, p_tag);
  FOR r IN
    SELECT w.id, w.agency_id FROM public.workflows w
    WHERE w.sub_account_id = p_sub_account_id AND w.status = 'active' AND w.trigger ->> 'type' = p_type
      AND CASE p_type
        WHEN 'form_submitted' THEN coalesce(w.trigger ->> 'formId', '') IN ('', p_ref)
        WHEN 'form_started' THEN coalesce(w.trigger ->> 'formId', '') IN ('', p_ref)
        WHEN 'appointment_booked' THEN coalesce(w.trigger ->> 'calendarId', '') IN ('', p_ref)
        WHEN 'appointment_no_show' THEN coalesce(w.trigger ->> 'calendarId', '') IN ('', p_ref)
        WHEN 'appointment_completed' THEN coalesce(w.trigger ->> 'calendarId', '') IN ('', p_ref)
        -- p_ref is "<course id>:<module number>" (1 = the course's first module).
        WHEN 'module_completed' THEN coalesce(w.trigger ->> 'courseId', '') IN ('', split_part(p_ref, ':', 1))
          AND coalesce(nullif(w.trigger ->> 'moduleNumber', ''), '0') IN ('0', split_part(p_ref, ':', 2))
        WHEN 'order_paid' THEN coalesce(w.trigger ->> 'productId', '') IN ('', p_ref)
        WHEN 'order_refunded' THEN coalesce(w.trigger ->> 'productId', '') IN ('', p_ref)
        WHEN 'tag_added' THEN lower(w.trigger ->> 'tag') = lower(p_tag)
        WHEN 'webinar_registered' THEN coalesce(w.trigger ->> 'webinarId', '') IN ('', p_ref)
        WHEN 'webinar_attended' THEN coalesce(w.trigger ->> 'webinarId', '') IN ('', p_ref)
        WHEN 'webinar_missed' THEN coalesce(w.trigger ->> 'webinarId', '') IN ('', p_ref)
        WHEN 'webinar_offer_clicked' THEN coalesce(w.trigger ->> 'webinarId', '') IN ('', p_ref)
        WHEN 'trigger_link_clicked' THEN coalesce(w.trigger ->> 'linkId', '') IN ('', p_ref)
        ELSE true END
  LOOP
    WITH ins AS (
      INSERT INTO public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id)
      VALUES (r.agency_id, p_sub_account_id, r.id, p_contact_id)
      ON CONFLICT (workflow_id, contact_id) WHERE status = 'active' DO NOTHING
      RETURNING id
    )
    INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, kind, detail)
    SELECT r.agency_id, p_sub_account_id, r.id, ins.id, p_contact_id, 'enrolled', p_type FROM ins;
  END LOOP;
END;
$$;
