-- Paid VSL: the "Book your call" delay in whole seconds (bookAfterMinutes / a section's unlockMinutes may now be
-- decimal minutes: 0.5 is 30 s). Up to 600 minutes, as before. The note on unlock says seconds under a minute.
CREATE OR REPLACE FUNCTION app.vsl_watch_page(p_page uuid)
RETURNS TABLE (agency_id uuid, sub_account_id uuid, unlock_seconds int, unlock_tag text, product_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.agency_id, p.sub_account_id,
    least(greatest(round(60 * coalesce(
      CASE WHEN jsonb_typeof(s.sec -> 'unlockMinutes') = 'number' THEN (s.sec ->> 'unlockMinutes')::numeric END,
      CASE WHEN (f.settings ->> 'bookAfterMinutes') ~ '^[0-9]{1,4}(\.[0-9]{1,20})?$' THEN (f.settings ->> 'bookAfterMinutes')::numeric END,
      10)), 0), 36000)::int,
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

-- The unlock note: "30 s" under a minute, minutes otherwise.
CREATE OR REPLACE FUNCTION app.vsl_watch(p_page uuid, p_contact uuid, p_seconds int, p_position int) RETURNS jsonb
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
    VALUES (pg.agency_id, pg.sub_account_id, p_contact, 'Watched the video for ' || CASE WHEN v_new < 60 THEN v_new || ' s' ELSE (v_new / 60) || ' min' END || ': the "Book your call" button is unlocked');
    IF pg.unlock_tag IS NOT NULL THEN
      UPDATE public.contacts SET tags = array_append(tags, pg.unlock_tag)
      WHERE id = p_contact AND NOT (lower(pg.unlock_tag) = ANY (SELECT lower(t) FROM unnest(tags) t));
    END IF;
  END IF;
  RETURN jsonb_build_object('watched', v_new, 'unlock_seconds', pg.unlock_seconds, 'unlocked', r.unlocked_at IS NOT NULL OR v_new >= pg.unlock_seconds);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.vsl_watch(uuid, uuid, int, int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.vsl_watch(uuid, uuid, int, int) TO app_service;
