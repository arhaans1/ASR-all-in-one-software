-- Built-in email (Amazon SES): sending domains, per-sub-account settings, daily usage, deliverability.

-- A domain chosen as the sender must belong to the same sub-account; removing the domain only clears it.
ALTER TABLE public.email_settings ADD CONSTRAINT email_settings_domain_fk
  FOREIGN KEY (domain_id, sub_account_id) REFERENCES public.sending_domains (id, sub_account_id) ON DELETE SET NULL (domain_id);
--> statement-breakpoint

-- ── sending_domains ──────────────────────────────────────────────────────────────────
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.sending_domains FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.sending_domains FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.sending_domains ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY sending_domains_select ON public.sending_domains FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'conversations'));
--> statement-breakpoint
-- Admins add (after SES has created the identity) and remove domains; status comes only from SES (server).
CREATE POLICY sending_domains_insert ON public.sending_domains FOR INSERT TO authenticated
  WITH CHECK (app.can_manage_sub_account(sub_account_id) AND status = 'pending' AND verified_at IS NULL);
--> statement-breakpoint
CREATE POLICY sending_domains_delete ON public.sending_domains FOR DELETE TO authenticated
  USING (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
REVOKE UPDATE, TRUNCATE ON public.sending_domains FROM anon, authenticated;
--> statement-breakpoint

-- ── email_settings ───────────────────────────────────────────────────────────────────
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.email_settings FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.email_settings FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.email_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY email_settings_select ON public.email_settings FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'conversations'));
--> statement-breakpoint
CREATE POLICY email_settings_update ON public.email_settings FOR UPDATE TO authenticated
  USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
-- Rows are created by app.email_settings_for(); the alias and the pause are not the client's to change.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.email_settings FROM anon, authenticated;
--> statement-breakpoint
GRANT UPDATE (provider, domain_id, from_local, from_name, reply_to, physical_address, updated_at) ON public.email_settings TO authenticated;
--> statement-breakpoint

