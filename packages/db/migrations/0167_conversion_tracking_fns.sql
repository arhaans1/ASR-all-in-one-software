-- Native tracking on the other conversion surfaces (T5): webinar registrations, bookings, checkouts
-- and trigger-link clicks keep the visitor's tracking, and the contact gets it with the same write
-- rules as forms (app.apply_contact_tracking, migration 0165).

-- Saves a conversion's tracking (server only, after the trusted step that made the row):
--  * appointment / webinar_registration: the snapshot on the row (once) and the contact's fields now;
--  * order / subscription: the snapshot on the row; the contact gets it when the payment is
--    confirmed and the row is linked to a contact (triggers below), or now if it already is;
--  * trigger_link: p_id is the link, p_contact_id the contact from the signed link (same account).
CREATE FUNCTION app.save_conversion_tracking(p_kind text, p_id uuid, p_tracking jsonb, p_contact_id uuid DEFAULT NULL) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v jsonb; v_contact uuid;
BEGIN
  IF pg_column_size(p_tracking) > 20000 THEN
    RAISE EXCEPTION 'tracking too large' USING ERRCODE = '22001';
  END IF;
  v := app.clean_tracking(p_tracking);
  IF v = '{}'::jsonb THEN RETURN; END IF;
  CASE p_kind
    WHEN 'appointment' THEN
      UPDATE public.appointments SET tracking = v WHERE id = p_id AND tracking = '{}'::jsonb;
      SELECT contact_id INTO v_contact FROM public.appointments WHERE id = p_id;
    WHEN 'webinar_registration' THEN
      UPDATE public.webinar_registrations SET tracking = v WHERE id = p_id AND tracking = '{}'::jsonb;
      SELECT contact_id INTO v_contact FROM public.webinar_registrations WHERE id = p_id;
    WHEN 'order' THEN
      UPDATE public.orders SET tracking = v WHERE id = p_id AND tracking = '{}'::jsonb;
      SELECT contact_id INTO v_contact FROM public.orders WHERE id = p_id;
    WHEN 'subscription' THEN
      UPDATE public.subscriptions SET tracking = v WHERE id = p_id AND tracking = '{}'::jsonb;
      SELECT contact_id INTO v_contact FROM public.subscriptions WHERE id = p_id;
    WHEN 'trigger_link' THEN
      SELECT c.id INTO v_contact FROM public.contacts c JOIN public.trigger_links l ON l.sub_account_id = c.sub_account_id
      WHERE l.id = p_id AND c.id = p_contact_id;
    ELSE
      RAISE EXCEPTION 'unknown kind' USING ERRCODE = '22023';
  END CASE;
  IF v_contact IS NOT NULL THEN PERFORM app.apply_contact_tracking(v_contact, v); END IF;
END; $$;

REVOKE ALL ON FUNCTION app.save_conversion_tracking(text, uuid, jsonb, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.save_conversion_tracking(text, uuid, jsonb, uuid) TO app_service;

-- A checkout's tracking reaches the contact when the payment links the order or subscription to one.
CREATE FUNCTION app.conversion_contact_tracking() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM app.apply_contact_tracking(NEW.contact_id, NEW.tracking);
  RETURN NULL;
END; $$;

REVOKE ALL ON FUNCTION app.conversion_contact_tracking() FROM PUBLIC;

CREATE TRIGGER orders_contact_tracking AFTER UPDATE OF contact_id ON public.orders
  FOR EACH ROW WHEN (OLD.contact_id IS NULL AND NEW.contact_id IS NOT NULL AND NEW.tracking <> '{}'::jsonb)
  EXECUTE FUNCTION app.conversion_contact_tracking();

CREATE TRIGGER subscriptions_contact_tracking AFTER UPDATE OF contact_id ON public.subscriptions
  FOR EACH ROW WHEN (OLD.contact_id IS NULL AND NEW.contact_id IS NOT NULL AND NEW.tracking <> '{}'::jsonb)
  EXECUTE FUNCTION app.conversion_contact_tracking();
