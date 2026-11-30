-- Community: spaces, channels, members, posts, comments, likes.
ALTER TABLE public.products ADD CONSTRAINT products_community_fk FOREIGN KEY (community_id, sub_account_id)
  REFERENCES public.communities (id, sub_account_id) ON DELETE SET NULL (community_id);
--> statement-breakpoint
ALTER TABLE public.community_posts ADD CONSTRAINT community_posts_author_contact_fk FOREIGN KEY (author_contact_id, sub_account_id)
  REFERENCES public.contacts (id, sub_account_id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE public.community_comments ADD CONSTRAINT community_comments_author_contact_fk FOREIGN KEY (author_contact_id, sub_account_id)
  REFERENCES public.contacts (id, sub_account_id) ON DELETE CASCADE;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.communities FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_members FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.community_posts FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.communities FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.community_channels FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OF status OR DELETE ON public.community_members FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER UPDATE OF pinned OR DELETE ON public.community_posts FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER DELETE ON public.community_comments FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.communities ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.community_channels ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.community_members ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.community_posts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.community_comments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.community_likes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY communities_select ON public.communities FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY communities_write ON public.communities FOR ALL TO authenticated USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY community_channels_select ON public.community_channels FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_channels_write ON public.community_channels FOR ALL TO authenticated USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY community_members_all ON public.community_members FOR ALL TO authenticated USING (app.has_module(sub_account_id, 'community')) WITH CHECK (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_posts_select ON public.community_posts FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
-- The team posts as themselves; members post through the portal functions.
CREATE POLICY community_posts_insert ON public.community_posts FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'community') AND author_user_id = auth.uid() AND author_contact_id IS NULL AND comment_count = 0 AND like_count = 0);
--> statement-breakpoint
CREATE POLICY community_posts_update ON public.community_posts FOR UPDATE TO authenticated
  USING (app.can_manage_sub_account(sub_account_id) OR author_user_id = auth.uid()) WITH CHECK (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_posts_delete ON public.community_posts FOR DELETE TO authenticated
  USING (app.can_manage_sub_account(sub_account_id) OR author_user_id = auth.uid());
--> statement-breakpoint
REVOKE UPDATE ON public.community_posts FROM authenticated;
--> statement-breakpoint
GRANT UPDATE (title, body, pinned) ON public.community_posts TO authenticated;
--> statement-breakpoint
CREATE POLICY community_comments_select ON public.community_comments FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY community_comments_insert ON public.community_comments FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'community') AND author_user_id = auth.uid() AND author_contact_id IS NULL);
--> statement-breakpoint
CREATE POLICY community_comments_delete ON public.community_comments FOR DELETE TO authenticated
  USING (app.can_manage_sub_account(sub_account_id) OR author_user_id = auth.uid());
--> statement-breakpoint
REVOKE UPDATE ON public.community_comments FROM anon, authenticated;
--> statement-breakpoint
CREATE POLICY community_likes_select ON public.community_likes FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.community_likes FROM anon, authenticated;
--> statement-breakpoint

-- Comment and like counters on posts.
CREATE FUNCTION app.community_counts() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_post uuid := coalesce(NEW.post_id, OLD.post_id); v_delta int := CASE WHEN TG_OP = 'INSERT' THEN 1 ELSE -1 END;
BEGIN
  IF TG_TABLE_NAME = 'community_comments' THEN
    UPDATE public.community_posts SET comment_count = greatest(comment_count + v_delta, 0) WHERE id = v_post;
  ELSE
    UPDATE public.community_posts SET like_count = greatest(like_count + v_delta, 0) WHERE id = v_post;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER counts AFTER INSERT OR DELETE ON public.community_comments FOR EACH ROW EXECUTE FUNCTION app.community_counts();
--> statement-breakpoint
CREATE TRIGGER counts AFTER INSERT OR DELETE ON public.community_likes FOR EACH ROW EXECUTE FUNCTION app.community_counts();
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_counts() FROM public, anon, authenticated;
--> statement-breakpoint

