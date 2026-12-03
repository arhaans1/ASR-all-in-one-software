-- Member portal → My account: buyers see their subscriptions and instalment plans and can cancel a
-- subscription themselves. It ends at the end of the paid period (access stays until then); the
-- server then sends it to the provider like an admin cancel (subscription_cancel_claim/result).
-- Instalment plans can't be stopped by the buyer (they're a commitment to pay in parts).

CREATE FUNCTION app.student_subscriptions(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', s.id, 'product_name', s.product_name, 'billing', s.billing, 'status', s.status, 'amount', s.amount, 'currency', s.currency,
    'interval', s.interval, 'interval_count', s.interval_count, 'total_count', s.total_count, 'paid_count', s.paid_count,
    'current_period_end', s.current_period_end, 'ended_at', s.ended_at,
    'ending', s.cancel_at_period_end OR (s.cancel_requested_at IS NOT NULL AND s.cancel_mode = 'period_end'))
    ORDER BY s.created_at DESC), '[]'::jsonb)
  FROM public.subscriptions s
  WHERE s.sub_account_id = p_sub_account_id AND s.contact_id = p_contact_id AND s.status <> 'pending';
$$;
--> statement-breakpoint
CREATE FUNCTION app.student_cancel_subscription(p_sub_account_id uuid, p_contact_id uuid, p_id uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record;
BEGIN
  SELECT * INTO s FROM public.subscriptions WHERE id = p_id AND sub_account_id = p_sub_account_id AND contact_id = p_contact_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'subscription not found' USING ERRCODE = 'P0002'; END IF;
  IF s.billing <> 'subscription' THEN RAISE EXCEPTION 'instalment plans can''t be cancelled here. Please contact the business' USING ERRCODE = '22023'; END IF;
  IF s.status NOT IN ('active', 'past_due') OR s.provider_subscription_id IS NULL THEN RAISE EXCEPTION 'this subscription has already ended' USING ERRCODE = '22023'; END IF;
  IF s.cancel_at_period_end THEN RETURN 'already'; END IF;
  IF s.cancel_requested_at IS NOT NULL AND s.cancel_sent_at IS NULL AND s.cancel_requested_at > now() - interval '5 minutes' THEN RETURN 'requested'; END IF;
  UPDATE public.subscriptions SET cancel_requested_at = now(), cancel_requested_by = NULL, cancel_mode = 'period_end', cancel_sent_at = NULL, last_error = NULL
  WHERE id = s.id;
  PERFORM app.subscription_note(s.id, 'The buyer cancelled their subscription to "' || s.product_name || '" from the member portal');
  RETURN 'requested';
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_subscriptions(uuid, uuid), app.student_cancel_subscription(uuid, uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_subscriptions(uuid, uuid), app.student_cancel_subscription(uuid, uuid, uuid) TO app_service;
