-- Community Track B (docs/COMMUNITY.md "Points rewards", "Channel read locks", "Lesson reward locks", "Member journey"):
-- what 1491/1492's tables do once rows exist. Points rewards are given automatically when a member's points cross the
-- mark (from the reward's active_from on), once to members already past it when the team asks (retroactive) and by
-- hand; a reward's badge is given with it and 'notify_team' alerts the team. Locked channels and reward-locked lessons
-- stay closed in the portal's own functions. The member journey's automatic steps are recorded when met, and
-- effort-only mode refuses steps that track results.
--
-- Additive: with no rewards, no locked channels or lessons and no journey steps, every function answers as before.

-- ── Channel read locks ──────────────────────────────────────────────────────────────────────────────────────────
-- Whether a member may read a channel: unlocked channels, the community's moderators and the team's own profiles
-- always; 'tier' channels for members holding one of read_tier_ids (or a higher tier); 'points_reward' channels for
-- members who earned an 'unlock_channel' reward for it. No channel (or one outside the account): true, the caller's own
-- checks decide.
CREATE FUNCTION app.channel_readable(p_sub_account_id uuid, p_contact_id uuid, p_channel_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((
    SELECT CASE
      WHEN ch.read_lock_mode = 'none' THEN true
      WHEN p_contact_id IS NULL THEN false
      WHEN EXISTS (SELECT 1 FROM public.contacts ct WHERE ct.id = p_contact_id AND ct.team_user_id IS NOT NULL) THEN true
      WHEN app.community_moderator_role(p_sub_account_id, p_contact_id, ch.community_id) IS NOT NULL THEN true
      WHEN ch.read_lock_mode = 'tier' THEN EXISTS (
        SELECT 1 FROM unnest(ch.read_tier_ids) x(id) WHERE app.holds_tier(cm.portal_id, p_contact_id, x.id))
      WHEN ch.read_lock_mode = 'points_reward' THEN EXISTS (
        SELECT 1 FROM public.community_member_rewards mr JOIN public.community_point_rewards pr ON pr.id = mr.reward_id
        WHERE mr.contact_id = p_contact_id AND pr.channel_id = ch.id AND pr.reward_type = 'unlock_channel')
      ELSE false END
    FROM public.community_channels ch JOIN public.communities cm ON cm.id = ch.community_id
    WHERE ch.id = p_channel_id AND ch.sub_account_id = p_sub_account_id), true);
$$;
--> statement-breakpoint
-- What a member needs to open a locked channel (null when they can read it): the tiers, or the points of the lowest
-- enabled reward that unlocks it, with their own points.
CREATE FUNCTION app.channel_lock_info(p_sub_account_id uuid, p_contact_id uuid, p_channel_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN app.channel_readable(p_sub_account_id, p_contact_id, ch.id) THEN NULL ELSE jsonb_build_object(
    'mode', ch.read_lock_mode,
    'tiers', CASE WHEN ch.read_lock_mode = 'tier' THEN coalesce((
        SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name) ORDER BY t.rank)
        FROM public.community_tiers t WHERE t.id = ANY (ch.read_tier_ids)), '[]'::jsonb) END,
    'reward', CASE WHEN ch.read_lock_mode = 'points_reward' THEN (
        SELECT jsonb_build_object('id', pr.id, 'name', pr.name, 'min_points', pr.min_points)
        FROM public.community_point_rewards pr
        WHERE pr.channel_id = ch.id AND pr.reward_type = 'unlock_channel' AND pr.enabled
        ORDER BY pr.min_points LIMIT 1) END,
    'my_points', coalesce((SELECT t.points FROM public.community_points_totals t WHERE t.portal_id = cm.portal_id AND t.contact_id = p_contact_id), 0)) END
  FROM public.community_channels ch JOIN public.communities cm ON cm.id = ch.community_id
  WHERE ch.id = p_channel_id AND ch.sub_account_id = p_sub_account_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.channel_readable(uuid, uuid, uuid), app.channel_lock_info(uuid, uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.channel_readable(uuid, uuid, uuid), app.channel_lock_info(uuid, uuid, uuid) TO app_service;
--> statement-breakpoint
-- 1445's, and a locked channel's posts aren't visible (search, saved posts, a member's posts, reactions, reports, files).
CREATE OR REPLACE FUNCTION app.community_post_visible(p_sub_account_id uuid, p_contact_id uuid, p_post_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.community_posts p
    WHERE p.id = p_post_id AND p.sub_account_id = p_sub_account_id AND app.community_is_member(p_sub_account_id, p_contact_id, p.community_id)
      AND (NOT EXISTS (SELECT 1 FROM public.community_moderation_hides h WHERE h.post_id = p.id)
        OR app.community_moderator_role(p_sub_account_id, p_contact_id, p.community_id) IS NOT NULL)
      AND app.channel_readable(p_sub_account_id, p_contact_id, p.channel_id));
$$;
--> statement-breakpoint
-- 1442's, and nobody posts in a channel they can't read.
CREATE OR REPLACE FUNCTION app.channel_can_post(p_sub_account_id uuid, p_contact_id uuid, p_channel_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN app.community_moderator_role(p_sub_account_id, p_contact_id, ch.community_id) IS NOT NULL THEN true
    WHEN EXISTS (SELECT 1 FROM public.contacts ct WHERE ct.id = p_contact_id AND ct.team_user_id IS NOT NULL) THEN true
    WHEN NOT app.channel_readable(p_sub_account_id, p_contact_id, ch.id) THEN false
    WHEN ch.read_only OR ch.posting_rule = 'team' THEN false
    WHEN ch.posting_rule = 'tier' THEN coalesce((
      SELECT mine.rank >= min(t.rank) FROM public.community_tiers t
      CROSS JOIN (SELECT t2.rank FROM public.community_tiers t2 WHERE t2.id = app.member_tier(cm.portal_id, p_contact_id)) mine
      WHERE t.id = ANY (ch.post_tier_ids) GROUP BY mine.rank), false)
    ELSE true END
  FROM public.community_channels ch JOIN public.communities cm ON cm.id = ch.community_id
  WHERE ch.id = p_channel_id AND ch.sub_account_id = p_sub_account_id;
$$;
--> statement-breakpoint
-- 1445's post page, and not for a post in a locked channel.
CREATE OR REPLACE FUNCTION app.community_post(p_sub_account_id uuid, p_contact_id uuid, p_post_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', p.id, 'community_id', p.community_id, 'channel_id', p.channel_id, 'title', p.title, 'body', p.body, 'image_url', p.image_url, 'pinned', p.pinned,
    'like_count', p.like_count, 'comment_count', p.comment_count, 'created_at', p.created_at, 'edited_at', p.edited_at,
    'mine', coalesce(p.author_contact_id = p_contact_id, false), 'has_poll', p.poll_options IS NOT NULL,
    'can_edit', coalesce(p.author_contact_id = p_contact_id, false)
      AND NOT coalesce((SELECT cm.post_approval FROM public.communities cm WHERE cm.id = p.community_id), false)
      AND NOT coalesce((SELECT ch.team_only FROM public.community_channels ch WHERE ch.id = p.channel_id), false),
    'liked', EXISTS (SELECT 1 FROM public.community_likes l WHERE l.post_id = p.id AND l.contact_id = p_contact_id),
    'following', coalesce(p.author_contact_id = p_contact_id, false)
      OR coalesce((SELECT f.following FROM public.community_post_follows f WHERE f.post_id = p.id AND f.contact_id = p_contact_id),
        EXISTS (SELECT 1 FROM public.community_comments c WHERE c.post_id = p.id AND c.author_contact_id = p_contact_id)),
    'is_moderator', m.is_mod,
    'read_only', coalesce((SELECT ch.read_only FROM public.community_channels ch WHERE ch.id = p.channel_id), false),
    'author', app.community_author(p.author_contact_id, p.author_user_id),
    'comments', coalesce((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'parent_id', c.parent_id, 'body', c.body, 'created_at', c.created_at, 'edited_at', c.edited_at,
      'mine', coalesce(c.author_contact_id = p_contact_id, false),
      'like_count', c.like_count, 'liked', EXISTS (SELECT 1 FROM public.community_comment_likes cl WHERE cl.comment_id = c.id AND cl.contact_id = p_contact_id),
      'reactions', app.community_reaction_summary(NULL, c.id, p_contact_id),
      'hidden', EXISTS (SELECT 1 FROM public.community_moderation_hides h WHERE h.comment_id = c.id),
      'author', app.community_author(c.author_contact_id, c.author_user_id)) ORDER BY c.created_at)
      FROM public.community_comments c WHERE c.post_id = p.id
        AND (m.is_mod OR NOT EXISTS (SELECT 1 FROM public.community_moderation_hides h WHERE h.comment_id = c.id))), '[]'::jsonb))
    || app.community_post_extras(p.id, p_contact_id)
  FROM public.community_posts p
  CROSS JOIN LATERAL (SELECT app.community_moderator_role(p_sub_account_id, p_contact_id, p.community_id) IS NOT NULL AS is_mod) m
  WHERE p.id = p_post_id AND p.sub_account_id = p_sub_account_id AND app.community_is_member(p_sub_account_id, p_contact_id, p.community_id)
    AND (m.is_mod OR NOT EXISTS (SELECT 1 FROM public.community_moderation_hides h WHERE h.post_id = p.id))
    AND app.channel_readable(p_sub_account_id, p_contact_id, p.channel_id);