-- ── email_usage (counters written only by the server; a ledger like usage_events, so no audit) ──
ALTER TABLE public.email_usage ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY email_usage_select ON public.email_usage FOR SELECT TO authenticated
  USING (app.is_agency_member(agency_id) OR app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.email_usage FROM anon, authenticated;
--> statement-breakpoint

-- ── Helpers ──────────────────────────────────────────────────────────────────────────

-- The sub-account's settings row, created on first use. The shared alias is the name plus a short id
-- (e.g. smile-dental-1a2b3c); a sub-account that already has its own SMTP keeps using it.
CREATE FUNCTION app.ensure_email_settings(p_sub_account_id uuid) RETURNS public.email_settings
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.email_settings; s record; v_slug text;
BEGIN
  SELECT * INTO r FROM public.email_settings WHERE sub_account_id = p_sub_account_id;
  IF FOUND THEN RETURN r; END IF;
  SELECT id, agency_id, name INTO s FROM public.sub_accounts WHERE id = p_sub_account_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_slug := left(trim(both '-' from regexp_replace(lower(coalesce(s.name, '')), '[^a-z0-9]+', '-', 'g')), 40);
  v_slug := CASE WHEN v_slug = '' THEN 'mail' ELSE v_slug END || '-' || left(replace(s.id::text, '-', ''), 6);
  INSERT INTO public.email_settings (agency_id, sub_account_id, provider, fallback_local)
  VALUES (s.agency_id, s.id,
    CASE WHEN EXISTS (SELECT 1 FROM public.messaging_channels m WHERE m.sub_account_id = s.id AND m.kind = 'email') THEN 'custom_smtp' ELSE 'builtin_ses' END,
    v_slug)
  ON CONFLICT (sub_account_id) DO NOTHING;
  SELECT * INTO r FROM public.email_settings WHERE sub_account_id = p_sub_account_id;
  RETURN r;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.ensure_email_settings(uuid) FROM public;
--> statement-breakpoint

-- For the settings page (as the user): the row, created if needed.
CREATE FUNCTION app.email_settings_for(p_sub_account_id uuid) RETURNS public.email_settings
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.has_module(p_sub_account_id, 'conversations') THEN RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501'; END IF;
  RETURN app.ensure_email_settings(p_sub_account_id);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.email_settings_for(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.email_settings_for(uuid) TO authenticated;
--> statement-breakpoint

-- Agency staff resume built-in sending after a pause (the rate check then starts afresh).
CREATE FUNCTION app.resume_email_sending(p_sub_account_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid;
BEGIN
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account_id;
  IF v_agency IS NULL OR NOT app.is_agency_member(v_agency) THEN RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501'; END IF;
  UPDATE public.email_settings SET paused_at = NULL, pause_reason = NULL, resumed_at = now()
  WHERE sub_account_id = p_sub_account_id AND paused_at IS NOT NULL;
  RETURN FOUND;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.resume_email_sending(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.resume_email_sending(uuid) TO authenticated;
--> statement-breakpoint

-- After SES created the identity: store its DKIM tokens and MAIL FROM subdomain (admins of the sub-account).
CREATE FUNCTION app.set_sending_domain_tokens(p_id uuid, p_tokens text[], p_mail_from text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_sub uuid;
BEGIN
  SELECT sub_account_id INTO v_sub FROM public.sending_domains WHERE id = p_id;
  IF v_sub IS NULL OR NOT app.can_manage_sub_account(v_sub) THEN RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501'; END IF;
  UPDATE public.sending_domains SET dkim_tokens = p_tokens[1:3], mail_from_domain = left(p_mail_from, 253) WHERE id = p_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.set_sending_domain_tokens(uuid, text[], text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.set_sending_domain_tokens(uuid, text[], text) TO authenticated;
--> statement-breakpoint

-- ── Server-only (app_service) ────────────────────────────────────────────────────────

-- Who and how a sub-account sends to one address: provider, sender, pause, and whether the address is
-- suppressed (hard bounce or spam complaint on any contact with that email in this sub-account).
CREATE FUNCTION app.email_sender(p_sub_account_id uuid, p_to text)
RETURNS TABLE (provider text, from_local text, domain text, from_name text, reply_to text, physical_address text,
  fallback_local text, paused boolean, pause_reason text, suppressed boolean, business_name text, agency_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.email_settings;
BEGIN
  r := app.ensure_email_settings(p_sub_account_id);
  IF r IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT r.provider, r.from_local,
    (SELECT d.domain FROM public.sending_domains d WHERE d.id = r.domain_id AND d.status = 'verified'),
    coalesce(nullif(r.from_name, ''), s.name), nullif(r.reply_to, ''), nullif(r.physical_address, ''),
    r.fallback_local, r.paused_at IS NOT NULL, r.pause_reason,
    EXISTS (SELECT 1 FROM public.contacts c WHERE c.sub_account_id = p_sub_account_id AND lower(c.email) = lower(p_to) AND c.email_status <> 'ok'),
    s.name, s.agency_id
  FROM public.sub_accounts s WHERE s.id = p_sub_account_id;
END; $$;
--> statement-breakpoint

-- One built-in email went out (counted per UTC day).
CREATE FUNCTION app.email_count_sent(p_sub_account_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.email_usage (agency_id, sub_account_id, day, sent)
  SELECT s.agency_id, s.id, (now() AT TIME ZONE 'UTC')::date, 1 FROM public.sub_accounts s WHERE s.id = p_sub_account_id
  ON CONFLICT (sub_account_id, day) DO UPDATE SET sent = public.email_usage.sent + 1;
$$;
--> statement-breakpoint

-- An SES event (after the app has verified the SNS signature). Updates the message, the contact's
-- email status and the day's counts, and pauses built-in sending when the rolling 30-day bounce rate
-- passes 2% or the complaint rate passes 0.1% (from 200 sends). Returns who to notify when it pauses.
-- Repeat deliveries of the same event don't count twice: counts move only with the message's status.
CREATE FUNCTION app.ses_event(p_provider_message_id text, p_type text, p_recipients text[], p_detail text, p_hard boolean)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  m record;
  v_day date := (now() AT TIME ZONE 'UTC')::date;
  v_col text;
  v_changed boolean := false;
  v_settings public.email_settings;
  v_since date;
  t record;
  v_reason text;
BEGIN
  SELECT id, agency_id, sub_account_id, status, error INTO m FROM public.messages
  WHERE channel = 'email' AND direction = 'outbound' AND provider_message_id = p_provider_message_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('found', false); END IF;

  IF p_type = 'Delivery' THEN
    UPDATE public.messages SET status = 'delivered' WHERE id = m.id AND status IN ('queued', 'sent');
    v_changed := FOUND; v_col := 'delivered';
  ELSIF p_type = 'Open' THEN
    UPDATE public.messages SET status = 'read' WHERE id = m.id AND status IN ('sent', 'delivered');
    v_changed := FOUND; v_col := 'opened';
  ELSIF p_type = 'Click' THEN
    UPDATE public.messages SET status = 'read' WHERE id = m.id AND status IN ('sent', 'delivered');
    v_changed := true; v_col := 'clicked';
  ELSIF p_type = 'Bounce' AND p_hard THEN
    UPDATE public.messages SET status = 'failed', error = left('Bounced: ' || coalesce(p_detail, 'address does not exist'), 500)
    WHERE id = m.id AND (status <> 'failed' OR error IS NULL OR error NOT LIKE 'Bounced:%');
    v_changed := FOUND; v_col := 'bounced';
    UPDATE public.contacts SET email_status = 'bounced', email_status_at = now()
    WHERE sub_account_id = m.sub_account_id AND lower(email) = ANY (SELECT lower(x) FROM unnest(p_recipients) x) AND email_status = 'ok';
  ELSIF p_type = 'Bounce' THEN
    -- Soft bounce (mailbox full, temporary): noted, not suppressed.
    UPDATE public.messages SET error = left('Soft bounce: ' || coalesce(p_detail, 'temporary problem'), 500) WHERE id = m.id AND status <> 'failed';
  ELSIF p_type = 'Complaint' THEN
    UPDATE public.messages SET error = 'Marked as spam by the recipient' WHERE id = m.id AND error IS DISTINCT FROM 'Marked as spam by the recipient';
    v_changed := FOUND; v_col := 'complained';
    UPDATE public.contacts SET email_status = 'complained', email_status_at = now(), unsubscribed_at = coalesce(unsubscribed_at, now())
    WHERE sub_account_id = m.sub_account_id AND lower(email) = ANY (SELECT lower(x) FROM unnest(p_recipients) x) AND email_status <> 'complained';
  ELSIF p_type IN ('Reject', 'Rendering Failure') THEN
    UPDATE public.messages SET status = 'failed', error = left(p_type || ': ' || coalesce(p_detail, ''), 500) WHERE id = m.id AND status <> 'failed';
  END IF;

  IF v_changed AND v_col IS NOT NULL THEN
    EXECUTE format('INSERT INTO public.email_usage (agency_id, sub_account_id, day, %1$I) VALUES ($1, $2, $3, 1)
      ON CONFLICT (sub_account_id, day) DO UPDATE SET %1$I = public.email_usage.%1$I + 1', v_col)
    USING m.agency_id, m.sub_account_id, v_day;
  END IF;

  IF NOT (v_changed AND v_col IN ('bounced', 'complained')) THEN RETURN jsonb_build_object('found', true, 'paused', false); END IF;

  -- Rolling 30-day rates (since the last resume).
  v_settings := app.ensure_email_settings(m.sub_account_id);
  IF v_settings.paused_at IS NOT NULL THEN RETURN jsonb_build_object('found', true, 'paused', false); END IF;
  v_since := greatest(v_day - 29, coalesce((v_settings.resumed_at AT TIME ZONE 'UTC')::date, v_day - 29));
  SELECT coalesce(sum(sent), 0) AS sent, coalesce(sum(bounced), 0) AS bounced, coalesce(sum(complained), 0) AS complained INTO t
  FROM public.email_usage WHERE sub_account_id = m.sub_account_id AND day >= v_since;
  IF t.sent < 200 THEN RETURN jsonb_build_object('found', true, 'paused', false); END IF;
  IF t.bounced::numeric / t.sent > 0.02 THEN
    v_reason := format('Bounce rate %s%% over the last %s sends (limit 2%%)', round(t.bounced::numeric * 100 / t.sent, 2), t.sent);
  ELSIF t.complained::numeric / t.sent > 0.001 THEN
    v_reason := format('Spam complaint rate %s%% over the last %s sends (limit 0.1%%)', round(t.complained::numeric * 100 / t.sent, 2), t.sent);
  ELSE
    RETURN jsonb_build_object('found', true, 'paused', false);
  END IF;
  UPDATE public.email_settings SET paused_at = now(), pause_reason = v_reason WHERE sub_account_id = m.sub_account_id AND paused_at IS NULL;
  IF NOT FOUND THEN RETURN jsonb_build_object('found', true, 'paused', false); END IF;
  RETURN jsonb_build_object(
    'found', true, 'paused', true, 'reason', v_reason, 'agency_id', m.agency_id, 'sub_account_id', m.sub_account_id,
    'sub_account_name', (SELECT name FROM public.sub_accounts WHERE id = m.sub_account_id),
    'notify', coalesce((
      SELECT jsonb_agg(DISTINCT p.email) FROM public.agency_members am JOIN public.profiles p ON p.id = am.user_id
      WHERE am.agency_id = m.agency_id AND am.role = 'owner' AND p.email IS NOT NULL), '[]'::jsonb));
END; $$;
--> statement-breakpoint

-- Domains waiting for DNS (checked every 10 minutes for 3 days, then daily for verified ones).
CREATE FUNCTION app.sending_domains_to_check(p_limit int) RETURNS TABLE (id uuid, domain text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT d.id, d.domain FROM public.sending_domains d
  WHERE (d.status = 'pending' AND d.created_at > now() - interval '3 days' AND (d.last_checked_at IS NULL OR d.last_checked_at < now() - interval '10 minutes'))
     OR (d.status <> 'pending' AND (d.last_checked_at IS NULL OR d.last_checked_at < now() - interval '1 day'))
  ORDER BY d.last_checked_at NULLS FIRST LIMIT least(greatest(p_limit, 1), 50);
$$;
--> statement-breakpoint
CREATE FUNCTION app.set_sending_domain_status(p_id uuid, p_status text, p_mail_from_status text, p_error text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.sending_domains SET
    status = CASE WHEN p_status IN ('pending', 'verified', 'failed') THEN p_status ELSE status END,
    mail_from_status = left(p_mail_from_status, 40),
    last_error = left(p_error, 500),
    last_checked_at = now(),
    verified_at = CASE WHEN p_status = 'verified' THEN coalesce(verified_at, now()) ELSE NULL END
  WHERE id = p_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.email_sender(uuid, text), app.email_count_sent(uuid), app.ses_event(text, text, text[], text, boolean),
  app.sending_domains_to_check(int), app.set_sending_domain_status(uuid, text, text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.email_sender(uuid, text), app.email_count_sent(uuid), app.ses_event(text, text, text[], text, boolean),
  app.sending_domains_to_check(int), app.set_sending_domain_status(uuid, text, text, text) TO app_service;
