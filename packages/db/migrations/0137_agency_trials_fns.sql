-- Free trials on ASR's own plans (docs/PAYMENTS.md "Agency billing"). One per agency: once an agency
-- has had a live paid plan (first_active_at), it isn't offered another trial.
CREATE FUNCTION app.agency_subscription_first_active() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.status IN ('active', 'past_due') AND NEW.first_active_at IS NULL THEN NEW.first_active_at := now(); END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER agency_subscription_first_active BEFORE INSERT OR UPDATE ON public.agency_subscriptions
  FOR EACH ROW EXECUTE FUNCTION app.agency_subscription_first_active();
--> statement-breakpoint
UPDATE public.agency_subscriptions SET first_active_at = created_at WHERE status <> 'pending' AND first_active_at IS NULL;
--> statement-breakpoint

-- The owner's checkout just started (begin_agency_subscription) with a free trial: shown on the
-- billing page until the first charge. Display only; the provider holds the real start date.
CREATE FUNCTION app.set_agency_trial(p_agency_id uuid, p_days int) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.is_agency_owner(p_agency_id) THEN
    RAISE EXCEPTION 'only agency owners manage billing' USING ERRCODE = '42501';
  END IF;
  UPDATE public.agency_subscriptions SET trial_ends_at = CASE WHEN p_days BETWEEN 1 AND 365 THEN now() + make_interval(days => p_days) END
  WHERE agency_id = p_agency_id AND status = 'pending' AND first_active_at IS NULL;
END; $$;
--> statement-breakpoint
-- A new checkout without a trial clears the old one.
CREATE FUNCTION app.agency_subscription_clear_trial() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.provider_subscription_id IS DISTINCT FROM OLD.provider_subscription_id THEN NEW.trial_ends_at := NULL; END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER agency_subscription_clear_trial BEFORE UPDATE ON public.agency_subscriptions
  FOR EACH ROW EXECUTE FUNCTION app.agency_subscription_clear_trial();
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.set_agency_trial(uuid, int), app.agency_subscription_first_active(), app.agency_subscription_clear_trial() FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.set_agency_trial(uuid, int) TO authenticated;
