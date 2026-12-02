-- Hierarchy phase 6: Project Studio rails. Items (documents for now), send for review
-- (draft → in_review → changes_requested | approved), comments anchored to text ranges or image
-- regions, approvals by signed-in reviewers or by guests through no-login review links (token,
-- optional password, 14-day expiry, revocable). Downstream builders read only approved content.
-- See docs/HIERARCHY.md.

ALTER TABLE public.studio_items ADD CONSTRAINT studio_items_approved_review_fk FOREIGN KEY (approved_review_id, sub_account_id) REFERENCES public.review_requests(id, sub_account_id) ON DELETE SET NULL (approved_review_id);
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.studio_items FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.review_requests FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.studio_items FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.review_requests FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.review_links FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.review_comments FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.studio_items ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.review_requests ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.review_links ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.review_comments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Items: open with the module; drafts are written by people who can edit. Reviews, links and
-- comments change only through the functions below.
CREATE POLICY studio_items_select ON public.studio_items FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'project_studio'));
--> statement-breakpoint
CREATE POLICY studio_items_insert ON public.studio_items FOR INSERT TO authenticated
  WITH CHECK ((app.can(sub_account_id, 'project_studio.edit') OR app.platform_sub_access(sub_account_id)) AND status = 'draft' AND approved_review_id IS NULL);
--> statement-breakpoint
CREATE POLICY studio_items_update ON public.studio_items FOR UPDATE TO authenticated
  USING (app.can(sub_account_id, 'project_studio.edit') OR app.platform_sub_access(sub_account_id))
  WITH CHECK (app.can(sub_account_id, 'project_studio.edit') OR app.platform_sub_access(sub_account_id));
--> statement-breakpoint
CREATE POLICY studio_items_remove ON public.studio_items FOR DELETE TO authenticated
  USING (app.can(sub_account_id, 'project_studio.edit') OR app.platform_sub_access(sub_account_id));
--> statement-breakpoint
CREATE POLICY review_requests_select ON public.review_requests FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'project_studio'));
--> statement-breakpoint
CREATE POLICY review_comments_select ON public.review_comments FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'project_studio'));
--> statement-breakpoint
CREATE POLICY review_links_select ON public.review_links FOR SELECT TO authenticated
  USING (app.can(sub_account_id, 'project_studio.send_for_review') OR app.platform_sub_access(sub_account_id));
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.review_requests, public.review_links, public.review_comments FROM anon, authenticated;
--> statement-breakpoint
-- Only the editable columns of a draft (status and approval move through the functions).
REVOKE UPDATE ON public.studio_items FROM authenticated;
--> statement-breakpoint
GRANT UPDATE (title, content) ON public.studio_items TO authenticated;
--> statement-breakpoint

