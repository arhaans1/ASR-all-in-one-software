-- Plan changes on buyers' subscriptions (docs/PAYMENTS.md "Plan changes"). Subscription products
-- with the same plan group can be switched between: a more expensive one (per day) straight away,
-- with the provider charging the difference; a cheaper one from the next renewal. Asked for by the
-- buyer (member portal) or by someone with payments.manage; the server sends it with the client's
-- keys (plan_change_claim → provider → plan_change_result).

-- What one charge of a product comes to per day (GST included), to tell upgrades from downgrades.
CREATE FUNCTION app.product_daily_rate(p_product_id uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT (SELECT g.charge FROM app.product_gst(p.id) g)::numeric
    / (CASE p.billing_interval WHEN 'week' THEN 7 WHEN 'month' THEN 30.4375 ELSE 365.25 END * coalesce(p.billing_interval_count, 1))
  FROM public.products p WHERE p.id = p_product_id;
$$;
--> statement-breakpoint

-- Why this subscription can't change plan right now (null: it can).
CREATE FUNCTION app.plan_change_problem(p_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN s.id IS NULL THEN 'subscription not found'
    WHEN s.billing <> 'subscription' THEN 'instalment plans can''t change plan'
    WHEN s.status <> 'active' OR s.provider_subscription_id IS NULL THEN 'only an active subscription can change plan'
    WHEN s.paid_count = 0 AND s.trial_ends_at IS NOT NULL THEN 'the plan can be changed after the free trial'
    WHEN s.cancel_at_period_end OR s.cancel_requested_at IS NOT NULL THEN 'this subscription is being cancelled'
    WHEN s.change_requested_at IS NOT NULL THEN CASE WHEN s.change_confirmed_at IS NOT NULL
      THEN 'a plan change is already scheduled for the next renewal' ELSE 'a plan change is already on its way' END
    END
  FROM (SELECT 1) one LEFT JOIN public.subscriptions s ON s.id = p_id;
$$;
--> statement-breakpoint

-- The products this subscription can switch to, and whether each would be now (upgrade) or from
-- the next renewal (downgrade).
CREATE FUNCTION app.plan_options(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'product_id', p.id, 'name', p.name, 'amount', (SELECT g.charge FROM app.product_gst(p.id) g), 'currency', p.currency,
    'interval', p.billing_interval, 'interval_count', coalesce(p.billing_interval_count, 1),
    'mode', CASE WHEN app.product_daily_rate(p.id) > app.product_daily_rate(cur.id) THEN 'now' ELSE 'cycle_end' END)
    ORDER BY app.product_daily_rate(p.id)), '[]'::jsonb)
  FROM public.subscriptions s
  JOIN public.products cur ON cur.id = s.product_id AND cur.plan_group IS NOT NULL
  JOIN public.products p ON p.sub_account_id = s.sub_account_id AND p.plan_group = cur.plan_group AND p.id <> cur.id
    AND p.status = 'active' AND p.billing = 'subscription' AND p.provider = s.provider AND p.currency = s.currency
  WHERE s.id = p_id AND app.plan_change_problem(s.id) IS NULL;
$$;
--> statement-breakpoint

