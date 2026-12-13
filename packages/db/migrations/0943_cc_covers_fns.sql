-- Community banners and lesson thumbnails in the member portal (docs/COMMUNITY.md "Banner", docs/COURSES.md
-- "Lesson thumbnails").
--
-- Additive: 0193's app.community_feed and 0617's app.student_course replaced with the same signatures and grants; each
-- returns one more key (the community's cover_image_url, each lesson's thumbnail_url from 0942), nothing else changes.

CREATE OR REPLACE FUNCTION app.community_feed(p_sub_account_id uuid, p_contact_id uuid, p_community_id uuid, p_channel_id uuid, p_limit int) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN NOT app.community_is_member(p_sub_account_id, p_contact_id, p_community_id) THEN NULL ELSE jsonb_build_object(
    'community', (SELECT jsonb_build_object('id', id, 'name', name, 'description', description, 'cover_image_url', cover_image_url) FROM public.communities WHERE id = p_community_id),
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

CREATE OR REPLACE FUNCTION app.student_course(p_sub_account_id uuid, p_contact_id uuid, p_course_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; co record; v_tz text;
BEGIN
  SELECT en.* INTO e FROM public.course_enrollments en
  WHERE en.course_id = p_course_id AND en.contact_id = p_contact_id AND en.sub_account_id = p_sub_account_id AND en.status = 'active';
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO co FROM public.courses WHERE id = p_course_id AND status = 'published';
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT timezone INTO v_tz FROM public.sub_accounts WHERE id = p_sub_account_id;
  UPDATE public.course_enrollments SET last_seen_at = now() WHERE id = e.id;
  RETURN jsonb_build_object(
    'id', co.id, 'title', co.title, 'description', co.description, 'enrolled_at', e.enrolled_at, 'lessons_in_order', co.lessons_in_order, 'video_completion', co.video_completion,
    'modules', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', m.id, 'title', m.title,
        'unlock_at', app.module_unlock_at(e.enrolled_at, m.drip_days, m.drip_on, v_tz),
        'unlocked', app.module_unlock_at(e.enrolled_at, m.drip_days, m.drip_on, v_tz) <= now(),
        'lessons', coalesce((
          SELECT jsonb_agg(jsonb_build_object('id', l.id, 'title', l.title, 'thumbnail_url', l.thumbnail_url,
            'completed', EXISTS (SELECT 1 FROM public.lesson_progress p WHERE p.enrollment_id = e.id AND p.lesson_id = l.id),
            'open', app.student_lesson_open(e.id, l.id)) ORDER BY l.position, l.created_at)
          FROM public.course_lessons l WHERE l.module_id = m.id), '[]'::jsonb))
        ORDER BY m.position, m.created_at)
      FROM public.course_modules m WHERE m.course_id = co.id), '[]'::jsonb));
END; $$;