CREATE FUNCTION app.studio_can(p_sub_account_id uuid, p_key text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.can(p_sub_account_id, p_key) OR app.platform_sub_access(p_sub_account_id);
$$;
--> statement-breakpoint
CREATE FUNCTION app.studio_valid_content(p_content jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT jsonb_typeof(p_content -> 'blocks') = 'array' AND jsonb_array_length(p_content -> 'blocks') <= 500 AND pg_column_size(p_content) < 1000000
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_content -> 'blocks') b WHERE coalesce(b ->> 'type', '') NOT IN ('text', 'image'));
$$;
--> statement-breakpoint
ALTER TABLE public.studio_items ADD CONSTRAINT studio_items_content_check CHECK (app.studio_valid_content(content));
--> statement-breakpoint
CREATE FUNCTION app.studio_anchor_ok(p_anchor jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT p_anchor IS NULL OR (jsonb_typeof(p_anchor) = 'object' AND p_anchor ->> 'type' IN ('text', 'region') AND pg_column_size(p_anchor) < 4000);
$$;
--> statement-breakpoint

-- ── Send for review ────────────────────────────────────────────────────────────────────
CREATE FUNCTION app.send_for_review(p_item_id uuid, p_message text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE i record; v_id uuid;
BEGIN
  SELECT * INTO i FROM public.studio_items WHERE id = p_item_id;
  IF NOT FOUND OR NOT app.studio_can(i.sub_account_id, 'project_studio.send_for_review') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF jsonb_array_length(i.content -> 'blocks') = 0 THEN RAISE EXCEPTION 'add some content first' USING ERRCODE = '22023'; END IF;
  -- A new round replaces an open one.
  UPDATE public.review_requests SET status = 'cancelled' WHERE item_type = i.item_type AND item_id = i.id AND status = 'in_review';
  INSERT INTO public.review_requests (agency_id, sub_account_id, item_type, item_id, title, content, message, requested_by)
  VALUES (i.agency_id, i.sub_account_id, i.item_type, i.id, i.title, i.content, nullif(left(trim(coalesce(p_message, '')), 2000), ''), auth.uid())
  RETURNING id INTO v_id;
  UPDATE public.studio_items SET status = 'in_review' WHERE id = i.id;
  RETURN v_id;
END; $$;
--> statement-breakpoint

-- A no-login link for this review. Returns the token (shown once; only its hash is stored).
CREATE FUNCTION app.create_review_link(p_review_id uuid, p_password text, p_days int) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; v_token text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''); v_salt text;
BEGIN
  SELECT * INTO r FROM public.review_requests WHERE id = p_review_id;
  IF NOT FOUND OR NOT app.studio_can(r.sub_account_id, 'project_studio.send_for_review') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF r.status <> 'in_review' THEN RAISE EXCEPTION 'this review is closed' USING ERRCODE = '22023'; END IF;
  IF coalesce(p_days, 14) NOT BETWEEN 1 AND 14 THEN RAISE EXCEPTION 'links last 1 to 14 days' USING ERRCODE = '22023'; END IF;
  IF nullif(p_password, '') IS NOT NULL THEN
    IF length(p_password) < 4 OR length(p_password) > 100 THEN RAISE EXCEPTION 'use a password of 4 to 100 characters' USING ERRCODE = '22023'; END IF;
    v_salt := replace(gen_random_uuid()::text, '-', '');
  END IF;
  INSERT INTO public.review_links (agency_id, sub_account_id, review_request_id, token_hash, password_salt, password_hash, expires_at, created_by)
  VALUES (r.agency_id, r.sub_account_id, r.id, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), v_salt,
          CASE WHEN v_salt IS NULL THEN NULL ELSE encode(sha256(convert_to(v_salt || p_password, 'UTF8')), 'hex') END,
          now() + make_interval(days => coalesce(p_days, 14)), auth.uid());
  RETURN v_token;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.revoke_review_link(p_link_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE l record;
BEGIN
  SELECT * INTO l FROM public.review_links WHERE id = p_link_id;
  IF NOT FOUND OR NOT app.studio_can(l.sub_account_id, 'project_studio.send_for_review') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  UPDATE public.review_links SET revoked_at = coalesce(revoked_at, now()) WHERE id = p_link_id;
END; $$;
--> statement-breakpoint

-- ── Comments, copy edits and decisions (signed in) ──────────────────────────────────────
CREATE FUNCTION app.review_comment(p_review_id uuid, p_body text, p_anchor jsonb) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; v_id uuid;
BEGIN
  SELECT * INTO r FROM public.review_requests WHERE id = p_review_id;
  IF NOT FOUND OR NOT app.studio_can(r.sub_account_id, 'project_studio.comment') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF length(trim(coalesce(p_body, ''))) = 0 OR length(p_body) > 5000 OR NOT app.studio_anchor_ok(p_anchor) THEN RAISE EXCEPTION 'write a comment' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.review_comments (agency_id, sub_account_id, review_request_id, author_user_id, body, anchor)
  VALUES (r.agency_id, r.sub_account_id, r.id, auth.uid(), trim(p_body), p_anchor) RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- Copy edits in review change the frozen copy (needs edit_copy for clients, edit for staff).
CREATE FUNCTION app.review_edit_copy(p_review_id uuid, p_content jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record;
BEGIN
  SELECT * INTO r FROM public.review_requests WHERE id = p_review_id;
  IF NOT FOUND OR NOT (app.studio_can(r.sub_account_id, 'project_studio.edit_copy') OR app.studio_can(r.sub_account_id, 'project_studio.edit')) THEN
    RAISE EXCEPTION 'you can comment, but not change the copy' USING ERRCODE = '42501';
  END IF;
  IF r.status <> 'in_review' THEN RAISE EXCEPTION 'this review is closed' USING ERRCODE = '22023'; END IF;
  IF NOT app.studio_valid_content(p_content) THEN RAISE EXCEPTION 'invalid content' USING ERRCODE = '22023'; END IF;
  UPDATE public.review_requests SET content = p_content WHERE id = r.id;
  INSERT INTO public.review_comments (agency_id, sub_account_id, review_request_id, kind, author_user_id, body)
  VALUES (r.agency_id, r.sub_account_id, r.id, 'copy_edit', auth.uid(), 'Edited the copy');
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.review_apply_decision(p_review_id uuid, p_decision text, p_note text, p_user uuid, p_guest text, p_link uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record;
BEGIN
  SELECT * INTO r FROM public.review_requests WHERE id = p_review_id FOR UPDATE;
  IF r.status <> 'in_review' THEN RAISE EXCEPTION 'this review is already closed' USING ERRCODE = '22023'; END IF;
  IF p_decision NOT IN ('approved', 'changes_requested') THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  UPDATE public.review_requests SET status = p_decision, decided_at = now(), decided_by = p_user, decided_by_guest = p_guest, decision_note = nullif(left(trim(coalesce(p_note, '')), 2000), '')
  WHERE id = r.id;
  INSERT INTO public.review_comments (agency_id, sub_account_id, review_request_id, kind, author_user_id, guest_name, review_link_id, body)
  VALUES (r.agency_id, r.sub_account_id, r.id, p_decision, p_user, p_guest, p_link, coalesce(nullif(left(trim(coalesce(p_note, '')), 2000), ''), ''));
  UPDATE public.studio_items SET status = p_decision, approved_review_id = CASE WHEN p_decision = 'approved' THEN r.id ELSE approved_review_id END
  WHERE item_type = r.item_type AND id = r.item_id;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.review_decide(p_review_id uuid, p_decision text, p_note text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record;
BEGIN
  SELECT * INTO r FROM public.review_requests WHERE id = p_review_id;
  IF NOT FOUND OR NOT app.studio_can(r.sub_account_id, 'project_studio.approve') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  PERFORM app.review_apply_decision(r.id, p_decision, p_note, auth.uid(), NULL, NULL);
END; $$;
--> statement-breakpoint
-- What downstream builders use: the approved (frozen) content of an item, or null.
CREATE FUNCTION app.approved_content(p_item_type text, p_item_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT r.content FROM public.studio_items i JOIN public.review_requests r ON r.id = i.approved_review_id AND r.status = 'approved'
  WHERE i.item_type = p_item_type AND i.id = p_item_id AND (app.has_module(i.sub_account_id, 'project_studio') OR current_user = 'app_service');
$$;
--> statement-breakpoint

-- ── Guests (no login): everything goes through the link token ───────────────────────────
-- The live link for a token and password, or a clear error. Guests see only that one review.
CREATE FUNCTION app.review_guest_link(p_token text, p_password text) RETURNS public.review_links
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE l public.review_links;
BEGIN
  SELECT * INTO l FROM public.review_links WHERE token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex');
  IF NOT FOUND THEN RAISE EXCEPTION 'This review link doesn''t exist. Ask for a new one.' USING ERRCODE = 'P0002'; END IF;
  IF l.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'This review link was turned off. Ask for a new one.' USING ERRCODE = '42501'; END IF;
  IF l.expires_at <= now() THEN RAISE EXCEPTION 'This review link has expired. Ask for a new one.' USING ERRCODE = '42501'; END IF;
  IF l.password_hash IS NOT NULL AND (p_password IS NULL OR encode(sha256(convert_to(l.password_salt || p_password, 'UTF8')), 'hex') <> l.password_hash) THEN
    RAISE EXCEPTION '%', CASE WHEN p_password IS NULL THEN 'password required' ELSE 'wrong password' END USING ERRCODE = '28P01';
  END IF;
  UPDATE public.review_links SET last_used_at = now() WHERE id = l.id;
  RETURN l;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.review_guest_open(p_token text, p_password text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE l public.review_links; r record;
BEGIN
  l := app.review_guest_link(p_token, p_password);
  SELECT * INTO r FROM public.review_requests WHERE id = l.review_request_id;
  RETURN jsonb_build_object(
    'title', r.title, 'content', r.content, 'status', r.status, 'message', r.message, 'expires_at', l.expires_at,
    'account', (SELECT s.name FROM public.sub_accounts s WHERE s.id = r.sub_account_id),
    'comments', coalesce((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'kind', c.kind, 'body', c.body, 'anchor', c.anchor, 'at', c.created_at,
        'author', coalesce(c.guest_name, (SELECT coalesce(p.full_name, split_part(p.email, '@', 1)) FROM public.profiles p WHERE p.id = c.author_user_id)))
      ORDER BY c.created_at) FROM public.review_comments c WHERE c.review_request_id = r.id), '[]'::jsonb));
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.review_guest_comment(p_token text, p_password text, p_name text, p_body text, p_anchor jsonb) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE l public.review_links; v_id uuid;
BEGIN
  l := app.review_guest_link(p_token, p_password);
  IF length(trim(coalesce(p_name, ''))) = 0 OR length(p_name) > 80 THEN RAISE EXCEPTION 'add your name' USING ERRCODE = '22023'; END IF;
  IF length(trim(coalesce(p_body, ''))) = 0 OR length(p_body) > 5000 OR NOT app.studio_anchor_ok(p_anchor) THEN RAISE EXCEPTION 'write a comment' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.review_comments (agency_id, sub_account_id, review_request_id, guest_name, review_link_id, body, anchor)
  VALUES (l.agency_id, l.sub_account_id, l.review_request_id, trim(p_name), l.id, trim(p_body), p_anchor) RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.review_guest_decide(p_token text, p_password text, p_name text, p_decision text, p_note text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE l public.review_links;
BEGIN
  l := app.review_guest_link(p_token, p_password);
  IF length(trim(coalesce(p_name, ''))) = 0 OR length(p_name) > 80 THEN RAISE EXCEPTION 'add your name' USING ERRCODE = '22023'; END IF;
  PERFORM app.review_apply_decision(l.review_request_id, p_decision, p_note, NULL, trim(p_name), l.id);
END; $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.studio_can(uuid, text), app.studio_valid_content(jsonb), app.studio_anchor_ok(jsonb), app.send_for_review(uuid, text), app.create_review_link(uuid, text, int),
  app.revoke_review_link(uuid), app.review_comment(uuid, text, jsonb), app.review_edit_copy(uuid, jsonb), app.review_apply_decision(uuid, text, text, uuid, text, uuid),
  app.review_decide(uuid, text, text), app.approved_content(text, uuid), app.review_guest_link(text, text), app.review_guest_open(text, text),
  app.review_guest_comment(text, text, text, text, jsonb), app.review_guest_decide(text, text, text, text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.studio_valid_content(jsonb) TO authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.send_for_review(uuid, text), app.create_review_link(uuid, text, int), app.revoke_review_link(uuid), app.review_comment(uuid, text, jsonb),
  app.review_edit_copy(uuid, jsonb), app.review_decide(uuid, text, text), app.approved_content(text, uuid) TO authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.approved_content(text, uuid) TO app_service;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.review_guest_open(text, text), app.review_guest_comment(text, text, text, text, jsonb), app.review_guest_decide(text, text, text, text, text) TO anon;
