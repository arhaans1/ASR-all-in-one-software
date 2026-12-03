-- Free trials on subscription products (docs/PAYMENTS.md "Free trials"). The buyer sets up the
-- card or mandate at checkout and pays nothing; the provider makes the first charge when the trial
-- ends (Razorpay: a subscription starting later, with a refunded ₹5 check; Stripe:
-- trial_period_days). The trial gives the course and community straight away and starts "Free
-- trial started" automations. One trial per buyer (email) per product.

-- How many trial days this buyer gets (0: none, or they've had this product before).
CREATE FUNCTION app.product_trial_days(p_product_id uuid, p_email text) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN p.billing = 'subscription' AND coalesce(p.trial_days, 0) > 0
    AND (p_email IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.subscriptions s WHERE s.product_id = p.id AND s.status <> 'pending'
        AND lower(s.customer ->> 'email') = lower(trim(p_email))))
    THEN p.trial_days ELSE 0 END
  FROM public.products p WHERE p.id = p_product_id;
$$;
--> statement-breakpoint
-- The checkout just made was given a trial (server, right after create_subscription_checkout).
CREATE FUNCTION app.set_subscription_trial(p_id uuid, p_days int) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.subscriptions SET trial_days = p_days WHERE id = p_id AND status = 'pending' AND p_days BETWEEN 1 AND 365;
$$;
--> statement-breakpoint
-- What the server needs to confirm a checkout's trial.
CREATE FUNCTION app.subscription_trial_info(p_id uuid) RETURNS TABLE (trial_days int, trial_ends_at timestamptz, paid_count int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.trial_days, s.trial_ends_at, s.paid_count FROM public.subscriptions s WHERE s.id = p_id;
$$;
--> statement-breakpoint

-- Server, after a verified callback, return or webhook: the buyer finished a trial checkout (card or
-- mandate set up, nothing charged). Makes the contact, gives the course and community, starts
-- "Free trial started" automations. Idempotent.
CREATE FUNCTION app.subscription_trial_started(p_sub_account_id uuid, p_provider text, p_provider_sub_id text, p_our_id uuid, p_trial_end timestamptz)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record; v_id uuid; v_contact uuid; v_tags text[]; p record; v_end timestamptz;
BEGIN
  v_id := app.find_subscription(p_sub_account_id, p_provider, p_provider_sub_id, p_our_id);
  IF v_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO s FROM public.subscriptions WHERE id = v_id FOR UPDATE;
  IF coalesce(s.trial_days, 0) = 0 OR s.trial_ends_at IS NOT NULL OR s.paid_count > 0 OR s.status NOT IN ('pending', 'active') THEN RETURN s.id; END IF;
  v_end := coalesce(p_trial_end, now() + make_interval(days => s.trial_days));
  IF v_end > now() + make_interval(days => s.trial_days + 2) THEN v_end := now() + make_interval(days => s.trial_days); END IF;

  SELECT pr.tags, pr.course_id, pr.community_id INTO p FROM public.products pr WHERE pr.id = s.product_id;
  v_tags := coalesce(p.tags, '{}') || ARRAY['trial'];
  v_contact := app.upsert_public_contact(s.agency_id, s.sub_account_id,
    jsonb_build_object('first_name', split_part(s.customer ->> 'name', ' ', 1),
      'last_name', nullif(substr(s.customer ->> 'name', length(split_part(s.customer ->> 'name', ' ', 1)) + 2), ''),
      'email', s.customer ->> 'email', 'phone', s.customer ->> 'phone'),
    v_tags, 'Free trial: ' || s.product_name);
  UPDATE public.subscriptions SET status = 'active', contact_id = v_contact, started_at = coalesce(started_at, now()),
    trial_ends_at = v_end, current_period_end = v_end, last_error = NULL
  WHERE id = s.id;
  IF p.course_id IS NOT NULL THEN PERFORM app.grant_course(p.course_id, v_contact, 'payment'); END IF;
  IF p.community_id IS NOT NULL THEN PERFORM app.grant_community(p.community_id, v_contact, 'payment'); END IF;
  PERFORM app.subscription_note(s.id, 'Started a ' || s.trial_days || '-day free trial of "' || s.product_name || '". First charge on '
    || to_char(v_end AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY') || ' (' || initcap(s.provider) || ')');
  PERFORM app.enroll_contact(s.sub_account_id, v_contact, 'subscription_trial_started', s.product_id::text, NULL);
  RETURN s.id;
END; $$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.set_subscription_state(p_id uuid, p_status text, p_period_end timestamptz, p_cancel_at_period_end boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record; v_new text; v_what text;
BEGIN
  SELECT * INTO s FROM public.subscriptions WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE public.subscriptions SET current_period_end = coalesce(p_period_end, current_period_end),
    cancel_at_period_end = coalesce(p_cancel_at_period_end, cancel_at_period_end)
  WHERE id = s.id;
  v_what := CASE WHEN s.billing = 'instalments' THEN 'Instalment plan' ELSE 'Subscription' END || ' for "' || s.product_name || '"';

  IF p_status = 'active' THEN
    IF s.status IN ('pending', 'past_due') THEN
      UPDATE public.subscriptions SET status = 'active', started_at = coalesce(started_at, now()), last_error = NULL WHERE id = s.id;
    END IF;

  ELSIF p_status = 'past_due' THEN
    IF s.status = 'active' THEN
      UPDATE public.subscriptions SET status = 'past_due' WHERE id = s.id;
      PERFORM app.subscription_note(s.id, 'A payment for the ' || lower(left(v_what, 1)) || substr(v_what, 2) || ' failed at '
        || initcap(s.provider) || '. ' || initcap(s.provider) || ' retries it automatically.');
      IF s.contact_id IS NOT NULL THEN
        PERFORM app.enroll_contact(s.sub_account_id, s.contact_id, 'subscription_payment_failed', s.product_id::text, NULL);
      END IF;
    END IF;

  ELSIF p_status IN ('cancelled', 'completed') THEN
    IF s.status IN ('cancelled', 'completed') THEN RETURN; END IF;
    v_new := CASE WHEN p_status = 'completed' OR (s.total_count IS NOT NULL AND s.paid_count >= s.total_count) THEN 'completed' ELSE 'cancelled' END;
    UPDATE public.subscriptions SET status = v_new, ended_at = now(), cancel_at_period_end = false WHERE id = s.id;
    IF s.status = 'pending' OR s.contact_id IS NULL THEN RETURN; END IF;
    -- A free trial that ends without a payment always takes the access away.
    IF v_new = 'cancelled' AND (s.end_revokes_access OR s.paid_count = 0)
      -- Another live subscription to the same product keeps the access.
      AND NOT EXISTS (SELECT 1 FROM public.subscriptions o WHERE o.contact_id = s.contact_id AND o.product_id = s.product_id
                      AND o.id <> s.id AND o.status IN ('active', 'past_due')) THEN
      UPDATE public.course_enrollments e SET status = 'revoked'
      WHERE e.contact_id = s.contact_id AND e.source = 'payment' AND e.status = 'active'
        AND e.course_id = (SELECT p.course_id FROM public.products p WHERE p.id = s.product_id);
      UPDATE public.community_members m SET status = 'removed'
      WHERE m.contact_id = s.contact_id AND m.source = 'payment' AND m.status = 'active'
        AND m.community_id = (SELECT p.community_id FROM public.products p WHERE p.id = s.product_id);
    END IF;
    PERFORM app.subscription_note(s.id, v_what
      || CASE WHEN v_new = 'completed' THEN ' completed (' || s.paid_count || ' payments)'
              ELSE ' ended after ' || s.paid_count || ' payment' || CASE WHEN s.paid_count = 1 THEN '' ELSE 's' END
                || CASE WHEN s.end_revokes_access OR s.paid_count = 0 THEN '. Course and community access removed' ELSE '' END END);
    PERFORM app.enroll_contact(s.sub_account_id, s.contact_id, 'subscription_ended', s.product_id::text, NULL);
  END IF;
END; $$;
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

-- Member portal: a subscription still in its free trial says until when.
CREATE OR REPLACE FUNCTION app.student_subscriptions(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', s.id, 'product_name', s.product_name, 'billing', s.billing, 'status', s.status, 'amount', s.amount, 'currency', s.currency,
    'interval', s.interval, 'interval_count', s.interval_count, 'total_count', s.total_count, 'paid_count', s.paid_count,
    'current_period_end', s.current_period_end, 'ended_at', s.ended_at,
    'ending', s.cancel_at_period_end OR (s.cancel_requested_at IS NOT NULL AND s.cancel_mode = 'period_end'),
    'trial_ends_at', CASE WHEN s.paid_count = 0 AND s.trial_ends_at > now() THEN s.trial_ends_at END)
    ORDER BY s.created_at DESC), '[]'::jsonb)
  FROM public.subscriptions s
  WHERE s.sub_account_id = p_sub_account_id AND s.contact_id = p_contact_id AND s.status <> 'pending';
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.product_trial_days(uuid, text), app.set_subscription_trial(uuid, int), app.subscription_trial_info(uuid),
  app.subscription_trial_started(uuid, text, text, uuid, timestamptz) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.product_trial_days(uuid, text), app.set_subscription_trial(uuid, int), app.subscription_trial_info(uuid),
  app.subscription_trial_started(uuid, text, text, uuid, timestamptz) TO app_service;