$$;
--> statement-breakpoint
-- 1464's feed, leaving out the posts of channels the member can't read; each channel says what opens it ('lock').
CREATE OR REPLACE FUNCTION app.community_feed_page_v2(p_sub_account_id uuid, p_contact_id uuid, p_community_id uuid, p_channel_id uuid,
  p_sort text, p_offset integer, p_limit integer, p_filters jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH o AS (
    SELECT CASE WHEN p_sort IN ('top', 'active') THEN p_sort ELSE 'new' END AS sort,
      least(greatest(coalesce(p_offset, 0), 0), 10000) AS off,
      least(greatest(coalesce(p_limit, 1), 1), 100) AS lim,
      nullif(left(coalesce(p_filters ->> 'tag', ''), 40), '') AS tag,
      CASE WHEN p_filters ->> 'type' IN ('text', 'image', 'video', 'poll', 'file') THEN p_filters ->> 'type' END AS kind,
      coalesce((p_filters ->> 'saved')::boolean, false) AS saved,
      app.community_moderator_role(p_sub_account_id, p_contact_id, p_community_id) IS NOT NULL AS is_mod
  ), locked AS (
    SELECT ch.id FROM public.community_channels ch
    WHERE ch.community_id = p_community_id AND ch.read_lock_mode <> 'none'
      AND NOT app.channel_readable(p_sub_account_id, p_contact_id, ch.id)
  ), ranked AS (
    SELECT p.id, p.created_at, k.active_at, row_number() OVER (ORDER BY k.pin DESC NULLS LAST, k.likes DESC NULLS LAST, k.comments DESC NULLS LAST,
      k.active_at DESC NULLS LAST, p.created_at DESC, p.id DESC) AS n
    FROM o, public.community_posts p
    CROSS JOIN LATERAL (SELECT CASE WHEN o.sort <> 'top' THEN p.pinned END AS pin,
      CASE WHEN o.sort = 'top' THEN p.like_count END AS likes,
      CASE WHEN o.sort = 'top' THEN p.comment_count END AS comments,
      CASE WHEN o.sort = 'active' THEN greatest(p.created_at, (SELECT max(c.created_at) FROM public.community_comments c WHERE c.post_id = p.id)) END AS active_at) k
    WHERE p.community_id = p_community_id AND (p_channel_id IS NULL OR p.channel_id = p_channel_id)
      AND (p.channel_id IS NULL OR p.channel_id NOT IN (SELECT id FROM locked))
      AND (o.is_mod OR NOT EXISTS (SELECT 1 FROM public.community_moderation_hides h WHERE h.post_id = p.id))
      AND NOT EXISTS (SELECT 1 FROM public.community_hidden_posts hp WHERE hp.post_id = p.id AND hp.contact_id = p_contact_id)
      AND (o.tag IS NULL OR EXISTS (SELECT 1 FROM public.community_post_tags pt JOIN public.community_tags t ON t.id = pt.tag_id
                                    WHERE pt.post_id = p.id AND t.slug = o.tag))
      AND (NOT o.saved OR EXISTS (SELECT 1 FROM public.community_saved_posts s WHERE s.post_id = p.id AND s.contact_id = p_contact_id))
      AND (o.kind IS NULL
        OR (o.kind = 'poll' AND p.poll_options IS NOT NULL)
        OR (o.kind = 'image' AND (p.image_url IS NOT NULL OR EXISTS (SELECT 1 FROM public.community_post_media m WHERE m.post_id = p.id AND m.kind = 'image')))
        OR (o.kind = 'file' AND EXISTS (SELECT 1 FROM public.community_post_media m WHERE m.post_id = p.id AND m.kind <> 'image'))
        OR (o.kind = 'video' AND p.body ~* '(youtube\.com/|youtu\.be/|vimeo\.com/|loom\.com/|mediadelivery\.net/)')
        OR (o.kind = 'text' AND p.poll_options IS NULL AND p.image_url IS NULL
          AND NOT EXISTS (SELECT 1 FROM public.community_post_media m WHERE m.post_id = p.id)
          AND p.body !~* '(youtube\.com/|youtu\.be/|vimeo\.com/|loom\.com/|mediadelivery\.net/)'))
  ), page AS (
    SELECT r.*, r.n - o.off AS rn FROM ranked r, o WHERE r.n > o.off AND r.n <= o.off + o.lim + 1
  )
  SELECT CASE WHEN NOT app.community_is_member(p_sub_account_id, p_contact_id, p_community_id) THEN NULL ELSE jsonb_build_object(
    'community', (SELECT jsonb_build_object('id', id, 'name', name, 'description', description, 'cover_image_url', cover_image_url, 'icon_url', icon_url) FROM public.communities WHERE id = p_community_id),
    'channels', coalesce((SELECT jsonb_agg(jsonb_build_object('id', id, 'name', name, 'team_only', team_only, 'emoji', emoji,
        'icon', icon, 'description', description, 'posting_rule', posting_rule, 'read_only', read_only, 'read_only_note', read_only_note,
        'can_post', coalesce(app.channel_can_post(p_sub_account_id, p_contact_id, id), false),
        'lock', CASE WHEN read_lock_mode <> 'none' THEN app.channel_lock_info(p_sub_account_id, p_contact_id, id) END) ORDER BY position, created_at)
      FROM public.community_channels WHERE community_id = p_community_id), '[]'::jsonb),
    'pinned_post', (SELECT jsonb_build_object('id', p.id, 'channel_id', p.channel_id, 'title', p.title, 'body', left(p.body, 600), 'image_url', p.image_url,
        'created_at', p.created_at, 'author', app.community_author(p.author_contact_id, p.author_user_id))
      FROM public.community_channels ch JOIN public.community_posts p ON p.id = ch.pinned_post_id
      WHERE ch.id = p_channel_id AND ch.community_id = p_community_id
        AND ch.id NOT IN (SELECT id FROM locked)
        AND (o.is_mod OR NOT EXISTS (SELECT 1 FROM public.community_moderation_hides h WHERE h.post_id = p.id))),
    'sort', o.sort,
    'offset', o.off,
    'filters', jsonb_strip_nulls(jsonb_build_object('tag', o.tag, 'type', o.kind, 'saved', CASE WHEN o.saved THEN true END)),
    'is_moderator', o.is_mod,
    'has_more', EXISTS (SELECT 1 FROM page WHERE page.rn > o.lim),
    'posts', coalesce((SELECT jsonb_agg(app.community_post_card(pg.id, p_contact_id) || jsonb_build_object('active_at', pg.active_at) ORDER BY pg.rn)
      FROM page pg WHERE pg.rn <= o.lim), '[]'::jsonb)) END
  FROM o;
$$;
--> statement-breakpoint
-- 1442's channel header, with what opens it ('lock', null when the member can read it).
CREATE OR REPLACE FUNCTION app.student_channel_info(p_sub_account_id uuid, p_contact_id uuid, p_channel_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', ch.id, 'name', ch.name, 'emoji', ch.emoji, 'icon', ch.icon, 'description', ch.description,
    'posting_rule', ch.posting_rule, 'read_only', ch.read_only, 'read_only_note', ch.read_only_note,
    'members', app.community_member_count(cm.id),
    'muted', EXISTS (SELECT 1 FROM public.community_channel_mutes mu WHERE mu.channel_id = ch.id AND mu.contact_id = p_contact_id),
    'lock', CASE WHEN ch.read_lock_mode <> 'none' THEN app.channel_lock_info(p_sub_account_id, p_contact_id, ch.id) END,
    'people', coalesce((SELECT jsonb_agg(jsonb_build_object('contact_id', c.id,
        'name', coalesce(nullif(trim(concat_ws(' ', c.first_name, left(c.last_name, 1))), ''), 'Member'), 'team', x.team) ORDER BY x.team DESC, c.first_name)
      FROM (SELECT pp.contact_id, pp.team FROM app.portal_people_of(cm.sub_account_id, cm.portal_id) pp
            WHERE cm.kind = 'general' OR app.community_is_member(cm.sub_account_id, pp.contact_id, cm.id) LIMIT 60) x
      JOIN public.contacts c ON c.id = x.contact_id), '[]'::jsonb))
  FROM public.community_channels ch JOIN public.communities cm ON cm.id = ch.community_id
  WHERE ch.id = p_channel_id AND ch.sub_account_id = p_sub_account_id AND app.community_is_member(p_sub_account_id, p_contact_id, cm.id);
$$;
--> statement-breakpoint
-- 1442's unread counts, without channels the member can't read.
CREATE OR REPLACE FUNCTION app.student_channel_unread(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_object_agg(x.community_id, x.channels), '{}'::jsonb) FROM (
    SELECT ch.community_id, jsonb_object_agg(ch.id, n.unread) AS channels
    FROM public.communities cm
    JOIN public.community_channels ch ON ch.community_id = cm.id
    LEFT JOIN public.community_channel_reads r ON r.channel_id = ch.id AND r.contact_id = p_contact_id
    CROSS JOIN LATERAL (SELECT count(*)::int AS unread FROM (
      SELECT 1 FROM public.community_posts p
      WHERE p.channel_id = ch.id AND p.created_at > coalesce(r.last_read_at, now() - interval '7 days')
        AND p.author_contact_id IS DISTINCT FROM p_contact_id LIMIT 99) q) n
    WHERE cm.sub_account_id = p_sub_account_id AND cm.status = 'published' AND app.in_portal(cm.portal_id)
      AND NOT EXISTS (SELECT 1 FROM public.community_channel_mutes mu WHERE mu.channel_id = ch.id AND mu.contact_id = p_contact_id)
      AND n.unread > 0
      AND app.community_is_member(p_sub_account_id, p_contact_id, cm.id)
      AND (ch.read_lock_mode = 'none' OR app.channel_readable(p_sub_account_id, p_contact_id, ch.id))
    GROUP BY ch.community_id) x;
$$;
--> statement-breakpoint
-- Comments, likes, reactions and poll votes by a member need the post's channel to be readable (whichever function adds
-- them). The team's own rows (no contact, or a team profile) pass.
CREATE FUNCTION app.channel_read_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_contact uuid; v_post uuid; v_channel uuid;
BEGIN
  IF TG_TABLE_NAME = 'community_comments' THEN
    v_contact := NEW.author_contact_id; v_post := NEW.post_id;
  ELSIF TG_TABLE_NAME = 'community_comment_likes' THEN
    v_contact := NEW.contact_id; SELECT c.post_id INTO v_post FROM public.community_comments c WHERE c.id = NEW.comment_id;
  ELSIF TG_TABLE_NAME = 'community_reactions' THEN
    v_contact := NEW.contact_id;
    v_post := coalesce(NEW.post_id, (SELECT c.post_id FROM public.community_comments c WHERE c.id = NEW.comment_id));
  ELSE
    v_contact := NEW.contact_id; v_post := NEW.post_id;
  END IF;
  IF v_contact IS NULL OR v_post IS NULL THEN RETURN NEW; END IF;
  SELECT p.channel_id INTO v_channel FROM public.community_posts p WHERE p.id = v_post;
  IF v_channel IS NOT NULL AND NOT app.channel_readable(NEW.sub_account_id, v_contact, v_channel) THEN
    RAISE EXCEPTION 'this channel is locked' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.channel_read_guard() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER channel_read_guard BEFORE INSERT ON public.community_comments FOR EACH ROW EXECUTE FUNCTION app.channel_read_guard();
