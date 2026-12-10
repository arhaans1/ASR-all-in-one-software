-- When a recurring payment fails (docs/PAYMENTS.md "When a recurring payment fails"). Arhaan's rule: a failed
-- instalment or renewal pauses the course and community access the product gave, the buyer is emailed a link to
-- pay, and the access comes back by itself once the payment goes through. Each failed charge is kept on the contact.

-- Who access was paused for. A plain column in the schema; the link to the subscription is kept here.
ALTER TABLE public.course_enrollments ADD CONSTRAINT course_enrollments_paused_subscription_fk
  FOREIGN KEY (paused_subscription_id) REFERENCES public.subscriptions(id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE public.community_members ADD CONSTRAINT community_members_paused_subscription_fk
  FOREIGN KEY (paused_subscription_id) REFERENCES public.subscriptions(id) ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX course_enrollments_paused_subscription_idx ON public.course_enrollments (paused_subscription_id) WHERE paused_subscription_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX community_members_paused_subscription_idx ON public.community_members (paused_subscription_id) WHERE paused_subscription_id IS NOT NULL;
--> statement-breakpoint

-- Failed charges: payments users read them; only the server's functions below write them.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.subscription_payment_failures FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.subscription_payment_failures FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.subscription_payment_failures ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.subscription_payment_failures FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.subscription_payment_failures FROM authenticated;
--> statement-breakpoint
CREATE POLICY subscription_payment_failures_select ON public.subscription_payment_failures FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'payments'));
--> statement-breakpoint


-- Internal: the status of a subscription changes. Past due pauses the access its product gave through a payment
-- (unless another live subscription to the same product keeps it); paid again (active or completed) gives it back;
-- ended (cancelled) leaves it removed. BEFORE UPDATE, so the subscription's own access_paused_at is set on the row.
CREATE FUNCTION app.subscription_access_on_status() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p record; v_n int := 0; v_m int := 0;
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NEW; END IF;
  SELECT pr.course_id, pr.community_id INTO p FROM public.products pr WHERE pr.id = NEW.product_id;

  -- A subscription the seller paused (paused_at, docs/PAYMENTS.md "Pausing") keeps its access: no charges are due.
  IF NEW.status = 'past_due' AND OLD.status = 'active' AND NEW.paused_at IS NULL THEN
    NEW.access_paused_at := now();
    IF NEW.contact_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.subscriptions o WHERE o.contact_id = NEW.contact_id AND o.product_id = NEW.product_id
        AND o.id <> NEW.id AND o.status = 'active') THEN
      IF p.course_id IS NOT NULL THEN
        UPDATE public.course_enrollments e SET status = 'revoked', paused_subscription_id = NEW.id
        WHERE e.contact_id = NEW.contact_id AND e.course_id = p.course_id AND e.source = 'payment' AND e.status = 'active';
        GET DIAGNOSTICS v_n = ROW_COUNT;
      END IF;
      IF p.community_id IS NOT NULL THEN
        UPDATE public.community_members m SET status = 'removed', paused_subscription_id = NEW.id
        WHERE m.contact_id = NEW.contact_id AND m.community_id = p.community_id AND m.source = 'payment' AND m.status = 'active';
        GET DIAGNOSTICS v_m = ROW_COUNT;
      END IF;
      IF v_n + v_m > 0 THEN
        INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
        VALUES (NEW.agency_id, NEW.sub_account_id, NEW.contact_id,
          left('Course and community access from "' || NEW.product_name || '" paused until the payment goes through', 1000));
      END IF;
    END IF;

  ELSIF NEW.status = 'past_due' THEN
    NULL; -- past due while paused by the seller: access stays.

  ELSIF OLD.status = 'past_due' AND NEW.status IN ('active', 'completed') THEN
    NEW.access_paused_at := NULL;
    UPDATE public.course_enrollments e SET status = 'active', paused_subscription_id = NULL WHERE e.paused_subscription_id = NEW.id;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    UPDATE public.community_members m SET status = 'active', paused_subscription_id = NULL WHERE m.paused_subscription_id = NEW.id;
    GET DIAGNOSTICS v_m = ROW_COUNT;
    UPDATE public.subscription_payment_failures f SET resolved_at = now() WHERE f.subscription_id = NEW.id AND f.resolved_at IS NULL;
    IF v_n + v_m > 0 AND NEW.contact_id IS NOT NULL THEN
      INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
      VALUES (NEW.agency_id, NEW.sub_account_id, NEW.contact_id,
        left('Payment for "' || NEW.product_name || '" received: course and community access restored', 1000));
    END IF;

  ELSIF NEW.status IN ('cancelled', 'completed') THEN
    -- Ended without paying: the paused access stays removed.
    NEW.access_paused_at := NULL;
    UPDATE public.course_enrollments e SET paused_subscription_id = NULL WHERE e.paused_subscription_id = NEW.id;
    UPDATE public.community_members m SET paused_subscription_id = NULL WHERE m.paused_subscription_id = NEW.id;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.subscription_access_on_status() FROM public;
--> statement-breakpoint
CREATE TRIGGER subscription_access_on_status BEFORE UPDATE OF status ON public.subscriptions
  FOR EACH ROW EXECUTE FUNCTION app.subscription_access_on_status();
--> statement-breakpoint


