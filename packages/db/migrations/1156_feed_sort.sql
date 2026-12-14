-- Members sort the community feed and page back through older posts (docs/COMMUNITY.md "Sorting and older posts").
--
-- Additive: one new function for the portal, app.community_feed_page (app_service only, after the signed student
-- session), and app.community_feed (latest: 1151) replaced with the same signature and grants as a call to it with the
-- default sort and the first page, so it returns the same as before plus three keys (sort, offset, has_more).
--
-- p_sort: 'new' (default; pinned first, then newest), 'active' (pinned first, then the latest post or comment) or 'top'
-- (most likes, then most comments, then newest; pinned posts are not lifted). Anything else is 'new'. p_offset is
-- capped at 10,000 and p_limit at 1 to 100. Posts with the same sort values keep a fixed order (newest, then id), so
-- the pages don't overlap. has_more says whether another page follows.
CREATE FUNCTION app.community_feed_page(p_sub_account_id uuid, p_contact_id uuid, p_community_id uuid, p_channel_id uuid, p_sort text, p_offset int, p_limit int) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH o AS (
    SELECT CASE WHEN p_sort IN ('top', 'active') THEN p_sort ELSE 'new' END AS sort,
      least(greatest(coalesce(p_offset, 0), 0), 10000) AS off,
      least(greatest(coalesce(p_limit, 1), 1), 100) AS lim
  ), ranked AS (
    SELECT p.*, k.active_at, row_number() OVER (ORDER BY k.pin DESC NULLS LAST, k.likes DESC NULLS LAST, k.comments DESC NULLS LAST,
      k.active_at DESC NULLS LAST, p.created_at DESC, p.id DESC) AS n
    FROM o, public.community_posts p
    CROSS JOIN LATERAL (SELECT CASE WHEN o.sort <> 'top' THEN p.pinned END AS pin,
      CASE WHEN o.sort = 'top' THEN p.like_count END AS likes,
      CASE WHEN o.sort = 'top' THEN p.comment_count END AS comments,
      CASE WHEN o.sort = 'active' THEN greatest(p.created_at, (SELECT max(c.created_at) FROM public.community_comments c WHERE c.post_id = p.id)) END AS active_at) k
    WHERE p.community_id = p_community_id AND (p_channel_id IS NULL OR p.channel_id = p_channel_id)
  ), page AS (
    SELECT r.*, r.n - o.off AS rn FROM ranked r, o WHERE r.n > o.off AND r.n <= o.off + o.lim + 1
  )
  SELECT CASE WHEN NOT app.community_is_member(p_sub_account_id, p_contact_id, p_community_id) THEN NULL ELSE jsonb_build_object(
    'community', (SELECT jsonb_build_object('id', id, 'name', name, 'description', description, 'cover_image_url', cover_image_url, 'icon_url', icon_url) FROM public.communities WHERE id = p_community_id),
    'channels', coalesce((SELECT jsonb_agg(jsonb_build_object('id', id, 'name', name, 'team_only', team_only, 'emoji', emoji) ORDER BY position, created_at) FROM public.community_channels WHERE community_id = p_community_id), '[]'::jsonb),
    'sort', o.sort,
    'offset', o.off,
    'has_more', EXISTS (SELECT 1 FROM page WHERE page.rn > o.lim),
    'posts', coalesce((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'channel_id', p.channel_id, 'title', p.title, 'body', p.body, 'image_url', p.image_url, 'pinned', p.pinned,
        'comment_count', p.comment_count, 'like_count', p.like_count, 'created_at', p.created_at, 'edited_at', p.edited_at, 'active_at', p.active_at,
        'liked', EXISTS (SELECT 1 FROM public.community_likes l WHERE l.post_id = p.id AND l.contact_id = p_contact_id),
        'mine', coalesce(p.author_contact_id = p_contact_id, false),
        'author', app.community_author(p.author_contact_id, p.author_user_id)) ORDER BY p.rn) FROM page p WHERE p.rn <= o.lim), '[]'::jsonb)) END
  FROM o;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_feed_page(uuid, uuid, uuid, uuid, text, int, int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.community_feed_page(uuid, uuid, uuid, uuid, text, int, int) TO app_service;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.community_feed(p_sub_account_id uuid, p_contact_id uuid, p_community_id uuid, p_channel_id uuid, p_limit int) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.community_feed_page(p_sub_account_id, p_contact_id, p_community_id, p_channel_id, 'new', 0, p_limit);
$$;