--> statement-breakpoint
CREATE TRIGGER channel_read_guard BEFORE INSERT ON public.community_likes FOR EACH ROW EXECUTE FUNCTION app.channel_read_guard();
--> statement-breakpoint
CREATE TRIGGER channel_read_guard BEFORE INSERT ON public.community_comment_likes FOR EACH ROW EXECUTE FUNCTION app.channel_read_guard();
--> statement-breakpoint
CREATE TRIGGER channel_read_guard BEFORE INSERT ON public.community_reactions FOR EACH ROW EXECUTE FUNCTION app.channel_read_guard();
--> statement-breakpoint
CREATE TRIGGER channel_read_guard BEFORE INSERT ON public.community_poll_votes FOR EACH ROW EXECUTE FUNCTION app.channel_read_guard();
--> statement-breakpoint

-- ── Lesson reward locks ─────────────────────────────────────────────────────────────────────────────────────────
-- Whether a member earned an 'unlock_lesson' reward for a lesson.
CREATE FUNCTION app.lesson_reward_open(p_contact_id uuid, p_lesson_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.community_member_rewards mr JOIN public.community_point_rewards pr ON pr.id = mr.reward_id
                 WHERE mr.contact_id = p_contact_id AND pr.lesson_id = p_lesson_id AND pr.reward_type = 'unlock_lesson');
