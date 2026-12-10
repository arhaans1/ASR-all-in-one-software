-- Paid VSL call booking (docs/FUNNELS.md "Paid VSL call booking"): a page's "VSL watch" section plays a locked video to
-- people who paid (the signed thank-you reference after checkout) or who open their signed watch link. The page counts
-- the seconds actually played while in view; app.vsl_watch caps every beat by the time since the last one and unlocks
-- the "Book your call" button once enough has been watched (tagging the contact, which starts the funnel's automations).
-- Only the server (app_service, after checking the signed link) writes progress; people read it under RLS.

CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.vsl_watch_progress FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.vsl_watch_progress FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
ALTER TABLE public.vsl_watch_progress ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.vsl_watch_progress FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT ON public.vsl_watch_progress TO authenticated;
--> statement-breakpoint
CREATE POLICY vsl_watch_progress_select ON public.vsl_watch_progress FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'funnels') AND app.contact_in_scope(sub_account_id, contact_id));
--> statement-breakpoint

-- A published page's locked video: the account, how many seconds unlock the button (the section's own minutes, else the
-- funnel's "Book button after" setting, else 10 minutes; at most 10 hours), the tag added on unlock and the funnel's
-- product (only its buyers can open the page from a thank-you reference). No row: not published or no such section.
CREATE FUNCTION app.vsl_watch_page(p_page uuid)
RETURNS TABLE (agency_id uuid, sub_account_id uuid, unlock_seconds int, unlock_tag text, product_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.agency_id, p.sub_account_id,
    (60 * least(greatest(coalesce(
      CASE WHEN jsonb_typeof(s.sec -> 'unlockMinutes') = 'number' THEN floor((s.sec ->> 'unlockMinutes')::numeric) END,
      CASE WHEN (f.settings ->> 'bookAfterMinutes') ~ '^[0-9]{1,4}$' THEN (f.settings ->> 'bookAfterMinutes')::numeric END,
      10), 0), 600))::int,
    nullif(left(btrim(coalesce(s.sec ->> 'unlockTag', '')), 50), ''),
    nullif(f.settings ->> 'offerProductId', '')
  FROM public.pages p
  CROSS JOIN LATERAL (
    SELECT x AS sec FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p.published_content -> 'sections') = 'array' THEN p.published_content -> 'sections' ELSE '[]'::jsonb END) x
    WHERE x ->> 'type' = 'vsl_watch' LIMIT 1) s
  LEFT JOIN LATERAL (
    SELECT fu.settings FROM public.funnel_steps fs JOIN public.funnels fu ON fu.id = fs.funnel_id
    WHERE fs.page_id = p.id LIMIT 1) f ON true
  WHERE p.id = p_page AND p.published_content IS NOT NULL;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.vsl_watch_page(uuid) FROM public;
--> statement-breakpoint

