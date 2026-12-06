-- Locked or hidden features stop their background jobs too ("nothing runs", docs/HIERARCHY.md). Each job's claim
-- skips client accounts where its feature isn't enabled, so the work waits and resumes when the feature is turned
-- back on; new automation runs aren't started at all while Automations is off.
--   automations   -> runs in progress pause (claim_due_enrollments); triggers start no new runs (trigger below)
--   conversations -> broadcasts and "Send later" messages wait (claim_broadcast_batch, messages_scheduled_due)
--   webinars      -> registrants' reminder emails aren't sent (webinar_due_reminders)
--   social        -> scheduled posts wait (social_publish_claim)
-- Bodies are the latest definitions (0273, 0054, 0266) with one added condition each; grants are kept.

CREATE FUNCTION app.skip_locked_enrollment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF app.feature_state(NEW.sub_account_id, 'automations') IS DISTINCT FROM 'enabled' THEN RETURN NULL; END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.skip_locked_enrollment() FROM public;
--> statement-breakpoint
CREATE TRIGGER skip_locked_enrollment BEFORE INSERT ON public.workflow_enrollments FOR EACH ROW EXECUTE FUNCTION app.skip_locked_enrollment();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.claim_due_enrollments(p_limit integer)
 RETURNS TABLE(id uuid, agency_id uuid, sub_account_id uuid, workflow_id uuid, contact_id uuid, current_step integer, steps jsonb, plan text, contact jsonb, location_name text, custom_values jsonb)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH due AS (
    SELECT e.id FROM public.workflow_enrollments e
    JOIN public.workflows w ON w.id = e.workflow_id AND w.status = 'active'
    JOIN public.sub_accounts s0 ON s0.id = e.sub_account_id AND s0.deleted_at IS NULL
    JOIN public.agencies a0 ON a0.id = e.agency_id AND a0.deleted_at IS NULL
    WHERE e.status = 'active' AND e.next_run_at <= now()
      AND app.feature_state(e.sub_account_id, 'automations') = 'enabled'
    ORDER BY e.next_run_at
    LIMIT least(greatest(p_limit, 1), 200)
    FOR UPDATE OF e SKIP LOCKED
  ), leased AS (
    UPDATE public.workflow_enrollments e SET next_run_at = now() + interval '5 minutes'
    FROM due WHERE e.id = due.id
    RETURNING e.*
  )
  SELECT l.id, l.agency_id, l.sub_account_id, l.workflow_id, l.contact_id, l.current_step, w.steps, a.plan,
    jsonb_build_object('first_name', c.first_name, 'last_name', c.last_name, 'email', c.email, 'phone', c.phone,
      'company_name', c.company_name, 'tags', to_jsonb(c.tags), 'custom_fields', c.custom_fields, 'unsubscribed', c.unsubscribed_at IS NOT NULL, 'dnd', to_jsonb(c.dnd_channels)),
    s.name,
    coalesce((SELECT jsonb_object_agg(v.key, v.value) FROM public.custom_values v WHERE v.sub_account_id = l.sub_account_id), '{}'::jsonb)
  FROM leased l
  JOIN public.sub_accounts s ON s.id = l.sub_account_id
  JOIN public.workflows w ON w.id = l.workflow_id
  JOIN public.agencies a ON a.id = l.agency_id
  JOIN public.contacts c ON c.id = l.contact_id;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.claim_broadcast_batch(p_limit integer)
 RETURNS TABLE(id uuid, broadcast_id uuid, agency_id uuid, sub_account_id uuid, contact_id uuid, email text, subject text, body text, origin text, plan text, contact jsonb, location_name text, custom_values jsonb, channel text, template jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  UPDATE public.broadcasts SET status = 'sending', started_at = now() WHERE status = 'scheduled' AND scheduled_at <= now();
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
  SELECT cl.id, cl.broadcast_id, cl.agency_id, cl.sub_account_id, cl.contact_id, cl.email, b.subject, b.body, b.origin, a.plan,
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
CREATE OR REPLACE FUNCTION app.messages_scheduled_due(p_limit integer)
 RETURNS TABLE(id uuid, agency_id uuid, sub_account_id uuid, channel text, subject text, body text, template jsonb, email text, phone text, last_inbound_whatsapp_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT m.id FROM public.messages m
    JOIN public.sub_accounts s0 ON s0.id = m.sub_account_id AND s0.deleted_at IS NULL
    JOIN public.agencies a0 ON a0.id = m.agency_id AND a0.deleted_at IS NULL
    WHERE m.status = 'scheduled' AND m.scheduled_for <= now()
      AND app.feature_state(m.sub_account_id, 'conversations') = 'enabled'
    ORDER BY m.scheduled_for
    LIMIT least(greatest(p_limit, 1), 200)
    FOR UPDATE OF m SKIP LOCKED
  ), claimed AS (
    UPDATE public.messages m SET status = 'queued', created_at = now() FROM due WHERE m.id = due.id RETURNING m.*
  ), touched AS (
    UPDATE public.conversations c SET last_message_at = now(),
      last_message_preview = left(regexp_replace(coalesce(cl.subject || ': ', '') || cl.body, '\s+', ' ', 'g'), 140)
    FROM claimed cl WHERE c.id = cl.conversation_id
    RETURNING c.id
  ), used AS (
    INSERT INTO public.usage_events (agency_id, sub_account_id, meter, quantity, metadata)
    SELECT cl.agency_id, cl.sub_account_id, CASE WHEN cl.channel = 'email' THEN 'email' ELSE 'whatsapp' END, 1,
      jsonb_build_object('message_id', cl.id, 'scheduled', true)
    FROM claimed cl
    RETURNING 1
  )
  SELECT cl.id, cl.agency_id, cl.sub_account_id, cl.channel, cl.subject, cl.body, cl.template, ct.email, ct.phone, v.last_inbound_whatsapp_at
  FROM claimed cl
  JOIN public.conversations v ON v.id = cl.conversation_id
  JOIN public.contacts ct ON ct.id = v.contact_id;
END; $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.webinar_due_reminders(p_limit int)
RETURNS TABLE (registration_id uuid, sub_account_id uuid, contact_id uuid, kind text, email text, first_name text, title text, session_at timestamptz, timezone text, origin text, attended boolean, viewer_timezone text, settings jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT r.id, r.sub_account_id, r.contact_id, k.kind, c.email, c.first_name, w.title, r.session_at, w.timezone, r.origin, r.attended_at IS NOT NULL, r.viewer_timezone, w.reminders
  FROM public.webinar_registrations r
  JOIN public.webinars w ON w.id = r.webinar_id AND w.status = 'published'
  JOIN public.contacts c ON c.id = r.contact_id AND c.email IS NOT NULL
  CROSS JOIN LATERAL (VALUES ('confirmation'), ('24h'), ('1h'), ('15m'), ('start'), ('replay')) k(kind)
  WHERE NOT (k.kind = ANY (r.reminders_sent))
    AND app.feature_state(r.sub_account_id, 'webinars') = 'enabled'
    AND CASE k.kind
      WHEN 'confirmation' THEN r.registered_at > now() - interval '1 day' AND r.session_at > now() + interval '15 minutes'
      WHEN '24h' THEN now() BETWEEN r.session_at - interval '25 hours' AND r.session_at - interval '20 hours' AND r.registered_at < r.session_at - interval '26 hours'
      WHEN '1h' THEN now() BETWEEN r.session_at - interval '65 minutes' AND r.session_at - interval '10 minutes' AND r.registered_at < r.session_at - interval '70 minutes'
      WHEN '15m' THEN now() BETWEEN r.session_at - interval '16 minutes' AND r.session_at - interval '5 minutes' AND r.registered_at < r.session_at - interval '20 minutes'
      WHEN 'start' THEN now() BETWEEN r.session_at - interval '2 minutes' AND r.session_at + interval '15 minutes' AND r.registered_at < r.session_at - interval '3 minutes'
      ELSE w.replay_hours > 0 AND now() BETWEEN r.session_at + make_interval(mins => w.duration_minutes + 5) AND r.session_at + make_interval(mins => w.duration_minutes) + interval '3 hours' END
  ORDER BY r.session_at
  LIMIT least(greatest(p_limit, 1), 200);
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.social_publish_claim(p_limit int, p_post_id uuid DEFAULT NULL)
RETURNS TABLE (target_id uuid, post_id uuid, agency_id uuid, sub_account_id uuid, account_id uuid, platform text, external_id text, page_id text,
  account_name text, encrypted_token text, body text, media jsonb, format text, first_comment text, attempts int, state jsonb, posted_24h int)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT t.id FROM public.social_post_targets t
    JOIN public.social_posts p ON p.id = t.post_id
    JOIN public.sub_accounts s ON s.id = t.sub_account_id AND s.status = 'active'
    WHERE p.status IN ('scheduled', 'publishing') AND p.scheduled_at <= now()
      AND (p_post_id IS NULL OR p.id = p_post_id)
      AND app.feature_state(t.sub_account_id, 'social') = 'enabled'
      AND ((t.status = 'pending' AND (t.next_attempt_at IS NULL OR t.next_attempt_at <= now()))
        OR (t.status = 'publishing' AND t.locked_until < now()))
    ORDER BY p.scheduled_at, t.id
    LIMIT greatest(1, least(coalesce(p_limit, 10), 50))
    FOR UPDATE OF t SKIP LOCKED),
  claimed AS (
    UPDATE public.social_post_targets t SET status = 'publishing', locked_until = now() + interval '10 minutes'
    FROM due WHERE t.id = due.id
    RETURNING t.*),
  posts AS (
    UPDATE public.social_posts p SET status = 'publishing'
    WHERE p.id IN (SELECT c.post_id FROM claimed c) AND p.status = 'scheduled'
    RETURNING p.id)
  SELECT c.id, c.post_id, c.agency_id, c.sub_account_id, c.account_id, a.platform, a.external_id, a.page_id, a.name, a.encrypted_token,
    coalesce(nullif(c.body_override, ''), p.body), p.media, p.format, p.first_comment, c.attempts::int, c.state,
    (SELECT count(*)::int FROM public.social_post_targets x WHERE x.account_id = c.account_id AND x.status = 'posted' AND x.posted_at > now() - interval '24 hours')
  FROM claimed c
  JOIN public.social_posts p ON p.id = c.post_id
  JOIN public.social_accounts a ON a.id = c.account_id
  LEFT JOIN posts ON posts.id = p.id;
END; $$;