$$;
--> statement-breakpoint
-- What opens a reward-locked lesson for a member (null when it's open to them): the lowest enabled reward for it.
CREATE FUNCTION app.lesson_reward_lock(p_contact_id uuid, p_lesson_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN NOT l.reward_locked OR app.lesson_reward_open(p_contact_id, l.id) THEN NULL ELSE jsonb_build_object(
    'reward', (SELECT jsonb_build_object('id', pr.id, 'name', pr.name, 'min_points', pr.min_points)
               FROM public.community_point_rewards pr
               WHERE pr.lesson_id = l.id AND pr.reward_type = 'unlock_lesson' AND pr.enabled ORDER BY pr.min_points LIMIT 1),
    'my_points', coalesce((SELECT t.points FROM public.community_points_totals t JOIN public.courses co ON co.portal_id = t.portal_id
                           WHERE co.id = l.course_id AND t.contact_id = p_contact_id), 0)) END
  FROM public.course_lessons l WHERE l.id = p_lesson_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.lesson_reward_open(uuid, uuid), app.lesson_reward_lock(uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.lesson_reward_open(uuid, uuid), app.lesson_reward_lock(uuid, uuid) TO app_service;
--> statement-breakpoint
-- 0425's gate (every lesson read, file, quiz, assignment and progress goes through it), and a reward-locked lesson opens
-- only for members who earned its reward.
CREATE OR REPLACE FUNCTION app.student_lesson_open(p_enrollment_id uuid, p_lesson_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((
    SELECT app.module_unlock_at(e.enrolled_at, m.drip_days, m.drip_on, s.timezone) <= now()
      AND (NOT l.reward_locked OR app.lesson_reward_open(e.contact_id, l.id))
      AND (NOT co.lessons_in_order OR NOT EXISTS (
        SELECT 1 FROM public.course_lessons pl JOIN public.course_modules pm ON pm.id = pl.module_id
        WHERE pl.course_id = l.course_id
          AND (pm.position, pm.created_at, pl.position, pl.created_at) < (m.position, m.created_at, l.position, l.created_at)
          AND NOT EXISTS (SELECT 1 FROM public.lesson_progress p WHERE p.enrollment_id = e.id AND p.lesson_id = pl.id)))
    FROM public.course_enrollments e
    JOIN public.course_lessons l ON l.id = p_lesson_id AND l.course_id = e.course_id
    JOIN public.course_modules m ON m.id = l.module_id
    JOIN public.courses co ON co.id = l.course_id
    JOIN public.sub_accounts s ON s.id = e.sub_account_id
    WHERE e.id = p_enrollment_id), false);
$$;
--> statement-breakpoint
-- 0948's course page, and each lesson says what opens it when it's reward-locked ('reward_lock').
CREATE OR REPLACE FUNCTION app.student_course(p_sub_account_id uuid, p_contact_id uuid, p_course_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; co record; v_tz text;
BEGIN
  SELECT en.* INTO e FROM public.course_enrollments en
  WHERE en.course_id = p_course_id AND en.contact_id = p_contact_id AND en.sub_account_id = p_sub_account_id AND en.status = 'active';
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO co FROM public.courses WHERE id = p_course_id AND app.course_visible(status, e.source);
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT timezone INTO v_tz FROM public.sub_accounts WHERE id = p_sub_account_id;
  UPDATE public.course_enrollments SET last_seen_at = now() WHERE id = e.id;
  RETURN jsonb_build_object(
    'id', co.id, 'status', co.status, 'title', co.title, 'description', co.description, 'enrolled_at', e.enrolled_at, 'lessons_in_order', co.lessons_in_order, 'video_completion', co.video_completion,
    'modules', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', m.id, 'title', m.title, 'thumbnail_url', m.thumbnail_url,
        'unlock_at', app.module_unlock_at(e.enrolled_at, m.drip_days, m.drip_on, v_tz),
        'unlocked', app.module_unlock_at(e.enrolled_at, m.drip_days, m.drip_on, v_tz) <= now(),
        'lessons', coalesce((
          SELECT jsonb_agg(jsonb_build_object('id', l.id, 'title', l.title, 'thumbnail_url', l.thumbnail_url,
            'completed', EXISTS (SELECT 1 FROM public.lesson_progress p WHERE p.enrollment_id = e.id AND p.lesson_id = l.id),
            'open', app.student_lesson_open(e.id, l.id),
            'reward_lock', CASE WHEN l.reward_locked THEN app.lesson_reward_lock(p_contact_id, l.id) END) ORDER BY l.position, l.created_at)
          FROM public.course_lessons l WHERE l.module_id = m.id), '[]'::jsonb))
        ORDER BY m.position, m.created_at)
      FROM public.course_modules m WHERE m.course_id = co.id), '[]'::jsonb));
END; $$;
--> statement-breakpoint
-- 0423's free previews, never a reward-locked lesson.
CREATE OR REPLACE FUNCTION app.student_course_preview(p_sub_account_id uuid, p_contact_id uuid, p_course_id uuid, p_lesson_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'lessons', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', l.id, 'title', l.title, 'module_title', m.title) ORDER BY m.position, l.position)
      FROM public.course_lessons l JOIN public.course_modules m ON m.id = l.module_id
      WHERE l.course_id = co.id AND l.free_preview AND NOT l.reward_locked), '[]'::jsonb),
    'lesson', (
      SELECT jsonb_build_object('id', l.id, 'title', l.title, 'video_url', l.video_url, 'body', l.body, 'attachments', l.attachments)
      FROM public.course_lessons l
      WHERE l.id = p_lesson_id AND l.course_id = co.id AND l.free_preview AND NOT l.reward_locked))
  FROM public.courses co
  WHERE co.id = p_course_id AND co.sub_account_id = p_sub_account_id AND co.status = 'published'
    AND EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = p_contact_id AND c.sub_account_id = p_sub_account_id);