-- Access: manual (RLS), payment and automation.
CREATE FUNCTION app.grant_community(p_community_id uuid, p_contact_id uuid, p_source text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record; v_id uuid;
BEGIN
  SELECT co.id, co.agency_id, co.sub_account_id INTO c FROM public.communities co
  JOIN public.contacts ct ON ct.id = p_contact_id AND ct.sub_account_id = co.sub_account_id
  WHERE co.id = p_community_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO public.community_members (agency_id, sub_account_id, community_id, contact_id, source)
  VALUES (c.agency_id, c.sub_account_id, c.id, p_contact_id, p_source)
  ON CONFLICT (community_id, contact_id) DO UPDATE SET status = 'active'
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.grant_community(uuid, uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.on_order_paid() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p record;
BEGIN
  IF NEW.status = 'paid' AND OLD.status <> 'paid' AND NEW.contact_id IS NOT NULL THEN
    SELECT pr.course_id, pr.community_id INTO p FROM public.products pr WHERE pr.id = NEW.product_id;
    IF p.course_id IS NOT NULL THEN PERFORM app.grant_course(p.course_id, NEW.contact_id, 'payment'); END IF;
    IF p.community_id IS NOT NULL THEN PERFORM app.grant_community(p.community_id, NEW.contact_id, 'payment'); END IF;
    PERFORM app.enroll_contact(NEW.sub_account_id, NEW.contact_id, 'order_paid', NEW.product_id::text, NULL);
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.workflow_grant_community(p_id uuid, p_community_id uuid) RETURNS uuid
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.grant_community(p_community_id, e.contact_id, 'automation') FROM public.workflow_enrollments e
  JOIN public.communities c ON c.id = p_community_id AND c.sub_account_id = e.sub_account_id
  WHERE e.id = p_id;
$$;
--> statement-breakpoint

-- ── Portal (app_service, after the server checks the signed session) ─────────────────

-- Members of a published community can sign in to the portal too.
CREATE OR REPLACE FUNCTION app.student_lookup(p_sub_account_id uuid, p_email text)
RETURNS TABLE (contact_id uuid, first_name text, business_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.id, c.first_name, s.name FROM public.contacts c
  JOIN public.sub_accounts s ON s.id = c.sub_account_id
  WHERE c.sub_account_id = p_sub_account_id AND lower(c.email) = lower(trim(p_email))
    AND (EXISTS (SELECT 1 FROM public.course_enrollments e JOIN public.courses co ON co.id = e.course_id
                 WHERE e.contact_id = c.id AND e.status = 'active' AND co.status = 'published')
      OR EXISTS (SELECT 1 FROM public.community_members m JOIN public.communities cm ON cm.id = m.community_id
                 WHERE m.contact_id = c.id AND m.status = 'active' AND cm.status = 'published'))
  LIMIT 1;
$$;
--> statement-breakpoint
CREATE FUNCTION app.student_communities(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', cm.id, 'name', cm.name, 'description', cm.description,
    'members', (SELECT count(*) FROM public.community_members x WHERE x.community_id = cm.id AND x.status = 'active')) ORDER BY m.joined_at), '[]'::jsonb)
  FROM public.community_members m JOIN public.communities cm ON cm.id = m.community_id
  WHERE m.contact_id = p_contact_id AND m.sub_account_id = p_sub_account_id AND m.status = 'active' AND cm.status = 'published';
$$;
--> statement-breakpoint
CREATE FUNCTION app.community_is_member(p_sub_account_id uuid, p_contact_id uuid, p_community_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.community_members m JOIN public.communities cm ON cm.id = m.community_id
    WHERE m.community_id = p_community_id AND m.contact_id = p_contact_id AND m.sub_account_id = p_sub_account_id
      AND m.status = 'active' AND cm.status = 'published');
$$;
--> statement-breakpoint
CREATE FUNCTION app.community_author(p_contact uuid, p_user uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN p_user IS NOT NULL THEN jsonb_build_object('name', coalesce((SELECT full_name FROM public.profiles WHERE id = p_user), 'Team'), 'team', true)
    ELSE jsonb_build_object('name', coalesce((SELECT nullif(trim(concat_ws(' ', first_name, left(last_name, 1))), '') FROM public.contacts WHERE id = p_contact), 'Member'), 'team', false, 'contact_id', p_contact) END;
$$;
--> statement-breakpoint
CREATE FUNCTION app.community_feed(p_sub_account_id uuid, p_contact_id uuid, p_community_id uuid, p_channel_id uuid, p_limit int) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN NOT app.community_is_member(p_sub_account_id, p_contact_id, p_community_id) THEN NULL ELSE jsonb_build_object(
    'community', (SELECT jsonb_build_object('id', id, 'name', name, 'description', description) FROM public.communities WHERE id = p_community_id),
    'channels', coalesce((SELECT jsonb_agg(jsonb_build_object('id', id, 'name', name, 'team_only', team_only) ORDER BY position, created_at) FROM public.community_channels WHERE community_id = p_community_id), '[]'::jsonb),
    'posts', coalesce((SELECT jsonb_agg(x.j ORDER BY x.pinned DESC, x.created_at DESC) FROM (
      SELECT p.pinned, p.created_at, jsonb_build_object('id', p.id, 'channel_id', p.channel_id, 'title', p.title, 'body', p.body, 'pinned', p.pinned,
        'comment_count', p.comment_count, 'like_count', p.like_count, 'created_at', p.created_at,
        'liked', EXISTS (SELECT 1 FROM public.community_likes l WHERE l.post_id = p.id AND l.contact_id = p_contact_id),
        'mine', coalesce(p.author_contact_id = p_contact_id, false),
        'author', app.community_author(p.author_contact_id, p.author_user_id)) AS j
      FROM public.community_posts p
      WHERE p.community_id = p_community_id AND (p_channel_id IS NULL OR p.channel_id = p_channel_id)
      ORDER BY p.pinned DESC, p.created_at DESC LIMIT least(greatest(p_limit, 1), 100)) x), '[]'::jsonb)) END;
$$;
--> statement-breakpoint
CREATE FUNCTION app.community_post(p_sub_account_id uuid, p_contact_id uuid, p_post_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', p.id, 'community_id', p.community_id, 'channel_id', p.channel_id, 'title', p.title, 'body', p.body, 'pinned', p.pinned,
    'like_count', p.like_count, 'created_at', p.created_at, 'mine', coalesce(p.author_contact_id = p_contact_id, false),
    'liked', EXISTS (SELECT 1 FROM public.community_likes l WHERE l.post_id = p.id AND l.contact_id = p_contact_id),
    'author', app.community_author(p.author_contact_id, p.author_user_id),
    'comments', coalesce((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'body', c.body, 'created_at', c.created_at, 'mine', coalesce(c.author_contact_id = p_contact_id, false),
      'author', app.community_author(c.author_contact_id, c.author_user_id)) ORDER BY c.created_at) FROM public.community_comments c WHERE c.post_id = p.id), '[]'::jsonb))
  FROM public.community_posts p
  WHERE p.id = p_post_id AND p.sub_account_id = p_sub_account_id AND app.community_is_member(p_sub_account_id, p_contact_id, p.community_id);
