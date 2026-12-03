-- Community post images: the member feed and a single post now include image_url (team posts only).
-- Same signatures and return type (jsonb), so grants stay as they are.
CREATE OR REPLACE FUNCTION app.community_feed(p_sub_account_id uuid, p_contact_id uuid, p_community_id uuid, p_channel_id uuid, p_limit int) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN NOT app.community_is_member(p_sub_account_id, p_contact_id, p_community_id) THEN NULL ELSE jsonb_build_object(
    'community', (SELECT jsonb_build_object('id', id, 'name', name, 'description', description) FROM public.communities WHERE id = p_community_id),
    'channels', coalesce((SELECT jsonb_agg(jsonb_build_object('id', id, 'name', name, 'team_only', team_only) ORDER BY position, created_at) FROM public.community_channels WHERE community_id = p_community_id), '[]'::jsonb),
    'posts', coalesce((SELECT jsonb_agg(x.j ORDER BY x.pinned DESC, x.created_at DESC) FROM (
      SELECT p.pinned, p.created_at, jsonb_build_object('id', p.id, 'channel_id', p.channel_id, 'title', p.title, 'body', p.body, 'image_url', p.image_url, 'pinned', p.pinned,
        'comment_count', p.comment_count, 'like_count', p.like_count, 'created_at', p.created_at,
        'liked', EXISTS (SELECT 1 FROM public.community_likes l WHERE l.post_id = p.id AND l.contact_id = p_contact_id),
        'mine', coalesce(p.author_contact_id = p_contact_id, false),
        'author', app.community_author(p.author_contact_id, p.author_user_id)) AS j
      FROM public.community_posts p
      WHERE p.community_id = p_community_id AND (p_channel_id IS NULL OR p.channel_id = p_channel_id)
      ORDER BY p.pinned DESC, p.created_at DESC LIMIT least(greatest(p_limit, 1), 100)) x), '[]'::jsonb)) END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.community_post(p_sub_account_id uuid, p_contact_id uuid, p_post_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', p.id, 'community_id', p.community_id, 'channel_id', p.channel_id, 'title', p.title, 'body', p.body, 'image_url', p.image_url, 'pinned', p.pinned,
    'like_count', p.like_count, 'created_at', p.created_at, 'mine', coalesce(p.author_contact_id = p_contact_id, false),
    'liked', EXISTS (SELECT 1 FROM public.community_likes l WHERE l.post_id = p.id AND l.contact_id = p_contact_id),
    'author', app.community_author(p.author_contact_id, p.author_user_id),
    'comments', coalesce((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'body', c.body, 'created_at', c.created_at, 'mine', coalesce(c.author_contact_id = p_contact_id, false),
      'author', app.community_author(c.author_contact_id, c.author_user_id)) ORDER BY c.created_at) FROM public.community_comments c WHERE c.post_id = p.id), '[]'::jsonb))
  FROM public.community_posts p
  WHERE p.id = p_post_id AND p.sub_account_id = p_sub_account_id AND app.community_is_member(p_sub_account_id, p_contact_id, p.community_id);
$$;
