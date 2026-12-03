-- Reputation in automations (docs/REPUTATION.md "Automations"): the "Ask for a review" step records a review request for
-- the enrolled contact and returns what the runner needs to write the message. Nothing is recorded when the account
-- has no review link, Reputation is off for it, or the contact was asked in the last 7 days (like the contact page).
CREATE FUNCTION app.workflow_review_request(p_id uuid, p_channel text, p_token text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e record;
  s record;
BEGIN
  IF p_channel NOT IN ('email', 'whatsapp', 'whatsapp_qr') THEN RAISE EXCEPTION 'bad channel' USING ERRCODE = '22023'; END IF;
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('skip', 'not_found'); END IF;
  IF app.feature_state(e.sub_account_id, 'reputation') IS DISTINCT FROM 'enabled' THEN RETURN jsonb_build_object('skip', 'off'); END IF;
  SELECT x.review_url, x.message, x.email_subject INTO s FROM public.reputation_settings x WHERE x.sub_account_id = e.sub_account_id;
  IF s.review_url IS NULL THEN RETURN jsonb_build_object('skip', 'no_link'); END IF;
  IF EXISTS (SELECT 1 FROM public.reputation_requests r WHERE r.contact_id = e.contact_id AND r.created_at > now() - interval '7 days') THEN
    RETURN jsonb_build_object('skip', 'recent');
  END IF;
  INSERT INTO public.reputation_requests (agency_id, sub_account_id, contact_id, channel, token)
  VALUES (e.agency_id, e.sub_account_id, e.contact_id, p_channel, p_token);
  RETURN jsonb_build_object('message', s.message, 'subject', s.email_subject,
    'business', (SELECT a.name FROM public.sub_accounts a WHERE a.id = e.sub_account_id));
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_review_request(uuid, text, text) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_review_request(uuid, text, text) TO app_service;
