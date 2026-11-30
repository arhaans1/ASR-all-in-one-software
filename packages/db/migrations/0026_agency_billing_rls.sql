-- Server-only role for trusted writes after a verified webhook (payment confirmations, agency
-- billing) and for reading encrypted payment keys. Only the app's own database login can use it;
-- the public API roles (anon, authenticated) can't.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_service') THEN
    CREATE ROLE app_service NOLOGIN;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_server') THEN
    GRANT app_service TO app_server;
  END IF;
EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
END;
$$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA app TO app_service;
--> statement-breakpoint

-- Client payments: checkout and confirmation move from anon to app_service.
REVOKE EXECUTE ON FUNCTION app.get_checkout(uuid), app.create_order(uuid, uuid, text, jsonb), app.get_order(uuid),
  app.get_webhook_secret(uuid, text), app.mark_order_paid(uuid, text, text, text) FROM anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_checkout(uuid), app.create_order(uuid, uuid, text, jsonb), app.get_order(uuid),
  app.get_webhook_secret(uuid, text), app.mark_order_paid(uuid, text, text, text) TO app_service;
--> statement-breakpoint

-- Agency subscriptions: owners (and the super admin) can see theirs; only functions write.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.agency_subscriptions FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
ALTER TABLE public.agency_subscriptions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.agency_subscriptions FROM anon, authenticated;
--> statement-breakpoint
CREATE POLICY agency_subscriptions_select ON public.agency_subscriptions FOR SELECT TO authenticated
  USING (app.is_agency_owner(agency_id));
--> statement-breakpoint

-- Records a checkout the owner just started (status "pending"). Refuses while another
-- subscription is active, so an agency never pays twice.
CREATE FUNCTION app.begin_agency_subscription(p_agency_id uuid, p_provider text, p_plan text, p_subscription_id text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.is_agency_owner(p_agency_id) THEN
    RAISE EXCEPTION 'only agency owners manage billing' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.agency_subscriptions s WHERE s.agency_id = p_agency_id AND s.status IN ('active', 'past_due')) THEN
    RAISE EXCEPTION 'already subscribed' USING ERRCODE = '23505';
  END IF;
  INSERT INTO public.agency_subscriptions (agency_id, provider, plan, provider_subscription_id, status)
  VALUES (p_agency_id, p_provider, p_plan, left(p_subscription_id, 200), 'pending')
  ON CONFLICT (agency_id) DO UPDATE SET provider = excluded.provider, plan = excluded.plan,
    provider_subscription_id = excluded.provider_subscription_id, status = 'pending', current_period_end = NULL;
END;
$$;
--> statement-breakpoint

-- Applies a verified billing event and keeps agencies.plan in step: active / past_due → the paid
-- plan; cancelled → free. Stripe's first event can carry the agency and plan (from checkout).
CREATE FUNCTION app.apply_billing_event(p_provider text, p_subscription_id text, p_status text, p_period_end timestamptz,
  p_agency_id uuid DEFAULT NULL, p_plan text DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record;
BEGIN
  IF p_status NOT IN ('active', 'past_due', 'cancelled') THEN RAISE EXCEPTION 'bad status' USING ERRCODE = '22023'; END IF;
  SELECT * INTO s FROM public.agency_subscriptions
  WHERE provider = p_provider AND provider_subscription_id = p_subscription_id FOR UPDATE;
  IF NOT FOUND THEN
    IF p_agency_id IS NULL OR p_plan IS NULL THEN RETURN NULL; END IF;
    INSERT INTO public.agency_subscriptions (agency_id, provider, plan, provider_subscription_id, status)
    VALUES (p_agency_id, p_provider, p_plan, p_subscription_id, 'pending')
    ON CONFLICT (agency_id) DO UPDATE SET provider = excluded.provider, plan = excluded.plan,
      provider_subscription_id = excluded.provider_subscription_id
    WHERE public.agency_subscriptions.status NOT IN ('active', 'past_due')
    RETURNING * INTO s;
    IF s IS NULL THEN RETURN NULL; END IF;
  END IF;
  UPDATE public.agency_subscriptions SET status = p_status, current_period_end = coalesce(p_period_end, current_period_end)
  WHERE agency_id = s.agency_id;
  UPDATE public.agencies SET plan = CASE WHEN p_status = 'cancelled' THEN 'free' ELSE s.plan END
  WHERE id = s.agency_id;
  RETURN s.agency_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.begin_agency_subscription(uuid, text, text, text), app.apply_billing_event(text, text, text, timestamptz, uuid, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.begin_agency_subscription(uuid, text, text, text) TO authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.apply_billing_event(text, text, text, timestamptz, uuid, text) TO app_service;
