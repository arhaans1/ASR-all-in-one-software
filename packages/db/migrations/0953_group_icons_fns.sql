-- Group icons and channel emoji in the member portal (docs/COMMUNITY.md "Group icon" and "Channels"), Courses &
-- Community Phase 3c.
--
-- Additive: app.community_feed (latest: 0943) and app.student_space (latest: 0944) are replaced with the same signatures
-- and grants. The feed's community also returns icon_url (0952) and each channel its emoji; student_space returns the
-- main community's and each group's icon_url. Nothing else changes.

CREATE OR REPLACE FUNCTION app.community_feed(p_sub_account_id uuid, p_contact_id uuid, p_community_id uuid, p_channel_id uuid, p_limit int) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN NOT app.community_is_member(p_sub_account_id, p_contact_id, p_community_id) THEN NULL ELSE jsonb_build_object(
    'community', (SELECT jsonb_build_object('id', id, 'name', name, 'description', description, 'cover_image_url', cover_image_url, 'icon_url', icon_url) FROM public.communities WHERE id = p_community_id),
    'channels', coalesce((SELECT jsonb_agg(jsonb_build_object('id', id, 'name', name, 'team_only', team_only, 'emoji', emoji) ORDER BY position, created_at) FROM public.community_channels WHERE community_id = p_community_id), '[]'::jsonb),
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
CREATE OR REPLACE FUNCTION app.student_space(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'general', (SELECT jsonb_build_object('id', cm.id, 'name', cm.name, 'description', cm.description, 'icon_url', cm.icon_url,
        'access', app.community_is_member(p_sub_account_id, p_contact_id, cm.id), 'members', app.community_member_count(cm.id))
      FROM public.communities cm WHERE cm.sub_account_id = p_sub_account_id AND cm.kind = 'general' AND cm.status = 'published'),
    'groups', coalesce((SELECT jsonb_agg(g.j ORDER BY g.position, g.created_at) FROM (
      SELECT cm.position, cm.created_at, jsonb_build_object('id', cm.id, 'name', cm.name, 'description', cm.description,
        'cover_image_url', cm.cover_image_url, 'icon_url', cm.icon_url, 'course_id', cm.course_id, 'members', app.community_member_count(cm.id),
        'access', app.community_is_member(p_sub_account_id, p_contact_id, cm.id),
        'offers', CASE WHEN app.community_is_member(p_sub_account_id, p_contact_id, cm.id) THEN '[]'::jsonb
                       ELSE app.access_offers(p_sub_account_id, cm.course_id, cm.id) END) AS j
      FROM public.communities cm
      WHERE cm.sub_account_id = p_sub_account_id AND cm.kind = 'group' AND cm.status = 'published'
        -- A course's group shows once the course is published.
        AND (cm.course_id IS NULL OR EXISTS (SELECT 1 FROM public.courses gc WHERE gc.id = cm.course_id AND gc.status = 'published'))) g), '[]'::jsonb),
    'courses', coalesce((SELECT jsonb_agg(c.j ORDER BY c.has DESC, c.created_at) FROM (
      SELECT (e.id IS NOT NULL) AS has, co.created_at, jsonb_build_object('id', co.id, 'status', co.status, 'title', co.title, 'description', co.description,
        'cover_image_url', co.cover_image_url, 'access', e.id IS NOT NULL,
        'group_id', (SELECT id FROM public.communities g WHERE g.course_id = co.id AND g.status = 'published'),
        'lessons', (SELECT count(*) FROM public.course_lessons l WHERE l.course_id = co.id),
        'completed', CASE WHEN e.id IS NULL THEN 0 ELSE (SELECT count(*) FROM public.lesson_progress p WHERE p.enrollment_id = e.id) END,
        'offers', CASE WHEN e.id IS NULL THEN app.access_offers(p_sub_account_id, co.id, NULL) ELSE '[]'::jsonb END) AS j
      FROM public.courses co
      LEFT JOIN public.course_enrollments e ON e.course_id = co.id AND e.contact_id = p_contact_id AND e.status = 'active'
      WHERE co.sub_account_id = p_sub_account_id AND app.course_visible(co.status, e.source)) c), '[]'::jsonb));
$$;
