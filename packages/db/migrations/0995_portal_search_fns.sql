-- One search in the member portal's header (docs/COURSES.md "Portal search"; Courses & Community Phase 6c): posts,
-- comments, members, courses and lessons whose text contains what the member typed (2–100 characters, case ignored,
-- up to 10 of each). Only what the member could open anyway: posts and comments in communities they're in
-- (app.community_is_member), members of the portal (app.portal_members, as on the Members tab), published courses, and
-- lessons of the courses they have. For the portal's server after the signed student session (app_service).
-- Additive: a new function.

CREATE FUNCTION app.student_search(p_sub_account_id uuid, p_contact_id uuid, p_q text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_q text := left(lower(trim(coalesce(p_q, ''))), 100); v_like text;
BEGIN
  IF char_length(v_q) < 2 OR NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN
    RETURN NULL;
  END IF;
  v_like := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  RETURN jsonb_build_object(
    'posts', coalesce((SELECT jsonb_agg(x.j ORDER BY x.created_at DESC) FROM (
      SELECT p.created_at, jsonb_build_object('id', p.id, 'community_id', p.community_id, 'community', c.name, 'title', p.title,
        'body', left(p.body, 300), 'author', app.community_author(p.author_contact_id, p.author_user_id), 'created_at', p.created_at) AS j
      FROM public.community_posts p JOIN public.communities c ON c.id = p.community_id
      WHERE p.sub_account_id = p_sub_account_id AND (lower(coalesce(p.title, '')) LIKE v_like OR lower(p.body) LIKE v_like)
        AND app.community_is_member(p_sub_account_id, p_contact_id, p.community_id)
      ORDER BY p.created_at DESC LIMIT 10) x), '[]'::jsonb),
    'comments', coalesce((SELECT jsonb_agg(x.j ORDER BY x.created_at DESC) FROM (
      SELECT cc.created_at, jsonb_build_object('id', cc.id, 'post_id', p.id, 'community_id', p.community_id, 'post', coalesce(p.title, left(p.body, 80)),
        'body', left(cc.body, 300), 'author', app.community_author(cc.author_contact_id, cc.author_user_id), 'created_at', cc.created_at) AS j
      FROM public.community_comments cc JOIN public.community_posts p ON p.id = cc.post_id
      WHERE cc.sub_account_id = p_sub_account_id AND lower(cc.body) LIKE v_like
        AND app.community_is_member(p_sub_account_id, p_contact_id, p.community_id)
      ORDER BY cc.created_at DESC LIMIT 10) x), '[]'::jsonb),
    'members', coalesce((SELECT jsonb_agg(jsonb_build_object('contact_id', x.contact_id, 'name', x.name) ORDER BY x.name) FROM (
      SELECT pm.contact_id, app.member_display_name(pm.contact_id) AS name
      FROM app.portal_members(p_sub_account_id) pm
      WHERE lower(app.member_display_name(pm.contact_id)) LIKE v_like
      ORDER BY 2 LIMIT 10) x), '[]'::jsonb),
    'courses', coalesce((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'title', x.title, 'access', x.access) ORDER BY x.title) FROM (
      SELECT co.id, co.title, EXISTS (SELECT 1 FROM public.course_enrollments e WHERE e.course_id = co.id AND e.contact_id = p_contact_id AND e.status = 'active') AS access
      FROM public.courses co
      WHERE co.sub_account_id = p_sub_account_id AND co.status = 'published'
        AND (lower(co.title) LIKE v_like OR lower(coalesce(co.description, '')) LIKE v_like)
      ORDER BY co.title LIMIT 10) x), '[]'::jsonb),
    'lessons', coalesce((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'title', x.title, 'course_id', x.course_id, 'course', x.course) ORDER BY x.course, x.title) FROM (
      SELECT l.id, l.title, co.id AS course_id, co.title AS course
      FROM public.course_lessons l
      JOIN public.course_modules m ON m.id = l.module_id
      JOIN public.courses co ON co.id = m.course_id
      JOIN public.course_enrollments e ON e.course_id = co.id AND e.contact_id = p_contact_id AND e.status = 'active'
      WHERE co.sub_account_id = p_sub_account_id AND app.course_visible(co.status, e.source) AND lower(l.title) LIKE v_like
      ORDER BY co.title, l.title LIMIT 10) x), '[]'::jsonb));
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_search(uuid, uuid, text) FROM public, anon, authenticated;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_search(uuid, uuid, text) TO app_service;