$$;
--> statement-breakpoint
CREATE FUNCTION app.community_create_post(p_sub_account_id uuid, p_contact_id uuid, p_channel_id uuid, p_title text, p_body text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE ch record; v_id uuid;
BEGIN
  SELECT * INTO ch FROM public.community_channels WHERE id = p_channel_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND OR ch.team_only OR NOT app.community_is_member(p_sub_account_id, p_contact_id, ch.community_id) THEN RETURN NULL; END IF;
  IF length(trim(coalesce(p_body, ''))) = 0 THEN RAISE EXCEPTION 'empty post' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.community_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, title, body)
  VALUES (ch.agency_id, ch.sub_account_id, ch.community_id, ch.id, p_contact_id, left(nullif(trim(p_title), ''), 200), left(p_body, 10000))
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.community_add_comment(p_sub_account_id uuid, p_contact_id uuid, p_post_id uuid, p_body text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE p record; v_id uuid;
BEGIN
  SELECT * INTO p FROM public.community_posts WHERE id = p_post_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND OR NOT app.community_is_member(p_sub_account_id, p_contact_id, p.community_id) THEN RETURN NULL; END IF;
  IF length(trim(coalesce(p_body, ''))) = 0 THEN RAISE EXCEPTION 'empty comment' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.community_comments (agency_id, sub_account_id, post_id, author_contact_id, body)
  VALUES (p.agency_id, p.sub_account_id, p.id, p_contact_id, left(p_body, 5000)) RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.community_toggle_like(p_sub_account_id uuid, p_contact_id uuid, p_post_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE p record;
BEGIN
  SELECT * INTO p FROM public.community_posts WHERE id = p_post_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND OR NOT app.community_is_member(p_sub_account_id, p_contact_id, p.community_id) THEN RETURN NULL; END IF;
  DELETE FROM public.community_likes WHERE post_id = p.id AND contact_id = p_contact_id;
  IF FOUND THEN RETURN false; END IF;
  INSERT INTO public.community_likes (agency_id, sub_account_id, post_id, contact_id) VALUES (p.agency_id, p.sub_account_id, p.id, p_contact_id);
  RETURN true;
END; $$;
--> statement-breakpoint
-- Members can delete their own posts and comments.
CREATE FUNCTION app.community_delete_own(p_sub_account_id uuid, p_contact_id uuid, p_kind text, p_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_kind = 'post' THEN
    DELETE FROM public.community_posts WHERE id = p_id AND sub_account_id = p_sub_account_id AND author_contact_id = p_contact_id;
  ELSE
    DELETE FROM public.community_comments WHERE id = p_id AND sub_account_id = p_sub_account_id AND author_contact_id = p_contact_id;
  END IF;
  RETURN FOUND;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_grant_community(uuid, uuid), app.student_communities(uuid, uuid), app.community_is_member(uuid, uuid, uuid),
  app.community_author(uuid, uuid), app.community_feed(uuid, uuid, uuid, uuid, int), app.community_post(uuid, uuid, uuid),
  app.community_create_post(uuid, uuid, uuid, text, text), app.community_add_comment(uuid, uuid, uuid, text),
  app.community_toggle_like(uuid, uuid, uuid), app.community_delete_own(uuid, uuid, text, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_grant_community(uuid, uuid), app.student_communities(uuid, uuid), app.community_is_member(uuid, uuid, uuid),
  app.community_author(uuid, uuid), app.community_feed(uuid, uuid, uuid, uuid, int), app.community_post(uuid, uuid, uuid),
  app.community_create_post(uuid, uuid, uuid, text, text), app.community_add_comment(uuid, uuid, uuid, text),
  app.community_toggle_like(uuid, uuid, uuid), app.community_delete_own(uuid, uuid, text, uuid) TO app_service;