$$;
--> statement-breakpoint

-- ── Points rewards ──────────────────────────────────────────────────────────────────────────────────────────────
-- Automatic grants: when a member's points cross a reward's mark (the total was below it before this ledger row and is
-- at or above it now), from the reward's active_from on. Members already past the mark when a reward starts get it only
-- from a retroactive run or by hand. Runs after points_ledger_rollup (trigger order is by name), so the total is current.
CREATE FUNCTION app.point_rewards_on_ledger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_total int;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.community_point_rewards r WHERE r.portal_id = NEW.portal_id AND r.enabled) THEN RETURN NULL; END IF;
  SELECT t.points INTO v_total FROM public.community_points_totals t WHERE t.portal_id = NEW.portal_id AND t.contact_id = NEW.contact_id;
  IF v_total IS NULL THEN RETURN NULL; END IF;
  INSERT INTO public.community_member_rewards (agency_id, sub_account_id, reward_id, contact_id, grant_source)
  SELECT r.agency_id, r.sub_account_id, r.id, NEW.contact_id, 'auto'
  FROM public.community_point_rewards r
  WHERE r.portal_id = NEW.portal_id AND r.enabled AND r.active_from <= now()
    AND r.min_points <= v_total AND r.min_points > v_total - NEW.points
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.point_rewards_on_ledger() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER points_rewards_grant AFTER INSERT ON public.community_points_ledger FOR EACH ROW
  WHEN (NEW.points > 0) EXECUTE FUNCTION app.point_rewards_on_ledger();
