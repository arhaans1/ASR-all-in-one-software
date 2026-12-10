-- From a form to the checkout (docs/PAYMENTS.md "From a form to the checkout"): a funnel's form redirect carries a
-- signed hand-off naming the contact the form made or found. The checkout (withService, after checking the signature)
-- reads that contact and the tracking of their latest form response, links the pending order to them, and the payment
-- keeps that contact.

-- The contact (only within the product's client account) and the tracking of their latest form response there in the
-- last day.
CREATE FUNCTION app.checkout_handoff(p_contact_id uuid, p_product_id uuid)
RETURNS TABLE (contact_id uuid, name text, email text, phone text, tracking jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.id,
    nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), ''),
    c.email,
    c.phone,
    coalesce((SELECT s.tracking FROM public.form_submissions s
      WHERE s.contact_id = c.id AND s.sub_account_id = c.sub_account_id AND s.created_at > now() - interval '1 day'
      ORDER BY s.created_at DESC LIMIT 1), '{}'::jsonb)
  FROM public.contacts c
  JOIN public.products p ON p.id = p_product_id AND p.sub_account_id = c.sub_account_id
  WHERE c.id = p_contact_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.checkout_handoff(uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.checkout_handoff(uuid, uuid) TO app_service;
--> statement-breakpoint

-- A pending checkout order of the hand-off's contact (same client account, not yet linked).
CREATE FUNCTION app.checkout_link_contact(p_order_id uuid, p_contact_id uuid)
RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  WITH u AS (
    UPDATE public.orders o SET contact_id = p_contact_id
    WHERE o.id = p_order_id AND o.contact_id IS NULL AND o.status = 'pending'
      AND o.document_id IS NULL AND o.parent_order_id IS NULL AND o.subscription_id IS NULL
      AND EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = p_contact_id AND c.sub_account_id = o.sub_account_id)
    RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM u);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.checkout_link_contact(uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.checkout_link_contact(uuid, uuid) TO app_service;
--> statement-breakpoint

-- Paying keeps the contact a checkout order was linked to (the hand-off) instead of finding one by the checkout's email.
CREATE OR REPLACE FUNCTION app.mark_order_paid(p_sub_account_id uuid, p_provider text, p_provider_ref text, p_payment_id text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  o record;
  v_contact uuid;
  v_tags text[];
  v_bump_name text;
  v_total int;
BEGIN
  SELECT * INTO o FROM public.orders
  WHERE sub_account_id = p_sub_account_id AND provider = p_provider AND provider_ref = p_provider_ref
  FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF o.status = 'paid' THEN RETURN o.id; END IF;

  SELECT coalesce(p.tags, '{}') || ARRAY['customer'] INTO v_tags FROM public.products p WHERE p.id = o.product_id;
  IF o.bump_product_id IS NOT NULL THEN
    SELECT b.name, v_tags || coalesce(b.tags, '{}') INTO v_bump_name, v_tags FROM public.products b WHERE b.id = o.bump_product_id;
  END IF;
  IF o.subscription_id IS NOT NULL THEN
    SELECT s.total_count INTO v_total FROM public.subscriptions s WHERE s.id = o.subscription_id;
  END IF;
  -- A document's payment belongs to the document's contact (the client's details on it may be a company's).
  IF o.document_id IS NOT NULL AND o.contact_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = o.contact_id) THEN
    v_contact := o.contact_id;
    UPDATE public.contacts c SET tags = ARRAY(SELECT DISTINCT unnest(c.tags || ARRAY['customer'])) WHERE c.id = v_contact;
  -- A checkout right after a funnel's form (the hand-off linked it): that form's contact.
  ELSIF o.document_id IS NULL AND o.parent_order_id IS NULL AND o.subscription_id IS NULL AND o.contact_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = o.contact_id AND c.sub_account_id = o.sub_account_id) THEN
    v_contact := o.contact_id;
    UPDATE public.contacts c SET tags = ARRAY(SELECT DISTINCT unnest(c.tags || coalesce(v_tags, ARRAY['customer']))) WHERE c.id = v_contact;
  ELSE
  v_contact := app.upsert_public_contact(o.agency_id, o.sub_account_id,
    jsonb_build_object('first_name', split_part(o.customer ->> 'name', ' ', 1),
      'last_name', nullif(substr(o.customer ->> 'name', length(split_part(o.customer ->> 'name', ' ', 1)) + 2), ''),
      'email', o.customer ->> 'email', 'phone', o.customer ->> 'phone'),
    coalesce(v_tags, ARRAY['customer']), 'Payment: ' || o.product_name);
  END IF;
  UPDATE public.orders SET status = 'paid', paid_at = now(), provider_payment_id = left(p_payment_id, 200), contact_id = v_contact
  WHERE id = o.id;
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
  VALUES (o.agency_id, o.sub_account_id, v_contact,
    'Paid ' || o.currency || ' ' || to_char(o.amount / 100.0, 'FM999999990.00') || ' for "' || o.product_name || '"'
      || CASE WHEN o.subscription_seq IS NOT NULL THEN ' (payment ' || o.subscription_seq || coalesce(' of ' || v_total, '') || ')' ELSE '' END
      || CASE WHEN v_bump_name IS NOT NULL THEN ' + order bump "' || v_bump_name || '"' ELSE '' END
      || CASE WHEN o.coupon_code IS NOT NULL THEN ' with coupon ' || o.coupon_code || ' (' || to_char(o.discount / 100.0, 'FM999999990.00') || ' off)' ELSE '' END
      || ' (' || initcap(o.provider) || ' ' || coalesce(p_payment_id, '') || ')');
  RETURN o.id;
END;
$function$;