-- Server, after a verified webhook: a recurring charge failed. Records it once (per provider reference), keeps the
-- provider's page for paying it, and moves the subscription to past due (which pauses the access, above).
CREATE FUNCTION app.subscription_payment_failed(p_sub_account_id uuid, p_provider text, p_provider_sub_id text, p_our_id uuid,
  p_ref text, p_amount int, p_reason text, p_pay_url text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_id uuid; s record;
BEGIN
  IF p_ref IS NULL OR length(p_ref) NOT BETWEEN 1 AND 200 THEN RETURN NULL; END IF;
  v_id := app.find_subscription(p_sub_account_id, p_provider, p_provider_sub_id, p_our_id);
  IF v_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO s FROM public.subscriptions WHERE id = v_id FOR UPDATE;
  -- Only a live subscription that has started can fail a renewal (a checkout never paid is just pending).
  IF s.status NOT IN ('active', 'past_due') THEN RETURN v_id; END IF;
  INSERT INTO public.subscription_payment_failures (agency_id, sub_account_id, subscription_id, contact_id, provider, provider_ref,
    amount, currency, reason)
  VALUES (s.agency_id, s.sub_account_id, s.id, s.contact_id, s.provider, p_ref, greatest(coalesce(nullif(p_amount, 0), s.amount), 0),
    s.currency, nullif(left(btrim(coalesce(p_reason, '')), 500), ''))
  ON CONFLICT (subscription_id, provider_ref) DO NOTHING;
  IF p_pay_url IS NOT NULL AND p_pay_url LIKE 'https://%' AND length(p_pay_url) <= 2000 THEN
    UPDATE public.subscriptions SET pay_url = p_pay_url WHERE id = s.id;
  END IF;
  PERFORM app.set_subscription_state(s.id, 'past_due', NULL, NULL);
  RETURN v_id;
END; $$;
--> statement-breakpoint


-- Server (the jobs tick): failed charges whose buyer hasn't been emailed the "Pay now" link yet. Only while the
-- subscription is still past due, the buyer has an email, and the failure (or a resend) is under 7 days old.
CREATE FUNCTION app.payment_failure_emails_due(p_limit int)
RETURNS TABLE (id uuid, subscription_id uuid, sub_account_id uuid, contact_id uuid, email text, first_name text, product_name text,
  amount int, currency text, billing text, business text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT f.id, s.id, f.sub_account_id, c.id, c.email, c.first_name, s.product_name, f.amount, f.currency, s.billing, sa.name
  FROM public.subscription_payment_failures f
  JOIN public.subscriptions s ON s.id = f.subscription_id AND s.status = 'past_due'
  JOIN public.contacts c ON c.id = coalesce(f.contact_id, s.contact_id) AND nullif(c.email, '') IS NOT NULL
  JOIN public.sub_accounts sa ON sa.id = f.sub_account_id AND sa.status = 'active'
  WHERE f.emailed_at IS NULL AND f.resolved_at IS NULL AND f.updated_at > now() - interval '7 days'
  ORDER BY f.updated_at
  LIMIT least(greatest(p_limit, 1), 200);
$$;
--> statement-breakpoint


-- Server: marks one as emailed before the email goes (true only the first time), so it's sent once.
CREATE FUNCTION app.payment_failure_mark_emailed(p_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  WITH u AS (
    UPDATE public.subscription_payment_failures SET emailed_at = now()
    WHERE id = p_id AND emailed_at IS NULL AND resolved_at IS NULL RETURNING 1
  ) SELECT EXISTS (SELECT 1 FROM u);
$$;
--> statement-breakpoint


-- Server, after checking the signed "Pay now" link: where to send the buyer.
CREATE FUNCTION app.subscription_retry_target(p_id uuid)
RETURNS TABLE (status text, pay_url text, product_name text, business text, provider text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.status, s.pay_url, s.product_name, sa.name, s.provider
  FROM public.subscriptions s JOIN public.sub_accounts sa ON sa.id = s.sub_account_id
  WHERE s.id = p_id;
$$;
--> statement-breakpoint


-- Someone with payments.manage sends the buyer the "Pay now" email again (the jobs tick sends it within a minute).
-- Takes a failure id, or a subscription id (its latest open failure).
CREATE FUNCTION app.request_payment_retry_email(p_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE f record;
BEGIN
  SELECT x.* INTO f FROM public.subscription_payment_failures x
  WHERE (x.id = p_id OR x.subscription_id = p_id) AND x.resolved_at IS NULL
  ORDER BY x.failed_at DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.subscription_payment_failures x WHERE (x.id = p_id OR x.subscription_id = p_id)
               AND app.can(x.sub_account_id, 'payments.manage')) THEN
      RAISE EXCEPTION 'that payment has already been made' USING ERRCODE = '22023';
    END IF;
    RAISE EXCEPTION 'failed payment not found' USING ERRCODE = '42501';
  END IF;
  IF NOT app.can(f.sub_account_id, 'payments.manage') THEN
    RAISE EXCEPTION 'you don''t have permission to manage payments' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.subscriptions s WHERE s.id = f.subscription_id AND s.status = 'past_due') THEN
    RAISE EXCEPTION 'this subscription isn''t waiting for a payment' USING ERRCODE = '22023';
  END IF;
  UPDATE public.subscription_payment_failures SET emailed_at = NULL WHERE id = f.id;
  RETURN f.id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.request_payment_retry_email(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.request_payment_retry_email(uuid) TO authenticated;
--> statement-breakpoint


REVOKE ALL ON FUNCTION app.subscription_payment_failed(uuid, text, text, uuid, text, int, text, text),
  app.payment_failure_emails_due(int), app.payment_failure_mark_emailed(uuid), app.subscription_retry_target(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.subscription_payment_failed(uuid, text, text, uuid, text, int, text, text),
  app.payment_failure_emails_due(int), app.payment_failure_mark_emailed(uuid), app.subscription_retry_target(uuid) TO app_service;