--> statement-breakpoint
-- What a reward gives, however it was granted: its badge (automatic unless given by hand), and for 'notify_team' an
-- alert to the people who moderate the community (automatic grants only: the team made the others itself).
CREATE FUNCTION app.member_reward_effects() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; v_name text;
BEGIN
  SELECT * INTO r FROM public.community_point_rewards x WHERE x.id = NEW.reward_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF r.reward_type = 'badge' AND r.badge_id IS NOT NULL THEN
    INSERT INTO public.community_member_badges (agency_id, sub_account_id, badge_id, contact_id, portal_id, automatic, awarded_by)
    VALUES (r.agency_id, r.sub_account_id, r.badge_id, NEW.contact_id, r.portal_id, NEW.grant_source <> 'manual', NEW.granted_by)
    ON CONFLICT DO NOTHING;
  ELSIF r.reward_type = 'notify_team' AND NEW.grant_source = 'auto' THEN
    SELECT coalesce(nullif(trim(concat_ws(' ', c.first_name, c.last_name)), ''), c.email, 'A member') INTO v_name
    FROM public.contacts c WHERE c.id = NEW.contact_id;
    INSERT INTO public.team_notifications (agency_id, sub_account_id, user_id, kind, title, body, link)
    SELECT DISTINCT ON (m.user_id) r.agency_id, r.sub_account_id, m.user_id, 'community_reward',
      left(coalesce(v_name, 'A member') || ' reached ' || r.name, 200),
      left(coalesce(nullif(trim(r.team_message), ''), 'They reached ' || r.min_points || ' points in the community.'), 1000),
      '/s/' || r.sub_account_id || '/learning/rewards?tab=earned'
    FROM public.memberships m
    WHERE m.agency_id = r.agency_id AND m.status = 'active' AND (m.sub_account_id IS NULL OR m.sub_account_id = r.sub_account_id)
      AND app.membership_grants(m.id, 'community.moderate');
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.member_reward_effects() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER member_reward_effects AFTER INSERT ON public.community_member_rewards FOR EACH ROW EXECUTE FUNCTION app.member_reward_effects();
--> statement-breakpoint
-- The member and the reward are of the same portal's account; the team's own profiles never get rewards.
CREATE FUNCTION app.member_reward_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = NEW.contact_id AND c.team_user_id IS NOT NULL AND c.source IS NOT DISTINCT FROM 'team') THEN
    RAISE EXCEPTION 'the team''s own profiles don''t get rewards' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.member_reward_check() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER member_reward_check BEFORE INSERT ON public.community_member_rewards FOR EACH ROW EXECUTE FUNCTION app.member_reward_check();