-- Records a plan change (shared by the admin and member-portal functions below).
CREATE FUNCTION app.queue_plan_change(p_id uuid, p_product_id uuid, p_who text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record; v_problem text; v_opt jsonb;
BEGIN
  SELECT * INTO s FROM public.subscriptions WHERE id = p_id FOR UPDATE;
  v_problem := app.plan_change_problem(p_id);
  IF v_problem IS NOT NULL THEN RAISE EXCEPTION '%', v_problem USING ERRCODE = '22023'; END IF;
  SELECT o INTO v_opt FROM jsonb_array_elements(app.plan_options(p_id)) o WHERE o ->> 'product_id' = p_product_id::text;
  IF v_opt IS NULL THEN RAISE EXCEPTION 'this subscription can''t switch to that plan' USING ERRCODE = '22023'; END IF;
  UPDATE public.subscriptions SET change_product_id = p_product_id, change_mode = v_opt ->> 'mode', change_requested_at = now(),
    change_sent_at = NULL, change_confirmed_at = NULL, last_error = NULL
  WHERE id = s.id;
  PERFORM app.subscription_note(s.id, p_who || ' asked to switch "' || s.product_name || '" to "' || (v_opt ->> 'name') || '"'
    || CASE WHEN v_opt ->> 'mode' = 'now' THEN ' now (upgrade)' ELSE ' from the next renewal (downgrade)' END);
  RETURN v_opt ->> 'mode';
END; $$;
--> statement-breakpoint

-- Someone with payments.manage: the options, and asking for a change.
CREATE FUNCTION app.subscription_plan_options(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_sub uuid;
BEGIN
  SELECT sub_account_id INTO v_sub FROM public.subscriptions WHERE id = p_id;
  IF v_sub IS NULL OR NOT app.can(v_sub, 'payments.manage') THEN RETURN '[]'::jsonb; END IF;
  RETURN app.plan_options(p_id);
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.request_plan_change(p_id uuid, p_product_id uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_sub uuid;
BEGIN
  SELECT sub_account_id INTO v_sub FROM public.subscriptions WHERE id = p_id;
  IF v_sub IS NULL OR NOT app.can(v_sub, 'payments.manage') THEN
    RAISE EXCEPTION 'you don''t have permission to change subscriptions' USING ERRCODE = '42501';
  END IF;
  RETURN app.queue_plan_change(p_id, p_product_id, 'A team member');
END; $$;
--> statement-breakpoint

-- Member portal (app_service, after checking the student session): the buyer switches plan.
CREATE FUNCTION app.student_change_plan(p_sub_account_id uuid, p_contact_id uuid, p_id uuid, p_product_id uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.subscriptions WHERE id = p_id AND sub_account_id = p_sub_account_id AND contact_id = p_contact_id) THEN
    RAISE EXCEPTION 'subscription not found' USING ERRCODE = 'P0002';
  END IF;
  RETURN app.queue_plan_change(p_id, p_product_id, 'The buyer');
END; $$;
--> statement-breakpoint

-- Server: claim a change to send (once), with what the provider needs.
CREATE FUNCTION app.plan_change_claim(p_id uuid)
RETURNS TABLE (id uuid, provider text, provider_subscription_id text, mode text, product_id uuid, public_key text, encrypted_secret text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record;
BEGIN
  UPDATE public.subscriptions x SET change_sent_at = now()
  WHERE x.id = p_id AND x.change_requested_at IS NOT NULL AND x.change_sent_at IS NULL AND x.change_product_id IS NOT NULL AND x.status = 'active'
  RETURNING x.* INTO s;
  IF NOT FOUND THEN RETURN; END IF;
  RETURN QUERY SELECT s.id, s.provider, s.provider_subscription_id, s.change_mode, s.change_product_id, a.public_key, a.encrypted_secret
  FROM (SELECT 1) one
  LEFT JOIN public.payment_accounts a ON a.sub_account_id = s.sub_account_id AND a.provider = s.provider;
END; $$;
--> statement-breakpoint

-- Switches the subscription to the new product: price, name, and the course and community access.
CREATE FUNCTION app.apply_plan_change(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record; o record; n record; v_charge int;
BEGIN
  SELECT * INTO s FROM public.subscriptions WHERE id = p_id FOR UPDATE;
  IF s.change_product_id IS NULL THEN RETURN; END IF;
  SELECT * INTO n FROM public.products WHERE id = s.change_product_id;
  IF NOT FOUND THEN
    UPDATE public.subscriptions SET change_product_id = NULL, change_mode = NULL, change_requested_at = NULL, change_sent_at = NULL, change_confirmed_at = NULL WHERE id = s.id;
    RETURN;
  END IF;
  SELECT * INTO o FROM public.products WHERE id = s.product_id;
  SELECT g.charge INTO v_charge FROM app.product_gst(n.id) g;
  UPDATE public.subscriptions SET product_id = n.id, product_name = n.name, amount = coalesce(v_charge, n.amount),
    interval = n.billing_interval, interval_count = coalesce(n.billing_interval_count, 1), end_revokes_access = n.end_revokes_access,
    change_product_id = NULL, change_mode = NULL, change_requested_at = NULL, change_sent_at = NULL, change_confirmed_at = NULL, last_error = NULL
  WHERE id = s.id;
  IF s.contact_id IS NOT NULL THEN
    -- The old plan's course and community go (unless the new plan has them too), the new plan's come.
    IF o.course_id IS NOT NULL AND o.course_id IS DISTINCT FROM n.course_id THEN
      UPDATE public.course_enrollments e SET status = 'revoked'
      WHERE e.contact_id = s.contact_id AND e.course_id = o.course_id AND e.source = 'payment' AND e.status = 'active'
        AND NOT EXISTS (SELECT 1 FROM public.subscriptions x JOIN public.products px ON px.id = x.product_id
                        WHERE x.contact_id = s.contact_id AND x.id <> s.id AND x.status IN ('active', 'past_due') AND px.course_id = o.course_id);
    END IF;
    IF o.community_id IS NOT NULL AND o.community_id IS DISTINCT FROM n.community_id THEN
      UPDATE public.community_members m SET status = 'removed'
      WHERE m.contact_id = s.contact_id AND m.community_id = o.community_id AND m.source = 'payment' AND m.status = 'active'
        AND NOT EXISTS (SELECT 1 FROM public.subscriptions x JOIN public.products px ON px.id = x.product_id
                        WHERE x.contact_id = s.contact_id AND x.id <> s.id AND x.status IN ('active', 'past_due') AND px.community_id = o.community_id);
    END IF;
    IF n.course_id IS NOT NULL THEN PERFORM app.grant_course(n.course_id, s.contact_id, 'payment'); END IF;
    IF n.community_id IS NOT NULL THEN PERFORM app.grant_community(n.community_id, s.contact_id, 'payment'); END IF;
    PERFORM app.enroll_contact(s.sub_account_id, s.contact_id, 'subscription_plan_changed', n.id::text, NULL);
  END IF;
  PERFORM app.subscription_note(s.id, 'Switched from "' || s.product_name || '" to "' || n.name || '"');
END; $$;
--> statement-breakpoint

-- Server: the provider's answer. An upgrade switches now; a downgrade waits for the next renewal.
CREATE FUNCTION app.plan_change_result(p_id uuid, p_ok boolean, p_error text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record; v_name text;
BEGIN
  SELECT * INTO s FROM public.subscriptions WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR s.change_sent_at IS NULL THEN RETURN NULL; END IF;
  IF NOT p_ok THEN
    UPDATE public.subscriptions SET change_product_id = NULL, change_mode = NULL, change_requested_at = NULL, change_sent_at = NULL,
      change_confirmed_at = NULL, last_error = left(coalesce(p_error, 'The payment provider refused the plan change.'), 500)
    WHERE id = s.id;
    RETURN 'failed';
  END IF;
  IF s.change_mode = 'now' THEN
    PERFORM app.apply_plan_change(s.id);
    RETURN 'changed';
  END IF;
  UPDATE public.subscriptions SET change_confirmed_at = now(), last_error = NULL WHERE id = s.id;
  SELECT name INTO v_name FROM public.products WHERE id = s.change_product_id;
  PERFORM app.subscription_note(s.id, 'Switches to "' || coalesce(v_name, 'the new plan') || '" at the next renewal'
    || coalesce(' (' || to_char(s.current_period_end AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY') || ')', ''));
  RETURN 'scheduled';
END; $$;
--> statement-breakpoint

-- Server, before recording a charge: a scheduled downgrade takes effect with the renewal's charge.
CREATE FUNCTION app.apply_due_plan_change(p_sub_account_id uuid, p_provider text, p_provider_sub_id text, p_our_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_id uuid; s record;
BEGIN
  v_id := app.find_subscription(p_sub_account_id, p_provider, p_provider_sub_id, p_our_id);
  IF v_id IS NULL THEN RETURN false; END IF;
  SELECT * INTO s FROM public.subscriptions WHERE id = v_id;
  -- No charge is made between the confirmation and the renewal (no proration on downgrades).
  IF s.change_confirmed_at IS NULL OR s.change_mode <> 'cycle_end' THEN RETURN false; END IF;
  PERFORM app.apply_plan_change(s.id);
  RETURN true;
END; $$;
--> statement-breakpoint

-- Member portal: each subscription also lists the plans it can switch to, and a scheduled switch.
CREATE OR REPLACE FUNCTION app.student_subscriptions(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', s.id, 'product_name', s.product_name, 'billing', s.billing, 'status', s.status, 'amount', s.amount, 'currency', s.currency,
    'interval', s.interval, 'interval_count', s.interval_count, 'total_count', s.total_count, 'paid_count', s.paid_count,
    'current_period_end', s.current_period_end, 'ended_at', s.ended_at,
    'ending', s.cancel_at_period_end OR (s.cancel_requested_at IS NOT NULL AND s.cancel_mode = 'period_end'),
    'trial_ends_at', CASE WHEN s.paid_count = 0 AND s.trial_ends_at > now() THEN s.trial_ends_at END,
    'plans', app.plan_options(s.id),
    'switching_to', CASE WHEN s.change_requested_at IS NOT NULL THEN (SELECT p.name FROM public.products p WHERE p.id = s.change_product_id) END)
    ORDER BY s.created_at DESC), '[]'::jsonb)
  FROM public.subscriptions s
  WHERE s.sub_account_id = p_sub_account_id AND s.contact_id = p_contact_id AND s.status <> 'pending';
$$;
--> statement-breakpoint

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
        WHEN 'subscription_renewed' THEN coalesce(w.trigger ->> 'productId', '') IN ('', p_ref)
        WHEN 'subscription_payment_failed' THEN coalesce(w.trigger ->> 'productId', '') IN ('', p_ref)
        WHEN 'subscription_ended' THEN coalesce(w.trigger ->> 'productId', '') IN ('', p_ref)
        WHEN 'subscription_trial_started' THEN coalesce(w.trigger ->> 'productId', '') IN ('', p_ref)
        WHEN 'subscription_plan_changed' THEN coalesce(w.trigger ->> 'productId', '') IN ('', p_ref)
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
--> statement-breakpoint

-- Agency billing (ASR's plans): the owner switches Starter ⇄ Pro. Pro now (the provider charges the
-- difference); Starter from the next renewal. Server only, after the provider accepted it.
CREATE FUNCTION app.agency_plan_changed(p_provider text, p_subscription_id text, p_plan text, p_now boolean) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record;
BEGIN
  IF p_plan NOT IN ('starter', 'pro') THEN RAISE EXCEPTION 'bad plan' USING ERRCODE = '22023'; END IF;
  SELECT * INTO s FROM public.agency_subscriptions WHERE provider = p_provider AND provider_subscription_id = p_subscription_id
    AND status IN ('active', 'past_due') FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF p_now THEN
    UPDATE public.agency_subscriptions SET plan = p_plan, pending_plan = NULL WHERE agency_id = s.agency_id;
    UPDATE public.agencies SET plan = p_plan WHERE id = s.agency_id;
  ELSE
    UPDATE public.agency_subscriptions SET pending_plan = CASE WHEN p_plan = s.plan THEN NULL ELSE p_plan END WHERE agency_id = s.agency_id;
  END IF;
  RETURN s.agency_id;
END; $$;
--> statement-breakpoint
-- Server, on a plan charge: a scheduled downgrade takes effect at the renewal.
CREATE FUNCTION app.apply_agency_pending_plan(p_provider text, p_subscription_id text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record;
BEGIN
  SELECT * INTO s FROM public.agency_subscriptions WHERE provider = p_provider AND provider_subscription_id = p_subscription_id FOR UPDATE;
  IF NOT FOUND OR s.pending_plan IS NULL THEN RETURN; END IF;
  UPDATE public.agency_subscriptions SET plan = s.pending_plan, pending_plan = NULL WHERE agency_id = s.agency_id;
  IF s.status IN ('active', 'past_due') THEN UPDATE public.agencies SET plan = s.pending_plan WHERE id = s.agency_id; END IF;
END; $$;
--> statement-breakpoint
-- A new checkout or a cancellation drops a scheduled downgrade.
CREATE FUNCTION app.agency_subscription_clear_pending() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.provider_subscription_id IS DISTINCT FROM OLD.provider_subscription_id OR NEW.status = 'cancelled' THEN NEW.pending_plan := NULL; END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER agency_subscription_clear_pending BEFORE UPDATE ON public.agency_subscriptions
  FOR EACH ROW EXECUTE FUNCTION app.agency_subscription_clear_pending();
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.product_daily_rate(uuid), app.plan_change_problem(uuid), app.plan_options(uuid), app.queue_plan_change(uuid, uuid, text),
  app.subscription_plan_options(uuid), app.request_plan_change(uuid, uuid), app.student_change_plan(uuid, uuid, uuid, uuid),
  app.plan_change_claim(uuid), app.apply_plan_change(uuid), app.plan_change_result(uuid, boolean, text),
  app.apply_due_plan_change(uuid, text, text, uuid), app.agency_plan_changed(text, text, text, boolean),
  app.apply_agency_pending_plan(text, text), app.agency_subscription_clear_pending() FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.subscription_plan_options(uuid), app.request_plan_change(uuid, uuid) TO authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_change_plan(uuid, uuid, uuid, uuid), app.plan_change_claim(uuid), app.plan_change_result(uuid, boolean, text),
  app.apply_due_plan_change(uuid, text, text, uuid), app.agency_plan_changed(text, text, text, boolean), app.apply_agency_pending_plan(text, text) TO app_service;
