-- The webinar registration page's Meta Pixel (docs/WEBINARS.md "Meta Pixel on the registration page"): the dataset that
-- gets the automatic CompleteRegistration (the webinar's funnel's, else the site's; only when it can send) and the
-- event's name, so the browser fires the same event with the same id as the server and Meta counts it once. Only for
-- a published webinar; the pixel id is public on every page that loads it anyway. Server only (the page reads it).
CREATE FUNCTION app.webinar_meta_pixel(p_webinar uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_sub uuid; v_funnel uuid; v_ds uuid; v_pixel text;
BEGIN
  SELECT w.sub_account_id INTO v_sub FROM public.webinars w WHERE w.id = p_webinar AND w.status = 'published';
  IF v_sub IS NULL THEN RETURN NULL; END IF;
  v_funnel := app.meta_record_funnel(v_sub, 'webinar', p_webinar);
  v_ds := app.meta_auto_dataset(v_sub, 'registration', v_funnel);
  IF v_ds IS NULL THEN RETURN NULL; END IF;
  SELECT d.pixel_id INTO v_pixel FROM public.meta_datasets d WHERE d.id = v_ds AND d.pixel_id ~ '^[0-9]{5,20}$';
  IF v_pixel IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('pixel_id', v_pixel, 'event', app.meta_auto_event_name(v_sub, v_funnel, 'CompleteRegistration'));
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.webinar_meta_pixel(uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.webinar_meta_pixel(uuid) TO app_service;
--> statement-breakpoint
-- The registration page's reply gives the visitor their hashed details for the Pixel (advanced matching, like forms and
-- bookings): the contact of the registration with this browser event id, made in the last 10 minutes. Server only.
CREATE FUNCTION app.meta_registration_contact(p_webinar uuid, p_event_id text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('contact_id', r.contact_id, 'sub_account_id', r.sub_account_id)
  FROM public.webinar_registrations r
  WHERE r.webinar_id = p_webinar AND p_event_id IS NOT NULL AND r.tracking ->> 'event_id' = left(p_event_id, 200)
    AND r.contact_id IS NOT NULL AND r.registered_at > now() - interval '10 minutes'
  ORDER BY r.registered_at DESC LIMIT 1;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.meta_registration_contact(uuid, text) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.meta_registration_contact(uuid, text) TO app_service;
