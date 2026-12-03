-- Who a post in this community reaches by email: its members with an email address who haven't
-- unsubscribed or turned announcement emails off.
CREATE FUNCTION app.community_audience(p_community_id uuid) RETURNS TABLE (contact_id uuid, email text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.id, lower(c.email) FROM public.communities cm
  JOIN public.contacts c ON c.sub_account_id = cm.sub_account_id
  WHERE cm.id = p_community_id AND cm.status = 'published' AND c.email IS NOT NULL AND c.unsubscribed_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.member_profiles mp WHERE mp.contact_id = c.id AND NOT mp.notify_announcements)
    AND CASE WHEN cm.kind = 'general' THEN c.id IN (SELECT pm.contact_id FROM app.portal_members(cm.sub_account_id) pm)
      ELSE EXISTS (SELECT 1 FROM public.community_members m WHERE m.community_id = cm.id AND m.contact_id = c.id AND m.status = 'active')
        OR EXISTS (SELECT 1 FROM public.course_enrollments e JOIN public.courses co ON co.id = e.course_id
                   WHERE e.course_id = cm.course_id AND e.contact_id = c.id AND e.status = 'active' AND co.status = 'published') END;
$$;
--> statement-breakpoint

-- Emails a team post to its community's members as a broadcast (sent by the broadcasts runner, with
-- the usual unsubscribe link and plan limits). Admins only, like starting a broadcast; once per post.
CREATE FUNCTION app.community_announce(p_post_id uuid, p_origin text) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE p record; cm record; v_b uuid; v_count int; v_link text;
BEGIN
  SELECT * INTO p FROM public.community_posts WHERE id = p_post_id FOR UPDATE;
  IF NOT FOUND OR NOT app.can_manage_sub_account(p.sub_account_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p.author_user_id IS NULL THEN RAISE EXCEPTION 'only the team''s posts can be emailed' USING ERRCODE = '22023'; END IF;
  IF p.broadcast_id IS NOT NULL THEN RAISE EXCEPTION 'this post has already been emailed' USING ERRCODE = '22023'; END IF;
  SELECT * INTO cm FROM public.communities WHERE id = p.community_id;
  IF cm.status <> 'published' THEN RAISE EXCEPTION 'publish the community first' USING ERRCODE = '22023'; END IF;
  SELECT count(*) INTO v_count FROM app.community_audience(cm.id);
  IF v_count = 0 THEN RETURN 0; END IF;
  v_link := rtrim(left(p_origin, 200), '/') || '/learn/' || p.sub_account_id || '/community/' || p.community_id || '/p/' || p.id;
  INSERT INTO public.broadcasts (agency_id, sub_account_id, name, channel, subject, body, status, origin, recipients, started_at, created_by)
  VALUES (p.agency_id, p.sub_account_id, left('Announcement: ' || coalesce(p.title, left(p.body, 60)), 200), 'email',
    left(coalesce(p.title, cm.name || ': a new announcement'), 200),
    left(p.body, 18000) || E'\n\nOpen it in the community: ' || v_link, 'sending', left(p_origin, 200), v_count, now(), auth.uid())
  RETURNING id INTO v_b;
  INSERT INTO public.broadcast_recipients (agency_id, sub_account_id, broadcast_id, contact_id, email)
  SELECT p.agency_id, p.sub_account_id, v_b, a.contact_id, a.email FROM app.community_audience(cm.id) a
  ON CONFLICT (broadcast_id, contact_id) DO NOTHING;
  UPDATE public.community_posts SET broadcast_id = v_b WHERE id = p.id;
  RETURN v_count;
END; $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.community_audience(uuid), app.community_announce(uuid, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.community_announce(uuid, text) TO authenticated;
