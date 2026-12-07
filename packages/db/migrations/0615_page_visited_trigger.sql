-- "Visited a page" automation trigger (docs/AUTOMATIONS-MCP.md "Visited a page"): a known contact opening a published
-- funnel or website page starts the account's active automations with this trigger (one page, or any page). Known means
-- the browser's first-party visitor id (the `_asr_vid` cookie) is the one saved on the contact when they first filled in
-- a form, booked or bought (the contact's "Visitor id" tracking field). Fires on the first view of the page that day.

-- Finding the contact for a visitor id quickly.
CREATE INDEX contacts_visitor_id_idx ON public.contacts (sub_account_id, (custom_fields ->> 'visitor_id'))
  WHERE custom_fields ? 'visitor_id';
--> statement-breakpoint

-- Records a page view (as app.record_page_view does, which stays for older app code) and, on this visitor's first view
-- of the page today, starts the "Visited a page" automations for the contact with this visitor id, if there is one.
CREATE FUNCTION app.page_visited(p_page uuid, p_visitor uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  p record;
  v_first boolean;
  v_contact uuid;
  r record;
BEGIN
  IF p_visitor IS NULL THEN RETURN; END IF;
  SELECT pg.id, pg.agency_id, pg.sub_account_id, coalesce(nullif(s.timezone, ''), 'Asia/Kolkata') AS tz INTO p
  FROM public.pages pg JOIN public.sub_accounts s ON s.id = pg.sub_account_id
  WHERE pg.id = p_page AND pg.published_at IS NOT NULL AND s.deleted_at IS NULL;
  IF NOT FOUND THEN RETURN; END IF;

  INSERT INTO public.page_visits AS v (agency_id, sub_account_id, page_id, visitor_id, day)
  VALUES (p.agency_id, p.sub_account_id, p.id, p_visitor, (now() AT TIME ZONE p.tz)::date)
  ON CONFLICT (page_id, day, visitor_id) DO UPDATE SET views = least(v.views + 1, 1000000)
  RETURNING (v.views = 1) INTO v_first;
  IF NOT v_first THEN RETURN; END IF;

  IF NOT EXISTS (SELECT 1 FROM public.workflows w
    WHERE w.sub_account_id = p.sub_account_id AND w.status = 'active' AND w.trigger ->> 'type' = 'page_visited') THEN
    RETURN;
  END IF;
  SELECT c.id INTO v_contact FROM public.contacts c
  WHERE c.sub_account_id = p.sub_account_id AND c.custom_fields ? 'visitor_id' AND c.custom_fields ->> 'visitor_id' = p_visitor::text
  ORDER BY c.created_at, c.id LIMIT 1;
  IF v_contact IS NULL THEN RETURN; END IF;

  FOR r IN
    SELECT w.id, w.agency_id FROM public.workflows w
    WHERE w.sub_account_id = p.sub_account_id AND w.status = 'active' AND w.trigger ->> 'type' = 'page_visited'
      AND app.trigger_ref_ok(w.trigger, 'pageId', p.id::text)
  LOOP
    WITH ins AS (
      INSERT INTO public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id)
      VALUES (r.agency_id, p.sub_account_id, r.id, v_contact)
      ON CONFLICT (workflow_id, contact_id) WHERE status = 'active' DO NOTHING
      RETURNING id
    )
    INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, kind, detail)
    SELECT r.agency_id, p.sub_account_id, r.id, ins.id, v_contact, 'enrolled', 'page_visited' FROM ins;
  END LOOP;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.page_visited(uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.page_visited(uuid, uuid) TO app_service;
