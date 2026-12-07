-- Blog (docs/BLOG.md): posts of a client account, shown to visitors on the account's own domain at /blog and
-- /blog/<slug> (and /b/<account>/… on the app's address). The team reads them with "Pages & websites"; writing
-- needs funnels.edit, deleting funnels.delete, and anything that changes what visitors see (publishing,
-- unpublishing, editing a live or scheduled post) funnels.publish. Visitors read only live posts (published, the
-- publish time come) through the two functions below.

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.blog_posts FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.blog_posts FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.blog_posts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.blog_posts FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.blog_posts TO authenticated;
--> statement-breakpoint
CREATE POLICY blog_posts_select ON public.blog_posts FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'funnels'));
--> statement-breakpoint
CREATE POLICY blog_posts_insert ON public.blog_posts FOR INSERT TO authenticated
  WITH CHECK (app.can(sub_account_id, 'funnels.edit'));
--> statement-breakpoint
CREATE POLICY blog_posts_update ON public.blog_posts FOR UPDATE TO authenticated
  USING (app.can(sub_account_id, 'funnels.edit')) WITH CHECK (app.can(sub_account_id, 'funnels.edit'));
--> statement-breakpoint
CREATE POLICY blog_posts_delete ON public.blog_posts FOR DELETE TO authenticated
  USING (app.can(sub_account_id, 'funnels.delete'));
--> statement-breakpoint

-- Publishing, unpublishing and editing a published (live or scheduled) post need funnels.publish, as on pages.
CREATE FUNCTION app.guard_blog_publish() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF current_user = 'authenticated'
    AND (NEW.status = 'published' OR (TG_OP = 'UPDATE' AND OLD.status = 'published'))
    AND NOT app.can(NEW.sub_account_id, 'funnels.publish') THEN
    RAISE EXCEPTION 'publishing blog posts needs the funnels.publish permission' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.guard_blog_publish() FROM public;
--> statement-breakpoint
CREATE TRIGGER guard_blog_publish BEFORE INSERT OR UPDATE ON public.blog_posts FOR EACH ROW EXECUTE FUNCTION app.guard_blog_publish();
--> statement-breakpoint

-- For visitors: a page of the blog's live posts, newest first (12 a page), optionally in one category (any case),
-- with the account's name and time zone, every category in use and the total. Null when the account isn't live or has no live
-- posts at all (so the blog of an account without one answers "not found").
CREATE FUNCTION app.blog_index(p_sub_account_id uuid, p_category text, p_page int) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH live AS (
    SELECT b.* FROM public.blog_posts b
    WHERE b.sub_account_id = p_sub_account_id AND b.status = 'published' AND b.published_at <= now()
      AND app.sub_account_live(p_sub_account_id)
  ), hit AS (
    SELECT * FROM live
    WHERE coalesce(btrim(p_category), '') = ''
      OR EXISTS (SELECT 1 FROM unnest(live.categories) c WHERE lower(c) = lower(btrim(p_category)))
  ), pg AS (
    SELECT least(greatest(coalesce(p_page, 1), 1), 1000) AS n
  )
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM live) THEN NULL ELSE jsonb_build_object(
    'business', (SELECT s.name FROM public.sub_accounts s WHERE s.id = p_sub_account_id),
    'timezone', (SELECT s.timezone FROM public.sub_accounts s WHERE s.id = p_sub_account_id),
    'categories', coalesce((SELECT jsonb_agg(c ORDER BY lower(c)) FROM (
        SELECT DISTINCT ON (lower(c)) c FROM live, unnest(live.categories) c ORDER BY lower(c), c LIMIT 50) x), '[]'::jsonb),
    'total', (SELECT count(*) FROM hit),
    'page', (SELECT n FROM pg),
    'pageSize', 12,
    'posts', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'slug', h.slug, 'title', h.title, 'excerpt', h.excerpt, 'coverImageUrl', h.cover_image_url,
        'authorName', h.author_name, 'categories', to_jsonb(h.categories), 'publishedAt', h.published_at) ORDER BY h.published_at DESC, h.id)
      FROM (SELECT * FROM hit ORDER BY published_at DESC, id LIMIT 12 OFFSET ((SELECT n FROM pg) - 1) * 12) h), '[]'::jsonb)
  ) END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.blog_index(uuid, text, int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.blog_index(uuid, text, int) TO anon, authenticated;
--> statement-breakpoint

-- For visitors: one live post with its body, and up to three other recent live posts.
CREATE FUNCTION app.blog_post_public(p_sub_account_id uuid, p_slug text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'business', s.name,
    'timezone', s.timezone,
    'post', jsonb_build_object('slug', b.slug, 'title', b.title, 'excerpt', b.excerpt, 'body', b.body,
      'coverImageUrl', b.cover_image_url, 'authorName', b.author_name, 'categories', to_jsonb(b.categories),
      'seoTitle', b.seo_title, 'seoDescription', b.seo_description, 'publishedAt', b.published_at, 'updatedAt', b.updated_at),
    'more', coalesce((SELECT jsonb_agg(jsonb_build_object('slug', o.slug, 'title', o.title, 'excerpt', o.excerpt,
        'coverImageUrl', o.cover_image_url, 'publishedAt', o.published_at) ORDER BY o.published_at DESC, o.id)
      FROM (SELECT * FROM public.blog_posts o WHERE o.sub_account_id = b.sub_account_id AND o.id <> b.id
        AND o.status = 'published' AND o.published_at <= now() ORDER BY o.published_at DESC, o.id LIMIT 3) o), '[]'::jsonb))
  FROM public.blog_posts b
  JOIN public.sub_accounts s ON s.id = b.sub_account_id
  WHERE b.sub_account_id = p_sub_account_id AND b.slug = p_slug AND b.status = 'published' AND b.published_at <= now()
    AND app.sub_account_live(p_sub_account_id);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.blog_post_public(uuid, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.blog_post_public(uuid, text) TO anon, authenticated;
