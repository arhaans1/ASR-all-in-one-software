-- Reviews widget (docs/REPUTATION.md "Reviews widget"). After rating, the contact can write a few words for others to
-- read and allow them to be shown with their first name. The team picks which of those to show (reputation.manage,
-- shown_at only), and app.public_reviews (anon) lists the shown ones for the embeddable page /reviews/<account>.
-- - reputation_open is 0195's plus has_testimonial and public_ok.
-- - The audit trigger now also covers the words, the permission and the team's choice.

CREATE OR REPLACE FUNCTION app.reputation_open(p_token text) RETURNS jsonb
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
    'has_review_url', EXISTS (SELECT 1 FROM public.reputation_settings x WHERE x.sub_account_id = r.sub_account_id AND x.review_url IS NOT NULL),
    'has_testimonial', r.testimonial IS NOT NULL,
    'public_ok', r.public_ok);
END;
$$;
--> statement-breakpoint
-- The contact's words for others to read, once, after rating; p_public_ok lets the business show them with their
-- first name and rating. Returns what's saved (null for an unknown link).
CREATE FUNCTION app.reputation_testimonial(p_token text, p_text text, p_public_ok boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.reputation_requests; v_text text := nullif(left(trim(coalesce(p_text, '')), 1000), '');
BEGIN
  IF p_token IS NULL OR char_length(p_token) NOT BETWEEN 20 AND 64 THEN RETURN NULL; END IF;
  IF v_text IS NULL THEN RAISE EXCEPTION 'write a few words first' USING ERRCODE = '22023'; END IF;
  UPDATE public.reputation_requests
    SET testimonial = v_text, public_ok = coalesce(p_public_ok, false)
    WHERE token = p_token AND rating IS NOT NULL AND testimonial IS NULL;
  SELECT * INTO r FROM public.reputation_requests WHERE token = p_token;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('has_testimonial', r.testimonial IS NOT NULL, 'public_ok', r.public_ok);
END;
$$;
--> statement-breakpoint
-- The reviews an account chose to show, newest first: first name and last initial, stars, words, month. Only with the
-- contact's permission, while Reputation is on and the account is live. Null for an unknown or hidden account.
CREATE FUNCTION app.public_reviews(p_sub_account_id uuid, p_limit int) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN s.id IS NULL THEN NULL ELSE jsonb_build_object(
    'business', s.name,
    'reviews', coalesce((
      SELECT jsonb_agg(jsonb_build_object('name', x.name, 'rating', x.rating, 'text', x.testimonial, 'date', x.month) ORDER BY x.at DESC)
      FROM (
        SELECT coalesce(nullif(trim(c.first_name), '') || coalesce(' ' || upper(left(nullif(trim(c.last_name), ''), 1)) || '.', ''), 'A customer') AS name,
          r.rating, r.testimonial, coalesce(r.rated_at, r.created_at) AS at,
          to_char(coalesce(r.rated_at, r.created_at) AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') AS month
        FROM public.reputation_requests r JOIN public.contacts c ON c.id = r.contact_id
        WHERE r.sub_account_id = s.id AND r.shown_at IS NOT NULL AND r.public_ok AND r.rating IS NOT NULL
        ORDER BY coalesce(r.rated_at, r.created_at) DESC
        LIMIT greatest(1, least(coalesce(p_limit, 12), 50))
      ) x), '[]'::jsonb)) END
  FROM (SELECT 1) d
  LEFT JOIN public.sub_accounts s ON s.id = p_sub_account_id AND s.status = 'active' AND app.sub_account_live(s.id)
    AND app.feature_state(s.id, 'reputation') = 'enabled';
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.reputation_testimonial(text, text, boolean), app.public_reviews(uuid, int) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.reputation_testimonial(text, text, boolean), app.public_reviews(uuid, int) TO anon, authenticated, app_service;
--> statement-breakpoint
-- The team changes only shown_at (Show on website / Hide), with "Change review settings".
REVOKE UPDATE ON public.reputation_requests FROM anon, authenticated;
--> statement-breakpoint
GRANT UPDATE (shown_at) ON public.reputation_requests TO authenticated;
--> statement-breakpoint
CREATE POLICY reputation_requests_show ON public.reputation_requests FOR UPDATE TO authenticated
  USING (app.can(sub_account_id, 'reputation.manage')) WITH CHECK (app.can(sub_account_id, 'reputation.manage'));
--> statement-breakpoint
DROP TRIGGER audit ON public.reputation_requests;
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OF rating, feedback, testimonial, public_ok, shown_at OR DELETE ON public.reputation_requests FOR EACH ROW EXECUTE FUNCTION app.audit_row();
