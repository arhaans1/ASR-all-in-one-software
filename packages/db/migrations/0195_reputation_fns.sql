-- Reputation: review requests (docs/REPUTATION.md). The team reads them with the reputation module, sends them with
-- "Send review requests" and changes the settings with "Change review settings". The contact opens a private link
-- (/rate/<token>): app.reputation_open, app.reputation_rate and app.reputation_review_link, granted to anon.

-- ── Catalog: the module's permissions, the system roles that hold them, and the plan feature ─────────────────────
INSERT INTO public.permissions (key, module, level, label, is_sensitive, superadmin_only) VALUES
  ('reputation.view', 'reputation', 'sub_account', 'Open Reputation', false, false),
  ('reputation.send', 'reputation', 'sub_account', 'Send review requests', false, false),
  ('reputation.manage', 'reputation', 'sub_account', 'Change review settings', false, false)
ON CONFLICT (key) DO UPDATE SET module = excluded.module, level = excluded.level, label = excluded.label, is_sensitive = excluded.is_sensitive, superadmin_only = excluded.superadmin_only;
--> statement-breakpoint
INSERT INTO public.role_permissions (role_id, permission_key)
SELECT r.id, g.permission_key FROM (VALUES
  ('agency_owner', 'reputation.view'), ('agency_owner', 'reputation.send'), ('agency_owner', 'reputation.manage'),
  ('agency_admin', 'reputation.view'), ('agency_admin', 'reputation.send'), ('agency_admin', 'reputation.manage'),
  ('agency_manager', 'reputation.view'), ('agency_manager', 'reputation.send'), ('agency_manager', 'reputation.manage'),
  ('agency_staff', 'reputation.view'), ('agency_staff', 'reputation.send'), ('agency_staff', 'reputation.manage'),
  ('sub_owner', 'reputation.view'), ('sub_owner', 'reputation.send'), ('sub_owner', 'reputation.manage'),
  ('sub_admin', 'reputation.view'), ('sub_admin', 'reputation.send'), ('sub_admin', 'reputation.manage')
) AS g(role_key, permission_key) JOIN public.roles r ON r.key = g.role_key AND r.is_system AND r.agency_id IS NULL
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO public.features (key, label, gates, default_state) VALUES ('reputation', 'Reputation (reviews)', 'reputation', 'enabled')
ON CONFLICT (key) DO UPDATE SET label = excluded.label, gates = excluded.gates, default_state = excluded.default_state;
--> statement-breakpoint

-- ── Tables ─────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.reputation_settings FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.reputation_settings FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
-- Opening the link and clicking through to the review site aren't audited; the rating and feedback are.
CREATE TRIGGER audit AFTER INSERT OR UPDATE OF rating, feedback OR DELETE ON public.reputation_requests FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.reputation_requests FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
ALTER TABLE public.reputation_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.reputation_requests ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY reputation_settings_select ON public.reputation_settings FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'reputation'));
--> statement-breakpoint
CREATE POLICY reputation_settings_insert ON public.reputation_settings FOR INSERT TO authenticated WITH CHECK (app.can(sub_account_id, 'reputation.manage'));
--> statement-breakpoint
CREATE POLICY reputation_settings_update ON public.reputation_settings FOR UPDATE TO authenticated
  USING (app.can(sub_account_id, 'reputation.manage')) WITH CHECK (app.can(sub_account_id, 'reputation.manage'));
--> statement-breakpoint
CREATE POLICY reputation_requests_select ON public.reputation_requests FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'reputation'));
--> statement-breakpoint
-- Requests are only created by the team; the contact's answers come through the link functions below.
CREATE POLICY reputation_requests_insert ON public.reputation_requests FOR INSERT TO authenticated
  WITH CHECK (app.can(sub_account_id, 'reputation.send') AND sent_by = auth.uid());
--> statement-breakpoint
REVOKE ALL ON public.reputation_settings, public.reputation_requests FROM anon;
--> statement-breakpoint

-- ── The contact's link ─────────────────────────────────────────────────────────────────────────────────────────
-- Opens a request: the business name and what's been answered. Marks it opened the first time. Unknown links: null.
CREATE FUNCTION app.reputation_open(p_token text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.reputation_requests;
BEGIN
  IF p_token IS NULL OR char_length(p_token) NOT BETWEEN 20 AND 64 THEN RETURN NULL; END IF;
  UPDATE public.reputation_requests SET opened_at = now() WHERE token = p_token AND opened_at IS NULL;
  SELECT * INTO r FROM public.reputation_requests WHERE token = p_token;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object(
    'business', (SELECT s.name FROM public.sub_accounts s WHERE s.id = r.sub_account_id),
    'first_name', (SELECT nullif(trim(c.first_name), '') FROM public.contacts c WHERE c.id = r.contact_id),
    'rating', r.rating,
    'has_feedback', r.feedback IS NOT NULL,
    'has_review_url', EXISTS (SELECT 1 FROM public.reputation_settings x WHERE x.sub_account_id = r.sub_account_id AND x.review_url IS NOT NULL));
END;
$$;
--> statement-breakpoint
-- Saves the rating (the first one counts) and optional private feedback (once). Returns what's saved.
CREATE FUNCTION app.reputation_rate(p_token text, p_rating int, p_feedback text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.reputation_requests;
BEGIN
  IF p_rating IS NULL OR p_rating NOT BETWEEN 1 AND 5 THEN RAISE EXCEPTION 'pick 1 to 5 stars' USING ERRCODE = '22023'; END IF;
  IF p_token IS NULL OR char_length(p_token) NOT BETWEEN 20 AND 64 THEN RETURN NULL; END IF;
  UPDATE public.reputation_requests
    SET rating = coalesce(rating, p_rating::smallint),
        rated_at = coalesce(rated_at, now()),
        opened_at = coalesce(opened_at, now()),
        feedback = coalesce(feedback, nullif(left(trim(coalesce(p_feedback, '')), 2000), ''))
    WHERE token = p_token
    RETURNING * INTO r;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('rating', r.rating, 'has_feedback', r.feedback IS NOT NULL);
END;
$$;
--> statement-breakpoint
-- The review site's link for this request's account (null when none is set), recording the click the first time.
CREATE FUNCTION app.reputation_review_link(p_token text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_url text;
BEGIN
  IF p_token IS NULL OR char_length(p_token) NOT BETWEEN 20 AND 64 THEN RETURN NULL; END IF;
  SELECT x.review_url INTO v_url FROM public.reputation_requests r JOIN public.reputation_settings x ON x.sub_account_id = r.sub_account_id WHERE r.token = p_token;
  IF v_url IS NULL THEN RETURN NULL; END IF;
  UPDATE public.reputation_requests SET review_clicked_at = now(), opened_at = coalesce(opened_at, now()) WHERE token = p_token AND review_clicked_at IS NULL;
  RETURN v_url;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.reputation_open(text), app.reputation_rate(text, int, text), app.reputation_review_link(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.reputation_open(text), app.reputation_rate(text, int, text), app.reputation_review_link(text) TO anon, authenticated, app_service;
