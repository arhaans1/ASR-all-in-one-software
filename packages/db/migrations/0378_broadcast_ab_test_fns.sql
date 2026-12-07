-- Broadcast A/B tests (docs/CONVERSATIONS.md "A/B test"): part of the audience gets version A or B, the rest waits
-- ('held') until the version with more opens (or clicks) is picked by the jobs tick, then gets the winner.
CREATE OR REPLACE FUNCTION app.broadcast_ab_wait_hours(p_ab jsonb) RETURNS int
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT least(greatest(coalesce((p_ab ->> 'waitHours')::int, 4), 1), 72);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.broadcast_ab_wait_hours(jsonb) FROM public, anon;
--> statement-breakpoint
-- The team edits the test itself; the winner and its time are set only by the functions below.
GRANT UPDATE (ab_test) ON public.broadcasts TO authenticated;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.start_broadcast(p_broadcast_id uuid, p_origin text, p_scheduled_at timestamptz, p_contact_ids uuid[])
RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  b record;
  v_tags text[];
  v_exclude text[];
  v_count int;
  v_ab jsonb;
  v_test int;
  v_split boolean := false;
BEGIN
  SELECT * INTO b FROM public.broadcasts WHERE id = p_broadcast_id FOR UPDATE;
  IF NOT FOUND OR NOT app.can_manage_sub_account(b.sub_account_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF b.status NOT IN ('draft', 'scheduled') THEN RAISE EXCEPTION 'already sent' USING ERRCODE = '22023'; END IF;
  IF b.channel = 'email' AND (length(trim(b.subject)) = 0 OR length(trim(b.body)) = 0) THEN RAISE EXCEPTION 'subject and body required' USING ERRCODE = '22023'; END IF;
  IF b.channel = 'whatsapp' AND coalesce(b.template ->> 'name', '') = '' THEN RAISE EXCEPTION 'template required' USING ERRCODE = '22023'; END IF;
  IF p_contact_ids IS NOT NULL AND cardinality(p_contact_ids) > 200000 THEN RAISE EXCEPTION 'too many contacts' USING ERRCODE = '22023'; END IF;
  v_tags := ARRAY(SELECT lower(jsonb_array_elements_text(coalesce(b.audience -> 'tags', '[]'::jsonb))));
  v_exclude := ARRAY(SELECT lower(jsonb_array_elements_text(coalesce(b.audience -> 'excludeTags', '[]'::jsonb))));
  DELETE FROM public.broadcast_recipients WHERE broadcast_id = b.id;
  INSERT INTO public.broadcast_recipients (agency_id, sub_account_id, broadcast_id, contact_id, email)
  SELECT b.agency_id, b.sub_account_id, b.id, c.id, CASE WHEN b.channel = 'email' THEN lower(c.email) ELSE c.phone END
  FROM public.contacts c
  WHERE c.sub_account_id = b.sub_account_id
    AND (p_contact_ids IS NULL OR c.id = ANY (p_contact_ids))
    AND CASE WHEN b.channel = 'email' THEN c.email IS NOT NULL AND c.unsubscribed_at IS NULL
             ELSE length(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g')) >= 8 END
    AND (cardinality(v_tags) = 0 OR EXISTS (SELECT 1 FROM unnest(c.tags) t WHERE lower(t) = ANY (v_tags)))
    AND NOT EXISTS (SELECT 1 FROM unnest(c.tags) t WHERE lower(t) = ANY (v_exclude))
  ON CONFLICT (broadcast_id, contact_id) DO NOTHING;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  -- A/B test: a random testPercent of the recipients get A or B (half each); the rest wait ('held') for the winner.
  v_ab := CASE WHEN b.channel = 'email' THEN b.ab_test END;
  IF v_ab IS NOT NULL AND v_count >= 2 THEN
    v_test := least(v_count, greatest(2, v_count * least(greatest(coalesce((v_ab ->> 'testPercent')::int, 20), 10), 100) / 100));
    WITH ranked AS (SELECT r.id, row_number() OVER (ORDER BY random()) AS n FROM public.broadcast_recipients r WHERE r.broadcast_id = b.id)
    UPDATE public.broadcast_recipients r SET
      variant = CASE WHEN ranked.n <= v_test THEN CASE WHEN ranked.n % 2 = 1 THEN 'a' ELSE 'b' END END,
      status = CASE WHEN ranked.n <= v_test THEN 'queued' ELSE 'held' END
    FROM ranked WHERE r.id = ranked.id;
    v_split := true;
  END IF;
  UPDATE public.broadcasts SET
    status = CASE WHEN p_scheduled_at IS NOT NULL AND p_scheduled_at > now() THEN 'scheduled' ELSE 'sending' END,
    scheduled_at = p_scheduled_at, origin = left(p_origin, 200), recipients = v_count, sent_count = 0, failed_count = 0,
    started_at = CASE WHEN p_scheduled_at IS NOT NULL AND p_scheduled_at > now() THEN NULL ELSE now() END,
    ab_winner = NULL,
    ab_decide_at = CASE WHEN v_split AND (p_scheduled_at IS NULL OR p_scheduled_at <= now()) THEN now() + make_interval(hours => app.broadcast_ab_wait_hours(v_ab)) END
  WHERE id = b.id;
  RETURN v_count;
END; $$;

--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.claim_broadcast_batch(p_limit integer)
 RETURNS TABLE(id uuid, broadcast_id uuid, agency_id uuid, sub_account_id uuid, contact_id uuid, email text, subject text, body text, origin text, plan text, contact jsonb, location_name text, custom_values jsonb, channel text, template jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  UPDATE public.broadcasts x SET status = 'sending', started_at = now(),
    ab_decide_at = CASE WHEN x.ab_test IS NOT NULL AND EXISTS (SELECT 1 FROM public.broadcast_recipients r WHERE r.broadcast_id = x.id AND r.variant IS NOT NULL)
      THEN now() + make_interval(hours => app.broadcast_ab_wait_hours(x.ab_test)) END
  WHERE x.status = 'scheduled' AND x.scheduled_at <= now();
  RETURN QUERY
  WITH due AS (
    SELECT r.id FROM public.broadcast_recipients r
    JOIN public.broadcasts b ON b.id = r.broadcast_id AND b.status = 'sending'
    JOIN public.sub_accounts s0 ON s0.id = b.sub_account_id AND s0.deleted_at IS NULL
    JOIN public.agencies a0 ON a0.id = b.agency_id AND a0.deleted_at IS NULL
    WHERE (r.status = 'queued' OR (r.status = 'sending' AND r.updated_at < now() - interval '10 minutes'))
      AND app.feature_state(b.sub_account_id, 'conversations') = 'enabled'
    ORDER BY b.started_at, r.id
    LIMIT least(greatest(p_limit, 1), 500)
    FOR UPDATE OF r SKIP LOCKED
  ), claimed AS (
    UPDATE public.broadcast_recipients r SET status = 'sending' FROM due WHERE r.id = due.id RETURNING r.*
  )
  SELECT cl.id, cl.broadcast_id, cl.agency_id, cl.sub_account_id, cl.contact_id, cl.email,
    CASE WHEN coalesce(cl.variant, b.ab_winner) = 'b' AND b.ab_test IS NOT NULL THEN coalesce(nullif(b.ab_test ->> 'subject', ''), b.subject) ELSE b.subject END,
    CASE WHEN coalesce(cl.variant, b.ab_winner) = 'b' AND b.ab_test IS NOT NULL AND b.design IS NULL THEN coalesce(nullif(b.ab_test ->> 'body', ''), b.body) ELSE b.body END,
    b.origin, a.plan,
    jsonb_build_object('first_name', c.first_name, 'last_name', c.last_name, 'email', c.email, 'phone', c.phone,
      'company_name', c.company_name, 'custom_fields', c.custom_fields, 'unsubscribed', c.unsubscribed_at IS NOT NULL,
      'dnd', to_jsonb(c.dnd_channels)),
    s.name,
    coalesce((SELECT jsonb_object_agg(v.key, v.value) FROM public.custom_values v WHERE v.sub_account_id = cl.sub_account_id), '{}'::jsonb),
    b.channel, b.template
  FROM claimed cl
  JOIN public.broadcasts b ON b.id = cl.broadcast_id
  JOIN public.agencies a ON a.id = cl.agency_id
  JOIN public.sub_accounts s ON s.id = cl.sub_account_id
  JOIN public.contacts c ON c.id = cl.contact_id;
END; $function$;
--> statement-breakpoint
-- A broadcast is done only when nobody is waiting for the A/B test's winner either.
CREATE OR REPLACE FUNCTION app.finish_broadcast_recipient(p_recipient_id uuid, p_status text, p_error text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record;
BEGIN
  IF p_status NOT IN ('sent', 'failed', 'skipped') THEN RAISE EXCEPTION 'bad status' USING ERRCODE = '22023'; END IF;
  UPDATE public.broadcast_recipients SET status = p_status, error = left(p_error, 500)
  WHERE id = p_recipient_id AND status = 'sending' RETURNING * INTO r;
  IF r IS NULL THEN RETURN; END IF;
  UPDATE public.broadcasts SET
    sent_count = sent_count + CASE WHEN p_status = 'sent' THEN 1 ELSE 0 END,
    failed_count = failed_count + CASE WHEN p_status = 'failed' THEN 1 ELSE 0 END
  WHERE id = r.broadcast_id;
  UPDATE public.broadcasts b SET status = 'sent', finished_at = now()
  WHERE b.id = r.broadcast_id AND b.status = 'sending'
    AND NOT EXISTS (SELECT 1 FROM public.broadcast_recipients x WHERE x.broadcast_id = b.id AND x.status IN ('queued', 'held', 'sending'));
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.cancel_broadcast(p_broadcast_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE b record;
BEGIN
  SELECT * INTO b FROM public.broadcasts WHERE id = p_broadcast_id FOR UPDATE;
  IF NOT FOUND OR NOT app.can_manage_sub_account(b.sub_account_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF b.status NOT IN ('scheduled', 'sending') THEN RETURN; END IF;
  UPDATE public.broadcast_recipients SET status = 'skipped', error = 'Broadcast cancelled' WHERE broadcast_id = b.id AND status IN ('queued', 'held');
  UPDATE public.broadcasts SET status = 'cancelled', finished_at = now() WHERE id = b.id;
END; $$;
--> statement-breakpoint
-- The jobs tick: picks each due A/B test's winner (the higher open or click rate among the emails sent; a tie keeps A)
-- and releases the waiting recipients, who get it (their variant stays null, so the test's own results stay separate).
CREATE OR REPLACE FUNCTION app.broadcast_ab_decide(p_limit int)
RETURNS TABLE (broadcast_id uuid, winner text, released int)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  b record;
  v_a numeric;
  v_b numeric;
  v_w text;
  v_n int;
BEGIN
  FOR b IN
    SELECT x.id, x.ab_test FROM public.broadcasts x
    WHERE x.ab_test IS NOT NULL AND x.ab_winner IS NULL AND x.ab_decide_at <= now() AND x.status IN ('sending', 'sent')
    ORDER BY x.ab_decide_at
    LIMIT least(greatest(p_limit, 1), 100)
    FOR UPDATE OF x SKIP LOCKED
  LOOP
    SELECT
      coalesce(avg(CASE WHEN (CASE WHEN b.ab_test ->> 'winnerBy' = 'clicks' THEN m.clicked_at ELSE coalesce(m.opened_at, m.clicked_at) END) IS NOT NULL THEN 1 ELSE 0 END) FILTER (WHERE r.variant = 'a'), 0),
      coalesce(avg(CASE WHEN (CASE WHEN b.ab_test ->> 'winnerBy' = 'clicks' THEN m.clicked_at ELSE coalesce(m.opened_at, m.clicked_at) END) IS NOT NULL THEN 1 ELSE 0 END) FILTER (WHERE r.variant = 'b'), 0)
    INTO v_a, v_b
    FROM public.broadcast_recipients r
    LEFT JOIN public.messages m ON m.id = r.message_id
    WHERE r.broadcast_id = b.id AND r.status = 'sent';
    v_w := CASE WHEN v_b > v_a THEN 'b' ELSE 'a' END;
    UPDATE public.broadcast_recipients r SET status = 'queued' WHERE r.broadcast_id = b.id AND r.status = 'held';
    GET DIAGNOSTICS v_n = ROW_COUNT;
    UPDATE public.broadcasts x SET ab_winner = v_w,
      status = CASE WHEN v_n > 0 THEN 'sending' ELSE x.status END,
      finished_at = CASE WHEN v_n > 0 THEN NULL ELSE x.finished_at END
    WHERE x.id = b.id;
    broadcast_id := b.id;
    winner := v_w;
    released := v_n;
    RETURN NEXT;
  END LOOP;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.broadcast_ab_decide(int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.broadcast_ab_decide(int) TO app_service;
