-- Automatic Meta events can be renamed per switch (Schedule, Purchase, Subscribe, StartTrial,
-- CompleteRegistration): settings.autoEvents.names on a funnel, auto_events.names on the site
-- (Pages → Tracking), keyed by the default name. Lead keeps using the form's own "Meta event".

-- The name an automatic event is sent with: inside a funnel the funnel's name for it, outside the
-- site's, else the default. Only valid event names get through.
CREATE FUNCTION app.meta_auto_event_name(p_sub uuid, p_funnel uuid, p_default text) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_name text;
BEGIN
  IF p_funnel IS NOT NULL THEN
    SELECT f.settings -> 'autoEvents' -> 'names' ->> p_default INTO v_name
    FROM public.funnels f WHERE f.id = p_funnel AND f.sub_account_id = p_sub;
  ELSE
    SELECT st.auto_events -> 'names' ->> p_default INTO v_name
    FROM public.site_tracking_settings st WHERE st.sub_account_id = p_sub;
  END IF;
  v_name := trim(coalesce(v_name, ''));
  RETURN CASE WHEN v_name ~ '^[A-Za-z][A-Za-z0-9_]{0,39}$' THEN v_name ELSE p_default END;
END; $$;
--> statement-breakpoint

-- Queues one automatic event (once per record and event name), under its renamed name. Never raises.
CREATE OR REPLACE FUNCTION app.queue_meta_auto_event(
  p_sub uuid, p_kind text, p_event_name text, p_record_type text, p_record_id uuid, p_contact uuid,
  p_event_id text, p_event_time timestamptz, p_ref_type text, p_ref uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_ds uuid; v_agency uuid; v_name text; v_funnel uuid;
BEGIN
  v_funnel := app.meta_record_funnel(p_sub, p_ref_type, p_ref);
  v_ds := app.meta_auto_dataset(p_sub, p_kind, v_funnel);
  IF v_ds IS NULL THEN RETURN; END IF;
  SELECT s.agency_id INTO v_agency FROM public.sub_accounts s WHERE s.id = p_sub;
  v_name := CASE WHEN p_event_name ~ '^[A-Za-z][A-Za-z0-9_]{0,39}$' THEN p_event_name ELSE 'Lead' END;
  IF p_kind <> 'lead' THEN v_name := app.meta_auto_event_name(p_sub, v_funnel, v_name); END IF;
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

-- The browser event a thank-you page fires after a payment (same event name and id as the server's
-- automatic one, renamed the same way, so Meta counts it once). Only for payments in the last two days.
--   o: an order -> Purchase, event id = the order id.
--   s: a subscription -> StartTrial (trial:<id>) during a trial, Subscribe (sub:<id>), or for an
--      instalment plan Purchase with the first payment's order id.
CREATE OR REPLACE FUNCTION app.meta_thankyou_event(p_kind text, p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE o record; s record; v_first uuid; v_sub uuid; v_product uuid; v_name text; v_event_id text; v_amount numeric; v_currency text;
BEGIN
  IF p_kind = 'o' THEN
    SELECT * INTO o FROM public.orders WHERE id = p_id AND status = 'paid' AND paid_at > now() - interval '2 days';
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF o.subscription_id IS NOT NULL THEN RETURN app.meta_thankyou_event('s', o.subscription_id); END IF;
    v_sub := o.sub_account_id; v_product := o.product_id; v_name := 'Purchase'; v_event_id := o.id::text; v_amount := o.amount; v_currency := o.currency;
  ELSIF p_kind = 's' THEN
    SELECT * INTO s FROM public.subscriptions WHERE id = p_id AND status IN ('active', 'completed')
      AND coalesce(s.started_at, s.created_at) > now() - interval '2 days';
    IF NOT FOUND THEN RETURN NULL; END IF;
    v_sub := s.sub_account_id; v_product := s.product_id; v_amount := s.amount; v_currency := s.currency;
    IF s.trial_ends_at IS NOT NULL AND s.paid_count = 0 THEN
      v_name := 'StartTrial'; v_event_id := 'trial:' || s.id::text;
    ELSIF s.billing = 'instalments' THEN
      SELECT x.id INTO v_first FROM public.orders x WHERE x.subscription_id = s.id AND x.subscription_seq = 1 AND x.status = 'paid';
      IF v_first IS NULL THEN RETURN NULL; END IF;
      v_name := 'Purchase'; v_event_id := v_first::text;
    ELSE
      v_name := 'Subscribe'; v_event_id := 'sub:' || s.id::text;
    END IF;
  ELSE
    RETURN NULL;
  END IF;
  v_name := app.meta_auto_event_name(v_sub, app.meta_record_funnel(v_sub, 'product', v_product), v_name);
  RETURN jsonb_build_object('sub_account_id', v_sub, 'event_name', v_name, 'event_id', v_event_id, 'amount', v_amount, 'currency', v_currency);
END; $$;
--> statement-breakpoint

-- Published pages also carry the renamed automatic events (the booking widget's Schedule uses it).
CREATE OR REPLACE FUNCTION app.published_page_tracking(p_page_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'pixel_id', coalesce(fd.pixel_id, sd.pixel_id),
    'site_head', coalesce(st.head_code, ''),
    'site_body', coalesce(st.body_code, ''),
    'funnel_head', coalesce(f.settings ->> 'headCode', ''),
    'funnel_body', coalesce(f.settings ->> 'bodyCode', ''),
    'view_content', coalesce(CASE WHEN f.settings IS NOT NULL THEN f.settings -> 'autoEvents' -> 'viewContent' ELSE st.auto_events -> 'viewContent' END, 'false'::jsonb) = 'true'::jsonb,
    'lead', coalesce(CASE WHEN f.settings IS NOT NULL THEN f.settings -> 'autoEvents' -> 'lead' ELSE st.auto_events -> 'lead' END, 'true'::jsonb) <> 'false'::jsonb,
    'names', (SELECT jsonb_object_agg(n.key, n.value) FROM jsonb_each_text(
        CASE WHEN jsonb_typeof(CASE WHEN f.settings IS NOT NULL THEN f.settings -> 'autoEvents' -> 'names' ELSE st.auto_events -> 'names' END) = 'object'
          THEN CASE WHEN f.settings IS NOT NULL THEN f.settings -> 'autoEvents' -> 'names' ELSE st.auto_events -> 'names' END ELSE '{}'::jsonb END) n
      WHERE n.key IN ('Schedule', 'Purchase', 'Subscribe', 'StartTrial', 'CompleteRegistration') AND n.value ~ '^[A-Za-z][A-Za-z0-9_]{0,39}$'))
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

REVOKE ALL ON FUNCTION app.meta_auto_event_name(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
