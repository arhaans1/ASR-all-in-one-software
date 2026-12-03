-- Automatic Meta events (T7): the queue's rules, the triggers that fill it when a form is submitted,
-- a booking made, an order paid, a subscription or trial started or a webinar registration made
-- (including the tracked join link), and the trusted helpers the tick job, the browser-event relay
-- and the thank-you page use. Nothing here ever fails the visitor's own request: queuing errors are
-- swallowed with a warning.

CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.meta_event_queue FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.meta_event_queue ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY meta_event_queue_select ON public.meta_event_queue FOR SELECT TO authenticated USING (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
REVOKE ALL ON public.meta_event_queue FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT ON public.meta_event_queue TO authenticated;
--> statement-breakpoint
ALTER TABLE public.meta_event_queue ADD CONSTRAINT meta_event_queue_dataset_fk
  FOREIGN KEY (dataset_id, sub_account_id) REFERENCES public.meta_datasets (id, sub_account_id) ON DELETE SET NULL (dataset_id);
--> statement-breakpoint
ALTER TABLE public.meta_event_queue ADD CONSTRAINT meta_event_queue_contact_fk
  FOREIGN KEY (contact_id, sub_account_id) REFERENCES public.contacts (id, sub_account_id) ON DELETE SET NULL (contact_id);
--> statement-breakpoint

-- The funnel a form, calendar, product, webinar or page belongs to (the oldest one when several do):
-- its assets and settings, its steps, or a form / booking / checkout placed on one of its pages.
CREATE FUNCTION app.meta_record_funnel(p_sub uuid, p_type text, p_ref uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT f.id FROM public.funnels f
  WHERE f.sub_account_id = p_sub AND p_ref IS NOT NULL AND (
    CASE p_type
      WHEN 'form' THEN coalesce(f.assets -> 'formIds', '[]'::jsonb) ? p_ref::text
      WHEN 'calendar' THEN f.settings ->> 'calendarId' = p_ref::text
      WHEN 'product' THEN f.settings ->> 'offerProductId' = p_ref::text
      WHEN 'webinar' THEN f.assets ->> 'webinarId' = p_ref::text
      ELSE false END
    OR EXISTS (
      SELECT 1 FROM public.funnel_steps fs
      WHERE fs.funnel_id = f.id AND (
        (p_type = 'page' AND fs.page_id = p_ref)
        OR (fs.ref_id = p_ref AND fs.kind = CASE p_type WHEN 'form' THEN 'form' WHEN 'calendar' THEN 'calendar' WHEN 'product' THEN 'checkout' WHEN 'webinar' THEN 'webinar' END)
        OR (p_type IN ('form', 'calendar', 'product') AND fs.page_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM public.pages p WHERE p.id = fs.page_id AND strpos(coalesce(p.published_content, p.content)::text, p_ref::text) > 0))))
  )
  ORDER BY f.created_at LIMIT 1;
$$;
--> statement-breakpoint

-- The dataset an automatic event goes to, or null when the switch is off or there's none. Inside a
-- funnel: the funnel's switch (a missing switch is on) and its dataset, else the site's. Outside:
-- the site's switch and dataset (Pages → Tracking). The dataset must be on and have a token.
CREATE FUNCTION app.meta_auto_dataset(p_sub uuid, p_kind text, p_funnel uuid) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_on jsonb; v_ds text; v_site_on jsonb; v_site_ds text; v_id uuid;
BEGIN
  IF p_funnel IS NOT NULL THEN
    SELECT f.settings -> 'autoEvents' -> p_kind, nullif(f.settings ->> 'metaDatasetId', '') INTO v_on, v_ds
    FROM public.funnels f WHERE f.id = p_funnel AND f.sub_account_id = p_sub;
    IF v_on = 'false'::jsonb THEN RETURN NULL; END IF;
  END IF;
  IF v_ds IS NULL THEN
    SELECT st.auto_events -> p_kind, st.meta_dataset_id::text INTO v_site_on, v_site_ds
    FROM public.site_tracking_settings st WHERE st.sub_account_id = p_sub;
    IF p_funnel IS NULL AND v_site_on = 'false'::jsonb THEN RETURN NULL; END IF;
    v_ds := v_site_ds;
  END IF;
  IF v_ds IS NULL OR v_ds !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RETURN NULL; END IF;
  SELECT d.id INTO v_id FROM public.meta_datasets d
  WHERE d.id = v_ds::uuid AND d.sub_account_id = p_sub AND d.enabled AND d.encrypted_token IS NOT NULL;
  RETURN v_id;
END; $$;
--> statement-breakpoint

-- Queues one automatic event (once per record and event name). Never raises.
CREATE FUNCTION app.queue_meta_auto_event(
  p_sub uuid, p_kind text, p_event_name text, p_record_type text, p_record_id uuid, p_contact uuid,
  p_event_id text, p_event_time timestamptz, p_ref_type text, p_ref uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_ds uuid; v_agency uuid; v_name text;
BEGIN
  v_ds := app.meta_auto_dataset(p_sub, p_kind, app.meta_record_funnel(p_sub, p_ref_type, p_ref));
  IF v_ds IS NULL THEN RETURN; END IF;
  SELECT s.agency_id INTO v_agency FROM public.sub_accounts s WHERE s.id = p_sub;
  v_name := CASE WHEN p_event_name ~ '^[A-Za-z][A-Za-z0-9_]{0,39}$' THEN p_event_name ELSE 'Lead' END;
  INSERT INTO public.meta_event_queue (agency_id, sub_account_id, dataset_id, kind, event_name, record_type, record_id, contact_id, event_id, event_time, due_at)
  VALUES (v_agency, p_sub, v_ds, p_kind, v_name, p_record_type, p_record_id,
    (SELECT c.id FROM public.contacts c WHERE c.id = p_contact AND c.sub_account_id = p_sub),
    left(nullif(p_event_id, ''), 200), coalesce(p_event_time, now()),
    -- A short wait so the visitor's tracking (saved right after the record) is there when it's sent.
    now() + interval '20 seconds')
  ON CONFLICT (record_type, record_id, event_name) DO NOTHING;
EXCEPTION WHEN others THEN
  RAISE WARNING 'meta auto event not queued: %', SQLERRM;
END; $$;
--> statement-breakpoint

-- Form submissions: Lead, or the form's own event name ("Meta event" in the form's settings).
CREATE FUNCTION app.meta_auto_on_submission() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_name text;
BEGIN
  SELECT nullif(trim(f.settings ->> 'metaEvent'), '') INTO v_name FROM public.forms f WHERE f.id = NEW.form_id;
  PERFORM app.queue_meta_auto_event(NEW.sub_account_id, 'lead', coalesce(v_name, 'Lead'), 'form', NEW.id, NEW.contact_id, NULL, NEW.created_at, 'form', NEW.form_id);
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER meta_auto_event AFTER INSERT ON public.form_submissions FOR EACH ROW EXECUTE FUNCTION app.meta_auto_on_submission();
--> statement-breakpoint

-- Bookings made by visitors (booking pages and booking sections; not ones the team adds).
CREATE FUNCTION app.meta_auto_on_appointment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM app.queue_meta_auto_event(NEW.sub_account_id, 'schedule', 'Schedule', 'appointment', NEW.id, NEW.contact_id, NULL, NEW.created_at, 'calendar', NEW.calendar_id);
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER meta_auto_event AFTER INSERT ON public.appointments FOR EACH ROW WHEN (NEW.source = 'booking page') EXECUTE FUNCTION app.meta_auto_on_appointment();
--> statement-breakpoint

-- Paid orders: Purchase (event id = the order id, which the thank-you page's Pixel uses too). The first
-- payment of a subscription is Subscribe (event id sub:<subscription>), of an instalment plan Purchase;
-- renewals and later instalments aren't sent automatically.
CREATE FUNCTION app.meta_auto_on_order() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_billing text;
BEGIN
  IF NEW.subscription_id IS NOT NULL THEN
    IF coalesce(NEW.subscription_seq, 0) <> 1 THEN RETURN NULL; END IF;
    SELECT s.billing INTO v_billing FROM public.subscriptions s WHERE s.id = NEW.subscription_id;
    IF v_billing IS DISTINCT FROM 'instalments' THEN
      PERFORM app.queue_meta_auto_event(NEW.sub_account_id, 'subscription', 'Subscribe', 'subscription', NEW.subscription_id, NEW.contact_id,
        'sub:' || NEW.subscription_id::text, coalesce(NEW.paid_at, now()), 'product', NEW.product_id);
      RETURN NULL;
    END IF;
  END IF;
  PERFORM app.queue_meta_auto_event(NEW.sub_account_id, 'purchase', 'Purchase', 'order', NEW.id, NEW.contact_id,
    NEW.id::text, coalesce(NEW.paid_at, now()), 'product', NEW.product_id);
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER meta_auto_event_insert AFTER INSERT ON public.orders FOR EACH ROW WHEN (NEW.status = 'paid') EXECUTE FUNCTION app.meta_auto_on_order();
--> statement-breakpoint
CREATE TRIGGER meta_auto_event_update AFTER UPDATE OF status ON public.orders FOR EACH ROW
  WHEN (NEW.status = 'paid' AND OLD.status IS DISTINCT FROM 'paid') EXECUTE FUNCTION app.meta_auto_on_order();
--> statement-breakpoint

-- Free trials: StartTrial when the trial starts (event id trial:<subscription>).
CREATE FUNCTION app.meta_auto_on_trial() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM app.queue_meta_auto_event(NEW.sub_account_id, 'subscription', 'StartTrial', 'subscription', NEW.id, NEW.contact_id,
    'trial:' || NEW.id::text, now(), 'product', NEW.product_id);
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER meta_auto_event AFTER UPDATE OF trial_ends_at ON public.subscriptions FOR EACH ROW
  WHEN (OLD.trial_ends_at IS NULL AND NEW.trial_ends_at IS NOT NULL AND NEW.paid_count = 0) EXECUTE FUNCTION app.meta_auto_on_trial();
--> statement-breakpoint

-- Webinar registrations by the visitor (registration page, the tracked join link's email step), not
-- the ones an automation makes after a form (that form already sent its Lead).
CREATE FUNCTION app.meta_auto_on_registration() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM app.queue_meta_auto_event(NEW.sub_account_id, 'registration', 'CompleteRegistration', 'webinar_registration', NEW.id, NEW.contact_id,
    NULL, NEW.registered_at, 'webinar', NEW.webinar_id);
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER meta_auto_event AFTER INSERT ON public.webinar_registrations FOR EACH ROW
  WHEN (NEW.origin IS DISTINCT FROM 'funnel') EXECUTE FUNCTION app.meta_auto_on_registration();
--> statement-breakpoint

-- Website (HTML) page forms: Lead with the page's event id (the hidden input the page fills).
CREATE OR REPLACE FUNCTION app.submit_site_form(p_page_id uuid, p_contact jsonb, p_fields jsonb, p_tracking jsonb) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_contact uuid; v_sub uuid; v_event text;
BEGIN
  IF pg_column_size(p_tracking) > 20000 THEN
    RAISE EXCEPTION 'submission too large' USING ERRCODE = '22001';
  END IF;
  v_contact := app.submit_site_form(p_page_id, p_contact, p_fields);
  PERFORM app.apply_contact_tracking(v_contact, p_tracking);
  SELECT p.sub_account_id INTO v_sub FROM public.pages p WHERE p.id = p_page_id;
  v_event := p_tracking ->> 'event_id';
  IF v_event IS NULL OR v_event !~ '^[A-Za-z0-9_.:-]{8,100}$' THEN v_event := NULL; END IF;
  IF v_sub IS NOT NULL THEN
    PERFORM app.queue_meta_auto_event(v_sub, 'lead', 'Lead', 'site_form', gen_random_uuid(), v_contact, v_event, now(), 'page', p_page_id);
  END IF;
  RETURN v_contact;
END; $$;
--> statement-breakpoint

-- What the sender needs for one queued event: the queue row, the contact and the record (with the
-- visitor's tracking, the amount for payments, and when it happened).
CREATE FUNCTION app.meta_auto_context(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE q record; c record; v_record jsonb;
BEGIN
  SELECT * INTO q FROM public.meta_event_queue WHERE id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO c FROM public.contacts WHERE id = q.contact_id AND sub_account_id = q.sub_account_id;
  IF q.record_type = 'form' THEN
    SELECT jsonb_build_object('kind', 'submission', 'id', s.id, 'at', s.created_at, 'event_id', s.tracking ->> 'event_id', 'tracking', s.tracking) INTO v_record
    FROM public.form_submissions s WHERE s.id = q.record_id AND s.sub_account_id = q.sub_account_id;
  ELSIF q.record_type = 'site_form' THEN
    v_record := jsonb_build_object('kind', 'site_form', 'id', q.record_id, 'at', q.event_time);
  ELSIF q.record_type = 'appointment' THEN
    SELECT jsonb_build_object('kind', 'appointment', 'id', a.id, 'at', a.created_at, 'tracking', a.tracking) INTO v_record
    FROM public.appointments a WHERE a.id = q.record_id AND a.sub_account_id = q.sub_account_id;
  ELSIF q.record_type = 'order' THEN
    SELECT jsonb_build_object('kind', 'order', 'id', o.id, 'at', o.paid_at, 'amount', o.amount, 'currency', o.currency, 'status', o.status, 'tracking', o.tracking) INTO v_record
    FROM public.orders o WHERE o.id = q.record_id AND o.sub_account_id = q.sub_account_id;
  ELSIF q.record_type = 'subscription' THEN
    SELECT jsonb_build_object('kind', 'subscription', 'id', s.id, 'at', coalesce(s.started_at, s.created_at), 'amount', s.amount, 'currency', s.currency, 'tracking', s.tracking) INTO v_record
    FROM public.subscriptions s WHERE s.id = q.record_id AND s.sub_account_id = q.sub_account_id;
  ELSIF q.record_type = 'webinar_registration' THEN
    SELECT jsonb_build_object('kind', 'webinar_registration', 'id', r.id, 'at', r.registered_at, 'tracking', r.tracking) INTO v_record
    FROM public.webinar_registrations r WHERE r.id = q.record_id AND r.sub_account_id = q.sub_account_id;
  END IF;
  RETURN jsonb_build_object(
    'id', q.id, 'sub_account_id', q.sub_account_id, 'dataset_id', q.dataset_id, 'kind', q.kind, 'event_name', q.event_name,
    'record_type', q.record_type, 'record_id', q.record_id, 'contact_id', c.id, 'event_id', q.event_id, 'event_time', q.event_time,
    'attempts', q.attempts,
    'contact', CASE WHEN c.id IS NULL THEN NULL ELSE jsonb_build_object('email', c.email, 'phone', c.phone, 'first_name', c.first_name, 'last_name', c.last_name, 'custom_fields', c.custom_fields) END,
    'record', v_record);
END; $$;
--> statement-breakpoint

-- The tick job takes up to 50 due events at a time (a 10-minute lease; attempts counts the tries).
CREATE FUNCTION app.meta_auto_claim(p_limit int) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_ids uuid[];
BEGIN
  WITH due AS (
    SELECT id FROM public.meta_event_queue
    WHERE done_at IS NULL AND due_at <= now()
    ORDER BY due_at LIMIT greatest(least(p_limit, 50), 0)
    FOR UPDATE SKIP LOCKED
  ), upd AS (
    UPDATE public.meta_event_queue q SET due_at = now() + interval '10 minutes', attempts = q.attempts + 1
    FROM due WHERE q.id = due.id RETURNING q.id
  )
  SELECT array_agg(id) INTO v_ids FROM upd;
  RETURN coalesce((SELECT jsonb_agg(app.meta_auto_context(x)) FROM unnest(v_ids) x), '[]'::jsonb);
END; $$;
--> statement-breakpoint

-- Done (null) or try again at the given time.
CREATE FUNCTION app.meta_auto_finish(p_id uuid, p_retry_at timestamptz) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.meta_event_queue
  SET due_at = coalesce(p_retry_at, due_at), done_at = CASE WHEN p_retry_at IS NULL THEN now() END
  WHERE id = p_id;
$$;
--> statement-breakpoint

-- Whether this dataset already got this event (same name and event id) in the last 7 days, and from
-- where (workflow | auto | browser_relay): the automatic sender and the workflow step skip, with a
-- log line, an event the other one sent, so a trigger never fires twice.
CREATE FUNCTION app.meta_event_sent(p_dataset uuid, p_event_name text, p_event_id text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT l.source FROM public.meta_event_log l
  WHERE l.dataset_id = p_dataset AND l.event_name = p_event_name AND l.event_id = p_event_id AND l.status = 'sent'
    AND l.created_at > now() - interval '7 days'
  ORDER BY l.created_at LIMIT 1;
$$;
--> statement-breakpoint

-- Keeps the delivery log to 90 days, and clears queued events two days after they're done (or after
-- eight days, by when Meta would refuse them anyway).
CREATE OR REPLACE FUNCTION app.meta_event_log_prune(p_limit int) RETURNS int
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  WITH old AS (
    SELECT id FROM public.meta_event_log WHERE created_at < now() - interval '90 days' ORDER BY created_at LIMIT greatest(least(p_limit, 5000), 0)
  ), gone AS (
    DELETE FROM public.meta_event_log l USING old WHERE l.id = old.id RETURNING 1
  ), old_q AS (
    SELECT id FROM public.meta_event_queue
    WHERE done_at < now() - interval '2 days' OR (done_at IS NULL AND created_at < now() - interval '8 days')
    ORDER BY created_at LIMIT greatest(least(p_limit, 5000), 0)
  ), gone_q AS (
    DELETE FROM public.meta_event_queue q USING old_q WHERE q.id = old_q.id RETURNING 1
  )
  SELECT ((SELECT count(*) FROM gone) + (SELECT count(*) FROM gone_q))::int;
$$;
--> statement-breakpoint

-- Browser events relayed from a published page (window.asrTracking.event): the page's client account
-- and dataset (the funnel's, else the site's), found from the page id the server signed. Never takes
-- a dataset id from the browser.
CREATE FUNCTION app.meta_relay_target(p_page_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE pg record; v_funnel uuid; v_ds text; v_id uuid;
BEGIN
  SELECT p.id, p.sub_account_id INTO pg FROM public.pages p WHERE p.id = p_page_id AND p.published_content IS NOT NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_funnel := app.meta_record_funnel(pg.sub_account_id, 'page', pg.id);
  IF v_funnel IS NOT NULL THEN
    SELECT nullif(f.settings ->> 'metaDatasetId', '') INTO v_ds FROM public.funnels f WHERE f.id = v_funnel;
  END IF;
  IF v_ds IS NULL THEN
    SELECT st.meta_dataset_id::text INTO v_ds FROM public.site_tracking_settings st WHERE st.sub_account_id = pg.sub_account_id;
  END IF;
  IF v_ds ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT d.id INTO v_id FROM public.meta_datasets d
    WHERE d.id = v_ds::uuid AND d.sub_account_id = pg.sub_account_id AND d.enabled AND d.encrypted_token IS NOT NULL;
  END IF;
  RETURN jsonb_build_object('page_id', pg.id, 'sub_account_id', pg.sub_account_id, 'dataset_id', v_id);
END; $$;
--> statement-breakpoint

-- The browser event a thank-you page fires after a payment (same event name and id as the server's
-- automatic one, so Meta counts it once). Only for payments made in the last two days.
--   o: an order -> Purchase, event id = the order id.
--   s: a subscription -> StartTrial (trial:<id>) during a trial, Subscribe (sub:<id>), or for an
--      instalment plan Purchase with the first payment's order id.
CREATE FUNCTION app.meta_thankyou_event(p_kind text, p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE o record; s record; v_first uuid;
BEGIN
  IF p_kind = 'o' THEN
    SELECT * INTO o FROM public.orders WHERE id = p_id AND status = 'paid' AND paid_at > now() - interval '2 days';
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF o.subscription_id IS NOT NULL THEN RETURN app.meta_thankyou_event('s', o.subscription_id); END IF;
    RETURN jsonb_build_object('sub_account_id', o.sub_account_id, 'event_name', 'Purchase', 'event_id', o.id::text, 'amount', o.amount, 'currency', o.currency);
  ELSIF p_kind = 's' THEN
    SELECT * INTO s FROM public.subscriptions WHERE id = p_id AND status IN ('active', 'completed')
      AND coalesce(s.started_at, s.created_at) > now() - interval '2 days';
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF s.trial_ends_at IS NOT NULL AND s.paid_count = 0 THEN
      RETURN jsonb_build_object('sub_account_id', s.sub_account_id, 'event_name', 'StartTrial', 'event_id', 'trial:' || s.id::text, 'amount', s.amount, 'currency', s.currency);
    END IF;
    IF s.billing = 'instalments' THEN
      SELECT x.id INTO v_first FROM public.orders x WHERE x.subscription_id = s.id AND x.subscription_seq = 1 AND x.status = 'paid';
      IF v_first IS NULL THEN RETURN NULL; END IF;
      RETURN jsonb_build_object('sub_account_id', s.sub_account_id, 'event_name', 'Purchase', 'event_id', v_first::text, 'amount', s.amount, 'currency', s.currency);
    END IF;
    RETURN jsonb_build_object('sub_account_id', s.sub_account_id, 'event_name', 'Subscribe', 'event_id', 'sub:' || s.id::text, 'amount', s.amount, 'currency', s.currency);
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint

-- Published pages also say whether the Pixel sends ViewContent on each page (the browser-only switch).
CREATE OR REPLACE FUNCTION app.published_page_tracking(p_page_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'pixel_id', coalesce(fd.pixel_id, sd.pixel_id),
    'site_head', coalesce(st.head_code, ''),
    'site_body', coalesce(st.body_code, ''),
    'funnel_head', coalesce(f.settings ->> 'headCode', ''),
    'funnel_body', coalesce(f.settings ->> 'bodyCode', ''),
    'view_content', coalesce(CASE WHEN f.settings IS NOT NULL THEN f.settings -> 'autoEvents' -> 'viewContent' ELSE st.auto_events -> 'viewContent' END, 'false'::jsonb) = 'true'::jsonb,
    'lead', coalesce(CASE WHEN f.settings IS NOT NULL THEN f.settings -> 'autoEvents' -> 'lead' ELSE st.auto_events -> 'lead' END, 'true'::jsonb) <> 'false'::jsonb)
  FROM public.pages p
  LEFT JOIN public.site_tracking_settings st ON st.sub_account_id = p.sub_account_id
  LEFT JOIN public.meta_datasets sd ON sd.id = st.meta_dataset_id AND sd.sub_account_id = p.sub_account_id AND sd.enabled
  LEFT JOIN LATERAL (
    SELECT fu.settings FROM public.funnel_steps fs JOIN public.funnels fu ON fu.id = fs.funnel_id
    WHERE fs.page_id = p.id AND fu.sub_account_id = p.sub_account_id ORDER BY fu.created_at LIMIT 1
  ) f ON true
  LEFT JOIN public.meta_datasets fd
    ON fd.id = CASE WHEN (f.settings ->> 'metaDatasetId') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (f.settings ->> 'metaDatasetId')::uuid END
    AND fd.sub_account_id = p.sub_account_id AND fd.enabled
  WHERE p.id = p_page_id AND p.published_content IS NOT NULL;
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.meta_record_funnel(uuid, text, uuid), app.meta_auto_dataset(uuid, text, uuid),
  app.queue_meta_auto_event(uuid, text, text, text, uuid, uuid, text, timestamptz, text, uuid),
  app.meta_auto_on_submission(), app.meta_auto_on_appointment(), app.meta_auto_on_order(), app.meta_auto_on_trial(), app.meta_auto_on_registration(),
  app.meta_auto_context(uuid), app.meta_auto_claim(int), app.meta_auto_finish(uuid, timestamptz), app.meta_event_sent(uuid, text, text),
  app.meta_relay_target(uuid), app.meta_thankyou_event(text, uuid)
  FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.meta_auto_claim(int), app.meta_auto_finish(uuid, timestamptz), app.meta_event_sent(uuid, text, text),
  app.meta_relay_target(uuid), app.meta_thankyou_event(text, uuid) TO app_service;