--> statement-breakpoint
-- The one-time retroactive run, by the team as themselves: every member of the reward's portal already at or past its
-- mark gets it ('retroactive'), once per reward. Returns how many got it now.
CREATE FUNCTION app.point_reward_retroactive(p_reward_id uuid) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; v_n int;
BEGIN
  SELECT * INTO r FROM public.community_point_rewards x WHERE x.id = p_reward_id FOR UPDATE;
  IF NOT FOUND OR NOT app.has_module(r.sub_account_id, 'community')
    OR NOT (app.can_manage_sub_account(r.sub_account_id) OR app.can(r.sub_account_id, 'community.moderate')) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF r.retroactive_granted_at IS NOT NULL THEN RAISE EXCEPTION 'already given to earlier members' USING ERRCODE = '22023'; END IF;
  IF NOT r.enabled THEN RAISE EXCEPTION 'turn the reward on first' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.community_member_rewards (agency_id, sub_account_id, reward_id, contact_id, grant_source, granted_by)
  SELECT r.agency_id, r.sub_account_id, r.id, t.contact_id, 'retroactive', (SELECT auth.uid())
  FROM public.community_points_totals t JOIN public.contacts c ON c.id = t.contact_id
  WHERE t.portal_id = r.portal_id AND t.points >= r.min_points
    AND NOT (c.team_user_id IS NOT NULL AND c.source IS NOT DISTINCT FROM 'team')
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  UPDATE public.community_point_rewards SET retroactive_granted_at = now() WHERE id = r.id;
  RETURN v_n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.point_reward_retroactive(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.point_reward_retroactive(uuid) TO authenticated;
--> statement-breakpoint
-- The member's rewards in the portal in view: every enabled reward (and any they earned), with what it gives and
-- whether they have it, and their points.
CREATE FUNCTION app.student_rewards(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN NULL ELSE jsonb_build_object(
    'points', coalesce((SELECT t.points FROM public.community_points_totals t WHERE t.portal_id = x.portal AND t.contact_id = p_contact_id), 0),
    'rewards', coalesce((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name, 'description', r.description,
        'min_points', r.min_points, 'type', r.reward_type, 'earned_at', mr.granted_at,
        'badge', (SELECT jsonb_build_object('name', b.name, 'icon', b.icon, 'color', b.color, 'image_url', b.image_url)
                  FROM public.community_badges b WHERE b.id = r.badge_id),
        'channel', (SELECT jsonb_build_object('id', ch.id, 'name', ch.name, 'community_id', ch.community_id)
                    FROM public.community_channels ch WHERE ch.id = r.channel_id),
        'lesson', (SELECT jsonb_build_object('id', l.id, 'title', l.title, 'course_id', l.course_id)
                   FROM public.course_lessons l WHERE l.id = r.lesson_id)) ORDER BY r.min_points, r.created_at)
      FROM public.community_point_rewards r
      LEFT JOIN public.community_member_rewards mr ON mr.reward_id = r.id AND mr.contact_id = p_contact_id
      WHERE r.portal_id = x.portal AND (r.enabled OR mr.contact_id IS NOT NULL)), '[]'::jsonb)) END
  FROM (SELECT app.portal_or_first(p_sub_account_id) AS portal) x;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_rewards(uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_rewards(uuid, uuid) TO app_service;
--> statement-breakpoint

-- ── Member journey ──────────────────────────────────────────────────────────────────────────────────────────────
-- With effort-only mode on for the portal, a new step (or a step changed to it) can't track results: is_effort_only
-- must stay true.
CREATE FUNCTION app.journey_effort_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT NEW.is_effort_only AND (TG_OP = 'INSERT' OR OLD.is_effort_only)
    AND EXISTS (SELECT 1 FROM public.community_engagement_settings s WHERE s.portal_id = NEW.portal_id AND s.effort_only_mode) THEN
    RAISE EXCEPTION 'effort-only mode is on: journey steps can only track effort' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.journey_effort_check() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER journey_effort_check BEFORE INSERT OR UPDATE OF is_effort_only, portal_id ON public.community_journey_steps
  FOR EACH ROW EXECUTE FUNCTION app.journey_effort_check();
--> statement-breakpoint
-- Records the automatic steps a member now meets (enabled, their tier if one is needed, and not a results step while
-- effort-only mode is on). Met steps stay met. Returns how many were recorded.
CREATE FUNCTION app.journey_record_auto(p_portal uuid, p_contact uuid) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_n int; v_effort boolean;
BEGIN
  IF p_portal IS NULL OR p_contact IS NULL THEN RETURN 0; END IF;
  v_effort := coalesce((SELECT s.effort_only_mode FROM public.community_engagement_settings s WHERE s.portal_id = p_portal), false);
  INSERT INTO public.community_member_journey_progress (agency_id, sub_account_id, step_id, contact_id, completed_source)
  SELECT st.agency_id, st.sub_account_id, st.id, p_contact, 'auto'
  FROM public.community_journey_steps st
  WHERE st.portal_id = p_portal AND st.enabled AND st.completion_type = 'auto' AND st.rule_kind IS NOT NULL
    AND (NOT v_effort OR st.is_effort_only)
    AND NOT EXISTS (SELECT 1 FROM public.community_member_journey_progress pr WHERE pr.step_id = st.id AND pr.contact_id = p_contact)
    AND (st.required_tier_id IS NULL OR app.holds_tier(p_portal, p_contact, st.required_tier_id))
    AND app.level_requirement_met(p_portal, p_contact, st.rule_kind, st.rule_config)
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.journey_record_auto(uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
-- The team's "check automatic steps": for one member, or every member of the portal (up to 5,000). As the person: needs
-- Community on the portal's account. Returns how many steps were recorded.
CREATE FUNCTION app.journey_sync(p_portal uuid, p_contact uuid DEFAULT NULL) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_sub uuid; v_n int := 0; c record;
BEGIN
  SELECT po.sub_account_id INTO v_sub FROM public.portals po WHERE po.id = p_portal;
  IF v_sub IS NULL OR NOT app.has_module(v_sub, 'community') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.community_journey_steps st WHERE st.portal_id = p_portal AND st.enabled AND st.completion_type = 'auto') THEN
    RETURN 0;
  END IF;
  IF p_contact IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.contacts ct WHERE ct.id = p_contact AND ct.sub_account_id = v_sub) THEN RETURN 0; END IF;
    RETURN app.journey_record_auto(p_portal, p_contact);
  END IF;
  FOR c IN SELECT pp.contact_id FROM app.portal_people_of(v_sub, p_portal) pp WHERE NOT pp.team LIMIT 5000 LOOP
    v_n := v_n + app.journey_record_auto(p_portal, c.contact_id);
  END LOOP;
  RETURN v_n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.journey_sync(uuid, uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.journey_sync(uuid, uuid) TO authenticated;
--> statement-breakpoint
-- The member's journey in the portal in view (their newly met automatic steps recorded first): the enabled steps in
-- order, each with whether it's done and who ticked it ('self' or the team). Steps for a tier the member doesn't hold,
-- and results steps while effort-only mode is on, aren't shown.
CREATE FUNCTION app.student_journey(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_portal uuid := app.portal_or_first(p_sub_account_id); v_effort boolean;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN NULL; END IF;
  PERFORM app.journey_record_auto(v_portal, p_contact_id);
  v_effort := coalesce((SELECT s.effort_only_mode FROM public.community_engagement_settings s WHERE s.portal_id = v_portal), false);
  RETURN jsonb_build_object(
    'effort_only', v_effort,
    'steps', coalesce((SELECT jsonb_agg(jsonb_build_object('id', st.id, 'phase', st.phase_name, 'title', st.title, 'description', st.description,
        'completion', st.completion_type, 'rule_kind', st.rule_kind,
        'tier', (SELECT jsonb_build_object('id', t.id, 'name', t.name) FROM public.community_tiers t WHERE t.id = st.required_tier_id),
        'completed_at', pr.completed_at, 'note', pr.note,
        'ticked_by', CASE WHEN pr.completed_source = 'manual' THEN CASE WHEN pr.completed_by IS NULL THEN 'self' ELSE 'team' END END)
        ORDER BY st.position, st.created_at)
      FROM public.community_journey_steps st
      LEFT JOIN public.community_member_journey_progress pr ON pr.step_id = st.id AND pr.contact_id = p_contact_id
      WHERE st.portal_id = v_portal AND st.sub_account_id = p_sub_account_id AND st.enabled AND (NOT v_effort OR st.is_effort_only)
        AND (st.required_tier_id IS NULL OR app.holds_tier(v_portal, p_contact_id, st.required_tier_id))), '[]'::jsonb));
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_journey(uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_journey(uuid, uuid) TO app_service;
--> statement-breakpoint
-- A member ticks (or unticks) one of their own manual steps. Only steps they can see; a step the team ticked stays.
CREATE FUNCTION app.student_journey_tick(p_sub_account_id uuid, p_contact_id uuid, p_step_id uuid, p_done boolean) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE st record; v_portal uuid := app.portal_or_first(p_sub_account_id); v_n int;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN false; END IF;
  SELECT * INTO st FROM public.community_journey_steps s
  WHERE s.id = p_step_id AND s.sub_account_id = p_sub_account_id AND s.portal_id = v_portal AND s.enabled AND s.completion_type = 'manual'
    AND (s.is_effort_only OR NOT coalesce((SELECT e.effort_only_mode FROM public.community_engagement_settings e WHERE e.portal_id = v_portal), false))
    AND (s.required_tier_id IS NULL OR app.holds_tier(v_portal, p_contact_id, s.required_tier_id));
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_done THEN
    INSERT INTO public.community_member_journey_progress (agency_id, sub_account_id, step_id, contact_id, completed_source)
    VALUES (st.agency_id, st.sub_account_id, st.id, p_contact_id, 'manual') ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.community_member_journey_progress
    WHERE step_id = st.id AND contact_id = p_contact_id AND completed_source = 'manual' AND completed_by IS NULL;
  END IF;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n > 0;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_journey_tick(uuid, uuid, uuid, boolean) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_journey_tick(uuid, uuid, uuid, boolean) TO app_service;
--> statement-breakpoint
-- Whether the portal in view has a journey or points rewards to show the member, for its navigation links.
CREATE FUNCTION app.student_growth_nav(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN NULL ELSE jsonb_build_object(
    'journey', EXISTS (SELECT 1 FROM public.community_journey_steps st WHERE st.portal_id = x.portal AND st.sub_account_id = p_sub_account_id AND st.enabled),
    'rewards', EXISTS (SELECT 1 FROM public.community_point_rewards r WHERE r.portal_id = x.portal AND r.sub_account_id = p_sub_account_id AND r.enabled)) END
  FROM (SELECT app.portal_or_first(p_sub_account_id) AS portal) x;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.student_growth_nav(uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_growth_nav(uuid, uuid) TO app_service;