-- Who is watching and where they got to. p_order: a paid order (from the signed thank-you reference) in the page's
-- account, for the funnel's product when it has one; otherwise p_contact (from the signed watch link). NULL: no access.
CREATE FUNCTION app.vsl_watch_open(p_page uuid, p_contact uuid, p_order uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE pg record; o record; c record; r record; v_contact uuid;
BEGIN
  SELECT * INTO pg FROM app.vsl_watch_page(p_page);
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF p_order IS NOT NULL THEN
    SELECT id, sub_account_id, contact_id, product_id, status INTO o FROM public.orders WHERE id = p_order;
    IF NOT FOUND OR o.sub_account_id <> pg.sub_account_id OR o.status <> 'paid' OR o.contact_id IS NULL THEN RETURN NULL; END IF;
    IF pg.product_id IS NOT NULL AND o.product_id::text IS DISTINCT FROM pg.product_id THEN RETURN NULL; END IF;
    v_contact := o.contact_id;
  ELSE
    v_contact := p_contact;
  END IF;
  SELECT id, first_name INTO c FROM public.contacts WHERE id = v_contact AND sub_account_id = pg.sub_account_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT watched_seconds, position_seconds, unlocked_at INTO r FROM public.vsl_watch_progress WHERE page_id = p_page AND contact_id = c.id;
  RETURN jsonb_build_object(
    'contact_id', c.id,
    'first_name', coalesce(c.first_name, ''),
    'watched', coalesce(r.watched_seconds, 0),
    'position', coalesce(r.position_seconds, 0),
    'unlock_seconds', pg.unlock_seconds,
    'unlocked', r.unlocked_at IS NOT NULL OR pg.unlock_seconds = 0);
END; $$;
--> statement-breakpoint

-- One beat from the page: seconds played since the last beat (at most 60, and never more than the time since the last
-- beat plus 5 s, so parallel tabs share one clock) and the current position. The first time the total reaches the
-- unlock time: unlocked_at, a note and the section's tag (which starts "Tag added" automations).
CREATE FUNCTION app.vsl_watch(p_page uuid, p_contact uuid, p_seconds int, p_position int) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE pg record; r record; v_add int; v_new int; v_pos int; v_unlock boolean;
BEGIN
  SELECT * INTO pg FROM app.vsl_watch_page(p_page);
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.contacts WHERE id = p_contact AND sub_account_id = pg.sub_account_id) THEN RETURN NULL; END IF;
  v_pos := least(greatest(coalesce(p_position, 0), 0), 86400);
  -- A new row starts 30 s in the past, so the first beat (after ~15 s of playing) counts in full.
  INSERT INTO public.vsl_watch_progress (agency_id, sub_account_id, page_id, contact_id, last_beat_at)
  VALUES (pg.agency_id, pg.sub_account_id, p_page, p_contact, now() - interval '30 seconds')
  ON CONFLICT (page_id, contact_id) DO NOTHING;
  SELECT * INTO r FROM public.vsl_watch_progress WHERE page_id = p_page AND contact_id = p_contact FOR UPDATE;
  v_add := least(greatest(coalesce(p_seconds, 0), 0), 60, ceil(extract(epoch FROM now() - r.last_beat_at))::int + 5);
  v_new := least(r.watched_seconds + v_add, 86400);
  v_unlock := r.unlocked_at IS NULL AND v_new >= pg.unlock_seconds;
  UPDATE public.vsl_watch_progress
  SET watched_seconds = v_new, position_seconds = v_pos, last_beat_at = now(),
      unlocked_at = CASE WHEN v_unlock THEN now() ELSE unlocked_at END
  WHERE id = r.id;
  IF v_unlock THEN
    INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
    VALUES (pg.agency_id, pg.sub_account_id, p_contact, 'Watched the video for ' || (v_new / 60) || ' min: the "Book your call" button is unlocked');
    IF pg.unlock_tag IS NOT NULL THEN
      UPDATE public.contacts SET tags = array_append(tags, pg.unlock_tag)
      WHERE id = p_contact AND NOT (lower(pg.unlock_tag) = ANY (SELECT lower(t) FROM unnest(tags) t));
    END IF;
  END IF;
  RETURN jsonb_build_object('watched', v_new, 'unlock_seconds', pg.unlock_seconds, 'unlocked', r.unlocked_at IS NOT NULL OR v_new >= pg.unlock_seconds);
END; $$;
--> statement-breakpoint

-- {{funnel.watch_link}} in an automation: the funnel's page with the "VSL watch" section and the run's contact (the
-- runner signs the link).
CREATE FUNCTION app.workflow_vsl_watch(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('page_id', p.id, 'slug', p.slug, 'sub_account_id', p.sub_account_id, 'contact_id', e.contact_id)
  FROM public.workflow_enrollments e
  JOIN public.funnels f ON f.sub_account_id = e.sub_account_id AND (f.assets -> 'workflowIds') ? e.workflow_id::text
  JOIN public.funnel_steps fs ON fs.funnel_id = f.id
  JOIN public.pages p ON p.id = fs.page_id AND p.content -> 'sections' @> '[{"type":"vsl_watch"}]'::jsonb
  WHERE e.id = p_id
  ORDER BY fs.position
  LIMIT 1;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.vsl_watch_open(uuid, uuid, uuid), app.vsl_watch(uuid, uuid, int, int), app.workflow_vsl_watch(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.vsl_watch_open(uuid, uuid, uuid), app.vsl_watch(uuid, uuid, int, int), app.workflow_vsl_watch(uuid) TO app_service;
