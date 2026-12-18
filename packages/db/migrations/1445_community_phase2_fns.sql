-- Community Phase 2 portal functions (docs/COMMUNITY.md "Rich posts", "Reactions", "Tags", "Reports and hiding",
-- "Saved posts", "Search"). Members have no Supabase session: the app calls these with app_service only after the
-- signed student session, and every one checks membership (app.community_is_member) and the viewer's role itself.
-- Content a moderator hid is left out for everyone but the community's moderators; locked and hidden groups never
-- show, because community_is_member is false there. Replaced functions keep their signatures and grants.

-- ── Reaction totals for a post or a comment ─────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION app.community_reaction_summary(p_post_id uuid, p_comment_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH r AS (
    SELECT emoji, contact_id FROM public.community_reactions
    WHERE (p_post_id IS NOT NULL AND post_id = p_post_id) OR (p_comment_id IS NOT NULL AND comment_id = p_comment_id)
  ), c AS (SELECT emoji, count(*)::int AS n FROM r GROUP BY emoji)
  SELECT jsonb_build_object(
    'total', (SELECT count(*)::int FROM r),
    'counts', coalesce((SELECT jsonb_object_agg(emoji, n) FROM c), '{}'::jsonb),
    'top', coalesce((SELECT jsonb_agg(emoji ORDER BY n DESC, emoji) FROM (SELECT emoji, n FROM c ORDER BY n DESC, emoji LIMIT 3) t), '[]'::jsonb),
    'mine', (SELECT emoji FROM r WHERE contact_id = p_contact_id LIMIT 1));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_reaction_summary(uuid, uuid, uuid) FROM public;
--> statement-breakpoint

-- ── What a post carries besides its text, for the viewer ────────────────────────────────────────────────────────
-- Files and voice notes come without their storage path: the portal opens them through app.student_post_file.
CREATE OR REPLACE FUNCTION app.community_post_extras(p_post_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'media', coalesce((SELECT jsonb_agg(jsonb_build_object('id', m.id, 'kind', m.kind, 'url', CASE WHEN m.kind = 'image' THEN m.url END,
        'name', m.name, 'size', m.size_bytes, 'mime', m.mime, 'width', m.width, 'height', m.height) ORDER BY CASE m.kind WHEN 'image' THEN 0 WHEN 'file' THEN 1 ELSE 2 END, m.position, m.created_at)
      FROM public.community_post_media m WHERE m.post_id = p_post_id), '[]'::jsonb),
    'link', (SELECT jsonb_build_object('url', l.url, 'title', l.title, 'description', l.description, 'image_url', l.image_url, 'site_name', l.site_name)
      FROM public.community_post_links l WHERE l.post_id = p_post_id),
    'tags', coalesce((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'slug', t.slug, 'color', t.color) ORDER BY t.position, t.name)
      FROM public.community_post_tags pt JOIN public.community_tags t ON t.id = pt.tag_id WHERE pt.post_id = p_post_id), '[]'::jsonb),
    'reactions', app.community_reaction_summary(p_post_id, NULL, p_contact_id),
    'saved', EXISTS (SELECT 1 FROM public.community_saved_posts s WHERE s.post_id = p_post_id AND s.contact_id = p_contact_id),
    'views', coalesce((SELECT v.view_count FROM public.community_post_stats v WHERE v.post_id = p_post_id), 0),
    'hidden', EXISTS (SELECT 1 FROM public.community_moderation_hides h WHERE h.post_id = p_post_id));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_post_extras(uuid, uuid) FROM public;
--> statement-breakpoint
-- A post as a card (feed, Saved, a member's posts, search): the 1156 fields plus the extras above.
CREATE OR REPLACE FUNCTION app.community_post_card(p_post_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', p.id, 'community_id', p.community_id, 'channel_id', p.channel_id, 'title', p.title, 'body', p.body,
      'image_url', p.image_url, 'pinned', p.pinned, 'comment_count', p.comment_count, 'like_count', p.like_count,
      'created_at', p.created_at, 'edited_at', p.edited_at, 'has_poll', p.poll_options IS NOT NULL,
      'liked', EXISTS (SELECT 1 FROM public.community_likes l WHERE l.post_id = p.id AND l.contact_id = p_contact_id),
      'mine', coalesce(p.author_contact_id = p_contact_id, false),
      'author', app.community_author(p.author_contact_id, p.author_user_id))
    || app.community_post_extras(p.id, p_contact_id)
  FROM public.community_posts p WHERE p.id = p_post_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_post_card(uuid, uuid) FROM public;
--> statement-breakpoint
-- Whether the viewer can see a post: a member of its community, and it isn't hidden by a moderator (unless they moderate it).
CREATE OR REPLACE FUNCTION app.community_post_visible(p_sub_account_id uuid, p_contact_id uuid, p_post_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.community_posts p
    WHERE p.id = p_post_id AND p.sub_account_id = p_sub_account_id AND app.community_is_member(p_sub_account_id, p_contact_id, p.community_id)
      AND (NOT EXISTS (SELECT 1 FROM public.community_moderation_hides h WHERE h.post_id = p.id)
        OR app.community_moderator_role(p_sub_account_id, p_contact_id, p.community_id) IS NOT NULL));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_post_visible(uuid, uuid, uuid) FROM public;
--> statement-breakpoint

-- ── The feed, with filters (tag, post type, saved) ──────────────────────────────────────────────────────────────
-- p_filters: {"tag": "<slug>", "type": "text" | "image" | "video" | "poll" | "file", "saved": true}. Posts a member
-- hid from their feed and posts a moderator hid (for non-moderators) are left out.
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
  ), ranked AS (
    SELECT p.id, p.created_at, k.active_at, row_number() OVER (ORDER BY k.pin DESC NULLS LAST, k.likes DESC NULLS LAST, k.comments DESC NULLS LAST,
      k.active_at DESC NULLS LAST, p.created_at DESC, p.id DESC) AS n
    FROM o, public.community_posts p
    CROSS JOIN LATERAL (SELECT CASE WHEN o.sort <> 'top' THEN p.pinned END AS pin,
      CASE WHEN o.sort = 'top' THEN p.like_count END AS likes,
      CASE WHEN o.sort = 'top' THEN p.comment_count END AS comments,
      CASE WHEN o.sort = 'active' THEN greatest(p.created_at, (SELECT max(c.created_at) FROM public.community_comments c WHERE c.post_id = p.id)) END AS active_at) k
    WHERE p.community_id = p_community_id AND (p_channel_id IS NULL OR p.channel_id = p_channel_id)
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
        'can_post', NOT team_only AND coalesce(app.channel_can_post(p_sub_account_id, p_contact_id, id), false)) ORDER BY position, created_at)
      FROM public.community_channels WHERE community_id = p_community_id), '[]'::jsonb),
    'pinned_post', (SELECT jsonb_build_object('id', p.id, 'channel_id', p.channel_id, 'title', p.title, 'body', left(p.body, 600), 'image_url', p.image_url,
        'created_at', p.created_at, 'author', app.community_author(p.author_contact_id, p.author_user_id))
      FROM public.community_channels ch JOIN public.community_posts p ON p.id = ch.pinned_post_id
      WHERE ch.id = p_channel_id AND ch.community_id = p_community_id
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
REVOKE ALL ON FUNCTION app.community_feed_page_v2(uuid, uuid, uuid, uuid, text, integer, integer, jsonb) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.community_feed_page_v2(uuid, uuid, uuid, uuid, text, integer, integer, jsonb) TO app_service;
--> statement-breakpoint
-- 1442's feed: the same page without filters (older callers keep working, and get the new fields too).
CREATE OR REPLACE FUNCTION app.community_feed_page(p_sub_account_id uuid, p_contact_id uuid, p_community_id uuid, p_channel_id uuid, p_sort text, p_offset integer, p_limit integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.community_feed_page_v2(p_sub_account_id, p_contact_id, p_community_id, p_channel_id, p_sort, p_offset, p_limit, '{}'::jsonb);
$$;
--> statement-breakpoint

-- ── One post with its comments ───────────────────────────────────────────────────────────────────────────────────
-- 1154's fields, plus the extras, reactions on the post and on each comment, and moderation. Hidden content is left
-- out for non-moderators (the post itself answers NULL, so its page is a 404).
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
    AND (m.is_mod OR NOT EXISTS (SELECT 1 FROM public.community_moderation_hides h WHERE h.post_id = p.id));
$$;
--> statement-breakpoint

-- ── Polls: several answers, and a closing date ──────────────────────────────────────────────────────────────────
-- 0421's fields ('mine' stays the single answer, or the first of several) plus multiple, closes_at and mine_list.
CREATE OR REPLACE FUNCTION app.community_polls(p_sub_account_id uuid, p_contact_id uuid, p_post_ids uuid[]) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'post_id', p.id,
    'options', to_jsonb(p.poll_options),
    'multiple', coalesce(s.multiple, false),
    'closes_at', s.closes_at,
    'counts', (SELECT jsonb_agg(CASE WHEN coalesce(s.multiple, false)
                 THEN (SELECT count(*) FROM public.community_poll_choices v WHERE v.post_id = p.id AND v.choice = i - 1)
                 ELSE (SELECT count(*) FROM public.community_poll_votes v WHERE v.post_id = p.id AND v.choice = i - 1) END ORDER BY i)
               FROM generate_series(1, cardinality(p.poll_options)) i),
    'total', CASE WHEN coalesce(s.multiple, false)
               THEN (SELECT count(DISTINCT v.contact_id) FROM public.community_poll_choices v WHERE v.post_id = p.id)
               ELSE (SELECT count(*) FROM public.community_poll_votes v WHERE v.post_id = p.id) END,
    'mine', CASE WHEN coalesce(s.multiple, false)
               THEN (SELECT min(v.choice)::int FROM public.community_poll_choices v WHERE v.post_id = p.id AND v.contact_id = p_contact_id)
               ELSE (SELECT v.choice FROM public.community_poll_votes v WHERE v.post_id = p.id AND v.contact_id = p_contact_id) END,
    'mine_list', CASE WHEN coalesce(s.multiple, false)
               THEN coalesce((SELECT jsonb_agg(v.choice ORDER BY v.choice) FROM public.community_poll_choices v WHERE v.post_id = p.id AND v.contact_id = p_contact_id), '[]'::jsonb)
               ELSE coalesce((SELECT jsonb_agg(v.choice) FROM public.community_poll_votes v WHERE v.post_id = p.id AND v.contact_id = p_contact_id), '[]'::jsonb) END,
    'closed', p.poll_closed_at IS NOT NULL OR coalesce(s.closes_at <= now(), false)
  )), '[]'::jsonb)
  FROM public.community_posts p
  LEFT JOIN public.community_poll_settings s ON s.post_id = p.id
  WHERE p.sub_account_id = p_sub_account_id AND p.id = ANY (p_post_ids[1:100]) AND p.poll_options IS NOT NULL
    AND app.community_is_member(p_sub_account_id, p_contact_id, p.community_id);
$$;
--> statement-breakpoint
-- 0421's vote; on a multiple-choice poll a choice is ticked or unticked, and NULL takes every answer back.
CREATE OR REPLACE FUNCTION app.community_poll_vote(p_sub_account_id uuid, p_contact_id uuid, p_post_id uuid, p_choice integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p record; s record;
BEGIN
  SELECT * INTO p FROM public.community_posts WHERE id = p_post_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND OR p.poll_options IS NULL OR NOT app.community_is_member(p_sub_account_id, p_contact_id, p.community_id) THEN RETURN NULL; END IF;
  SELECT * INTO s FROM public.community_poll_settings WHERE post_id = p.id;
  IF p.poll_closed_at IS NOT NULL OR coalesce(s.closes_at <= now(), false) THEN RAISE EXCEPTION 'this poll is closed' USING ERRCODE = '55000'; END IF;
  IF p_choice IS NOT NULL AND (p_choice < 0 OR p_choice >= cardinality(p.poll_options)) THEN RAISE EXCEPTION 'pick one of the answers' USING ERRCODE = '22023'; END IF;
  IF coalesce(s.multiple, false) THEN
    IF p_choice IS NULL THEN
      DELETE FROM public.community_poll_choices WHERE post_id = p.id AND contact_id = p_contact_id;
    ELSE
      DELETE FROM public.community_poll_choices WHERE post_id = p.id AND contact_id = p_contact_id AND choice = p_choice;
      IF NOT FOUND THEN
        INSERT INTO public.community_poll_choices (agency_id, sub_account_id, post_id, contact_id, choice)
        VALUES (p.agency_id, p.sub_account_id, p.id, p_contact_id, p_choice);
      END IF;
    END IF;
    RETURN true;
  END IF;
  IF p_choice IS NULL THEN
    DELETE FROM public.community_poll_votes WHERE post_id = p.id AND contact_id = p_contact_id;
    RETURN true;
  END IF;
  INSERT INTO public.community_poll_votes (agency_id, sub_account_id, post_id, contact_id, choice)
  VALUES (p.agency_id, p.sub_account_id, p.id, p_contact_id, p_choice)
  ON CONFLICT (post_id, contact_id) DO UPDATE SET choice = EXCLUDED.choice;
  RETURN true;
END; $$;
--> statement-breakpoint

-- ── Rich posts from members ──────────────────────────────────────────────────────────────────────────────────────
-- p_extras: {"images": [{"url", "width", "height"}], "files": [{"path", "name", "size", "mime"}], "audio": {...},
-- "link": {"url", "title", "description", "image_url", "site_name"}, "poll": {"options": [...], "multiple", "closes_at"},
-- "tag_ids": [...]}. Images must be this member's uploads in the account's community folder, files and voice notes
-- their own paths in the community-files bucket (the server stored them after checking each one's bytes).
CREATE OR REPLACE FUNCTION app.community_extras_check(p_sub_account_id uuid, p_contact_id uuid, p_community_id uuid, p_extras jsonb) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e jsonb := coalesce(p_extras, '{}'::jsonb); x jsonb; v_prefix text := p_sub_account_id::text || '/' || p_contact_id::text || '/';
BEGIN
  IF jsonb_typeof(e) <> 'object' THEN RAISE EXCEPTION 'check the post' USING ERRCODE = '22023'; END IF;
  IF jsonb_typeof(coalesce(e -> 'images', '[]')) <> 'array' OR jsonb_array_length(coalesce(e -> 'images', '[]')) > 10 THEN
    RAISE EXCEPTION 'a post can have up to 10 images' USING ERRCODE = '22023';
  END IF;
  FOR x IN SELECT * FROM jsonb_array_elements(coalesce(e -> 'images', '[]')) LOOP
    IF position(('/storage/v1/object/public/media/' || p_sub_account_id::text || '/community/' || p_contact_id::text || '/') IN coalesce(x ->> 'url', '')) = 0
       OR (x ->> 'url') !~ '^https://[^[:space:]"<>]+$' THEN
      RAISE EXCEPTION 'image not allowed' USING ERRCODE = '22023';
    END IF;
  END LOOP;
  IF jsonb_typeof(coalesce(e -> 'files', '[]')) <> 'array' OR jsonb_array_length(coalesce(e -> 'files', '[]')) > 5 THEN
    RAISE EXCEPTION 'a post can have up to 5 files' USING ERRCODE = '22023';
  END IF;
  FOR x IN SELECT * FROM jsonb_array_elements(coalesce(e -> 'files', '[]') || CASE WHEN jsonb_typeof(e -> 'audio') = 'object' THEN jsonb_build_array(e -> 'audio') ELSE '[]'::jsonb END) LOOP
    IF left(coalesce(x ->> 'path', ''), length(v_prefix)) <> v_prefix
       OR (x ->> 'path') !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\.[a-z0-9]{1,5}$'
       OR char_length(coalesce(x ->> 'name', '')) NOT BETWEEN 1 AND 200
       OR coalesce((x ->> 'size')::bigint, 0) NOT BETWEEN 1 AND 26214400 THEN
      RAISE EXCEPTION 'file not allowed' USING ERRCODE = '22023';
    END IF;
  END LOOP;
  IF jsonb_typeof(coalesce(e -> 'tag_ids', '[]')) <> 'array' OR jsonb_array_length(coalesce(e -> 'tag_ids', '[]')) > 3 THEN
    RAISE EXCEPTION 'a post can have up to 3 tags' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements_text(coalesce(e -> 'tag_ids', '[]')) t(id)
             WHERE NOT EXISTS (SELECT 1 FROM public.community_tags tg JOIN public.communities c ON c.portal_id = tg.portal_id
                               WHERE tg.id::text = t.id AND c.id = p_community_id)) THEN
    RAISE EXCEPTION 'that tag belongs to another portal' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(e -> 'link') = 'object' AND coalesce(e -> 'link' ->> 'url', '') !~ '^https?://[^[:space:]"<>]+$' THEN
    RAISE EXCEPTION 'check the link' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(e -> 'poll') = 'object' THEN
    IF jsonb_typeof(e -> 'poll' -> 'options') <> 'array' OR jsonb_array_length(e -> 'poll' -> 'options') NOT BETWEEN 2 AND 6 THEN
      RAISE EXCEPTION 'a poll needs 2 to 6 answers' USING ERRCODE = '22023';
    END IF;
    IF nullif(e -> 'poll' ->> 'closes_at', '') IS NOT NULL AND (e -> 'poll' ->> 'closes_at')::timestamptz <= now() THEN
      RAISE EXCEPTION 'pick a closing time in the future' USING ERRCODE = '22023';
    END IF;
  END IF;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_extras_check(uuid, uuid, uuid, jsonb) FROM public;
--> statement-breakpoint
-- Writes a new post's extras (after app.community_extras_check, or the team's own checks). Internal only.
CREATE OR REPLACE FUNCTION app.community_apply_extras(p_post_id uuid, p_extras jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p record; e jsonb := coalesce(p_extras, '{}'::jsonb); x jsonb; i int := 0;
BEGIN
  SELECT * INTO p FROM public.community_posts WHERE id = p_post_id;
  IF NOT FOUND THEN RETURN; END IF;
  FOR x IN SELECT * FROM jsonb_array_elements(coalesce(e -> 'images', '[]')) LOOP
    INSERT INTO public.community_post_media (agency_id, sub_account_id, post_id, kind, url, width, height, position)
    VALUES (p.agency_id, p.sub_account_id, p.id, 'image', x ->> 'url', nullif(x ->> 'width', '')::int, nullif(x ->> 'height', '')::int, i);
    i := i + 1;
  END LOOP;
  i := 0;
  FOR x IN SELECT * FROM jsonb_array_elements(coalesce(e -> 'files', '[]')) LOOP
    INSERT INTO public.community_post_media (agency_id, sub_account_id, post_id, kind, url, name, size_bytes, mime, position)
    VALUES (p.agency_id, p.sub_account_id, p.id, 'file', x ->> 'path', left(x ->> 'name', 200), (x ->> 'size')::int, left(x ->> 'mime', 120), i);
    i := i + 1;
  END LOOP;
  IF jsonb_typeof(e -> 'audio') = 'object' THEN
    INSERT INTO public.community_post_media (agency_id, sub_account_id, post_id, kind, url, name, size_bytes, mime, position)
    VALUES (p.agency_id, p.sub_account_id, p.id, 'audio', e -> 'audio' ->> 'path', left(coalesce(e -> 'audio' ->> 'name', 'Voice note'), 200),
      (e -> 'audio' ->> 'size')::int, left(e -> 'audio' ->> 'mime', 120), 0);
  END IF;
  IF jsonb_typeof(e -> 'link') = 'object' THEN
    INSERT INTO public.community_post_links (post_id, agency_id, sub_account_id, url, title, description, image_url, site_name)
    VALUES (p.id, p.agency_id, p.sub_account_id, left(e -> 'link' ->> 'url', 2000), left(nullif(btrim(e -> 'link' ->> 'title'), ''), 300),
      left(nullif(btrim(e -> 'link' ->> 'description'), ''), 600),
      CASE WHEN (e -> 'link' ->> 'image_url') ~ '^https://[^[:space:]"<>]+$' AND length(e -> 'link' ->> 'image_url') <= 1000 THEN e -> 'link' ->> 'image_url' END,
      left(nullif(btrim(e -> 'link' ->> 'site_name'), ''), 100))
    ON CONFLICT (post_id) DO NOTHING;
  END IF;
  INSERT INTO public.community_post_tags (agency_id, sub_account_id, post_id, tag_id)
  SELECT p.agency_id, p.sub_account_id, p.id, t.id::uuid FROM (SELECT DISTINCT id FROM jsonb_array_elements_text(coalesce(e -> 'tag_ids', '[]')) t(id)) t
  ON CONFLICT DO NOTHING;
  IF jsonb_typeof(e -> 'poll') = 'object' AND p.poll_options IS NOT NULL THEN
    INSERT INTO public.community_poll_settings (post_id, agency_id, sub_account_id, multiple, closes_at)
    VALUES (p.id, p.agency_id, p.sub_account_id, coalesce((e -> 'poll' ->> 'multiple')::boolean, false), nullif(e -> 'poll' ->> 'closes_at', '')::timestamptz)
    ON CONFLICT (post_id) DO NOTHING;
  END IF;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_apply_extras(uuid, jsonb) FROM public;
--> statement-breakpoint
-- Whether a post or comment's text has one of the portal's blocked words (then it waits for approval).
CREATE OR REPLACE FUNCTION app.community_has_blocked_word(p_community_id uuid, p_text text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.community_feed_settings s JOIN public.communities c ON c.portal_id = s.portal_id,
    unnest(s.blocked_words) w
    WHERE c.id = p_community_id AND char_length(btrim(w)) > 0 AND position(lower(btrim(w)) IN lower(coalesce(p_text, ''))) > 0);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_has_blocked_word(uuid, text) FROM public;
--> statement-breakpoint
-- A member's post with images, files, a voice note, a link card, a poll and tags. Like 0938's community_submit_post:
-- posts in a community that checks posts first (or with a blocked word, from anyone but a moderator) wait for approval.
CREATE OR REPLACE FUNCTION app.community_submit_rich_post(p_sub_account_id uuid, p_contact_id uuid, p_channel_id uuid, p_title text, p_body text, p_extras jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE ch record; v_id uuid; v_approval boolean; v_mod boolean; v_held boolean; e jsonb := coalesce(p_extras, '{}'::jsonb);
  v_first text; v_poll text[];
BEGIN
  SELECT * INTO ch FROM public.community_channels WHERE id = p_channel_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND OR ch.team_only OR NOT app.community_is_member(p_sub_account_id, p_contact_id, ch.community_id) THEN RETURN NULL; END IF;
  PERFORM app.community_extras_check(p_sub_account_id, p_contact_id, ch.community_id, e);
  v_first := e -> 'images' -> 0 ->> 'url';
  IF jsonb_typeof(e -> 'poll') = 'object' THEN
    IF NOT app.member_polls_on(ch.community_id) THEN RAISE EXCEPTION 'polls are turned off here' USING ERRCODE = '22023'; END IF;
    v_poll := ARRAY(SELECT left(btrim(o), 80) FROM jsonb_array_elements_text(e -> 'poll' -> 'options') o);
  END IF;
  IF length(trim(coalesce(p_body, ''))) = 0 AND v_first IS NULL AND v_poll IS NULL
     AND jsonb_array_length(coalesce(e -> 'files', '[]')) = 0 AND jsonb_typeof(e -> 'audio') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'empty post' USING ERRCODE = '22023';
  END IF;
  v_mod := app.community_moderator_role(p_sub_account_id, p_contact_id, ch.community_id) IS NOT NULL;
  SELECT post_approval INTO v_approval FROM public.communities WHERE id = ch.community_id;
  v_held := NOT v_mod AND app.community_has_blocked_word(ch.community_id, concat_ws(' ', p_title, p_body, array_to_string(v_poll, ' ')));
  IF (v_approval AND NOT v_mod) OR v_held THEN
    IF (SELECT count(*) FROM public.community_pending_posts WHERE community_id = ch.community_id AND author_contact_id = p_contact_id) >= 20 THEN
      RAISE EXCEPTION 'too many waiting' USING ERRCODE = '54000';
    END IF;
    INSERT INTO public.community_pending_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, title, body, image_url)
    VALUES (ch.agency_id, ch.sub_account_id, ch.community_id, ch.id, p_contact_id, left(nullif(trim(p_title), ''), 200), left(coalesce(p_body, ''), 10000), v_first)
    RETURNING id INTO v_id;
    INSERT INTO public.community_pending_post_extras (pending_id, agency_id, sub_account_id, extras) VALUES (v_id, ch.agency_id, ch.sub_account_id, e);
    RETURN jsonb_build_object('id', v_id, 'pending', true, 'held', v_held AND NOT v_approval);
  END IF;
  INSERT INTO public.community_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, title, body, image_url, poll_options)
  VALUES (ch.agency_id, ch.sub_account_id, ch.community_id, ch.id, p_contact_id, left(nullif(trim(p_title), ''), 200), left(coalesce(p_body, ''), 10000), v_first, v_poll)
  RETURNING id INTO v_id;
  PERFORM app.community_apply_extras(v_id, e);
  RETURN jsonb_build_object('id', v_id, 'pending', false);
END; $$;
--> statement-breakpoint
-- 0605 / 0938: approving a waiting post also brings its extras (images, files, link card, poll and tags).
CREATE OR REPLACE FUNCTION app.community_approve_post(p_sub_account_id uuid, p_id uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.community_pending_posts; v_id uuid; v_extras jsonb;
BEGIN
  IF NOT (app.has_module(p_sub_account_id, 'community')
    AND (app.can_manage_sub_account(p_sub_account_id) OR app.can(p_sub_account_id, 'community.moderate'))) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT extras INTO v_extras FROM public.community_pending_post_extras WHERE pending_id = p_id AND sub_account_id = p_sub_account_id;
  DELETE FROM public.community_pending_posts WHERE id = p_id AND sub_account_id = p_sub_account_id RETURNING * INTO r;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF NOT app.community_is_member(p_sub_account_id, r.author_contact_id, r.community_id)
    OR EXISTS (SELECT 1 FROM public.community_channels WHERE id = r.channel_id AND team_only) THEN
    RAISE EXCEPTION 'author can no longer post here' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.community_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, title, body, image_url, poll_options)
  VALUES (r.agency_id, r.sub_account_id, r.community_id, r.channel_id, r.author_contact_id, r.title, r.body, r.image_url,
    CASE WHEN jsonb_typeof(v_extras -> 'poll') = 'object' THEN ARRAY(SELECT left(btrim(o), 80) FROM jsonb_array_elements_text(v_extras -> 'poll' -> 'options') o) END)
  RETURNING id INTO v_id;
  IF v_extras IS NOT NULL THEN PERFORM app.community_apply_extras(v_id, v_extras); END IF;
  RETURN v_id;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.student_mod_decide_post(p_sub_account_id uuid, p_contact_id uuid, p_pending_id uuid, p_approve boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.community_pending_posts; v_id uuid; v_extras jsonb;
BEGIN
  SELECT * INTO r FROM public.community_pending_posts WHERE id = p_pending_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND OR app.community_moderator_role(p_sub_account_id, p_contact_id, r.community_id) IS NULL THEN RETURN NULL; END IF;
  SELECT extras INTO v_extras FROM public.community_pending_post_extras WHERE pending_id = p_pending_id;
  DELETE FROM public.community_pending_posts WHERE id = p_pending_id;
  IF NOT p_approve THEN
    RETURN jsonb_build_object('ok', true, 'image_url', coalesce(r.image_url, ''),
      'images', coalesce((SELECT jsonb_agg(x ->> 'url') FROM jsonb_array_elements(coalesce(v_extras -> 'images', '[]')) x), '[]'::jsonb),
      'files', coalesce((SELECT jsonb_agg(x ->> 'path') FROM jsonb_array_elements(coalesce(v_extras -> 'files', '[]')
        || CASE WHEN jsonb_typeof(v_extras -> 'audio') = 'object' THEN jsonb_build_array(v_extras -> 'audio') ELSE '[]'::jsonb END) x), '[]'::jsonb));
  END IF;
  IF NOT app.community_is_member(p_sub_account_id, r.author_contact_id, r.community_id)
    OR EXISTS (SELECT 1 FROM public.community_channels WHERE id = r.channel_id AND team_only) THEN
    RAISE EXCEPTION 'author can no longer post here' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.community_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, title, body, image_url, poll_options)
  VALUES (r.agency_id, r.sub_account_id, r.community_id, r.channel_id, r.author_contact_id, r.title, r.body, r.image_url,
    CASE WHEN jsonb_typeof(v_extras -> 'poll') = 'object' THEN ARRAY(SELECT left(btrim(o), 80) FROM jsonb_array_elements_text(v_extras -> 'poll' -> 'options') o) END)
  RETURNING id INTO v_id;
  IF v_extras IS NOT NULL THEN PERFORM app.community_apply_extras(v_id, v_extras); END IF;
  RETURN jsonb_build_object('ok', true, 'post_id', v_id);
END; $$;
--> statement-breakpoint
-- The stored files of a member's own waiting post (to remove them when they delete it, or a moderator turns it down).
CREATE OR REPLACE FUNCTION app.student_pending_files(p_sub_account_id uuid, p_contact_id uuid, p_pending_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'images', coalesce((SELECT jsonb_agg(x ->> 'url') FROM jsonb_array_elements(coalesce(e.extras -> 'images', '[]')) x), '[]'::jsonb),
    'files', coalesce((SELECT jsonb_agg(x ->> 'path') FROM jsonb_array_elements(coalesce(e.extras -> 'files', '[]')
      || CASE WHEN jsonb_typeof(e.extras -> 'audio') = 'object' THEN jsonb_build_array(e.extras -> 'audio') ELSE '[]'::jsonb END) x), '[]'::jsonb))
  FROM public.community_pending_posts q JOIN public.community_pending_post_extras e ON e.pending_id = q.id
  WHERE q.id = p_pending_id AND q.sub_account_id = p_sub_account_id
    AND (q.author_contact_id = p_contact_id OR app.community_moderator_role(p_sub_account_id, p_contact_id, q.community_id) IS NOT NULL);
$$;
--> statement-breakpoint
-- The stored images and files of a post the viewer may delete (its author, or a moderator of its community).
CREATE OR REPLACE FUNCTION app.student_post_files(p_sub_account_id uuid, p_contact_id uuid, p_post_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'images', coalesce((SELECT jsonb_agg(m.url) FROM public.community_post_media m WHERE m.post_id = p.id AND m.kind = 'image'), '[]'::jsonb),
    'files', coalesce((SELECT jsonb_agg(m.url) FROM public.community_post_media m WHERE m.post_id = p.id AND m.kind <> 'image'), '[]'::jsonb))
  FROM public.community_posts p
  WHERE p.id = p_post_id AND p.sub_account_id = p_sub_account_id
    AND (p.author_contact_id = p_contact_id OR app.community_moderator_role(p_sub_account_id, p_contact_id, p.community_id) IS NOT NULL);
$$;
--> statement-breakpoint
-- One file or voice note of a post the viewer can open: its storage path, name and type, for a 10-minute signed link.
CREATE OR REPLACE FUNCTION app.student_post_file(p_sub_account_id uuid, p_contact_id uuid, p_media_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('path', m.url, 'name', m.name, 'mime', m.mime, 'kind', m.kind)
  FROM public.community_post_media m
  WHERE m.id = p_media_id AND m.sub_account_id = p_sub_account_id AND m.kind <> 'image'
    AND app.community_post_visible(p_sub_account_id, p_contact_id, m.post_id);
$$;
--> statement-breakpoint

-- ── Reactions ────────────────────────────────────────────────────────────────────────────────────────────────────
-- Picks, changes or takes back the member's reaction (the same emoji again takes it back; NULL too).
CREATE OR REPLACE FUNCTION app.community_react(p_sub_account_id uuid, p_contact_id uuid, p_target_type text, p_target_id uuid, p_emoji text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_post uuid; v_comment uuid; v_agency uuid; v_old text;
BEGIN
  IF p_emoji IS NOT NULL AND p_emoji NOT IN ('like', 'love', 'celebrate', 'laugh', 'insightful', 'support') THEN
    RAISE EXCEPTION 'pick one of the reactions' USING ERRCODE = '22023';
  END IF;
  IF p_target_type = 'post' THEN
    SELECT p.id, p.agency_id INTO v_post, v_agency FROM public.community_posts p WHERE p.id = p_target_id AND p.sub_account_id = p_sub_account_id;
    IF NOT FOUND OR NOT app.community_post_visible(p_sub_account_id, p_contact_id, v_post) THEN RETURN NULL; END IF;
    SELECT emoji INTO v_old FROM public.community_reactions WHERE post_id = v_post AND contact_id = p_contact_id;
    IF p_emoji IS NULL OR v_old = p_emoji THEN
      DELETE FROM public.community_reactions WHERE post_id = v_post AND contact_id = p_contact_id;
    ELSE
      INSERT INTO public.community_reactions (agency_id, sub_account_id, post_id, contact_id, emoji)
      VALUES (v_agency, p_sub_account_id, v_post, p_contact_id, p_emoji)
      ON CONFLICT (post_id, contact_id) WHERE post_id IS NOT NULL DO UPDATE SET emoji = EXCLUDED.emoji;
    END IF;
    RETURN app.community_reaction_summary(v_post, NULL, p_contact_id);
  ELSIF p_target_type = 'comment' THEN
    SELECT cc.id, cc.agency_id, cc.post_id INTO v_comment, v_agency, v_post FROM public.community_comments cc
    WHERE cc.id = p_target_id AND cc.sub_account_id = p_sub_account_id;
    IF NOT FOUND OR NOT app.community_post_visible(p_sub_account_id, p_contact_id, v_post)
       OR (EXISTS (SELECT 1 FROM public.community_moderation_hides h WHERE h.comment_id = v_comment)
           AND app.community_moderator_role(p_sub_account_id, p_contact_id, (SELECT community_id FROM public.community_posts WHERE id = v_post)) IS NULL) THEN
      RETURN NULL;
    END IF;
    SELECT emoji INTO v_old FROM public.community_reactions WHERE comment_id = v_comment AND contact_id = p_contact_id;
    IF p_emoji IS NULL OR v_old = p_emoji THEN
      DELETE FROM public.community_reactions WHERE comment_id = v_comment AND contact_id = p_contact_id;
    ELSE
      INSERT INTO public.community_reactions (agency_id, sub_account_id, comment_id, contact_id, emoji)
      VALUES (v_agency, p_sub_account_id, v_comment, p_contact_id, p_emoji)
      ON CONFLICT (comment_id, contact_id) WHERE comment_id IS NOT NULL DO UPDATE SET emoji = EXCLUDED.emoji;
    END IF;
    RETURN app.community_reaction_summary(NULL, v_comment, p_contact_id);
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
-- Who reacted to a post or comment the viewer can open (newest first, up to 200).
CREATE OR REPLACE FUNCTION app.community_reactors(p_sub_account_id uuid, p_contact_id uuid, p_target_type text, p_target_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('emoji', x.emoji, 'contact_id', x.contact_id, 'name', (app.community_author(x.contact_id, NULL) ->> 'name'))
    ORDER BY x.updated_at DESC), '[]'::jsonb)
  FROM (SELECT r.emoji, r.contact_id, r.updated_at FROM public.community_reactions r
        WHERE r.sub_account_id = p_sub_account_id
          AND ((p_target_type = 'post' AND r.post_id = p_target_id AND app.community_post_visible(p_sub_account_id, p_contact_id, p_target_id))
            OR (p_target_type = 'comment' AND r.comment_id = p_target_id
              AND app.community_post_visible(p_sub_account_id, p_contact_id, (SELECT post_id FROM public.community_comments WHERE id = p_target_id))))
        ORDER BY r.updated_at DESC LIMIT 200) x;
$$;
--> statement-breakpoint

-- ── Saved posts, hiding, views ───────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION app.community_save_post(p_sub_account_id uuid, p_contact_id uuid, p_post_id uuid, p_saved boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p record;
BEGIN
  SELECT id, agency_id INTO p FROM public.community_posts WHERE id = p_post_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND OR NOT app.community_post_visible(p_sub_account_id, p_contact_id, p_post_id) THEN RETURN NULL; END IF;
  IF coalesce(p_saved, false) THEN
    IF (SELECT count(*) FROM public.community_saved_posts WHERE contact_id = p_contact_id) >= 1000 THEN
      RAISE EXCEPTION 'you can save up to 1,000 posts' USING ERRCODE = '54000';
    END IF;
    INSERT INTO public.community_saved_posts (agency_id, sub_account_id, post_id, contact_id) VALUES (p.agency_id, p_sub_account_id, p.id, p_contact_id)
    ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.community_saved_posts WHERE post_id = p.id AND contact_id = p_contact_id;
  END IF;
  RETURN coalesce(p_saved, false);
END; $$;
--> statement-breakpoint
-- The member's saved posts, newest saved first, only those they can still open.
CREATE OR REPLACE FUNCTION app.student_saved_posts(p_sub_account_id uuid, p_contact_id uuid, p_offset integer, p_limit integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH o AS (SELECT least(greatest(coalesce(p_offset, 0), 0), 10000) AS off, least(greatest(coalesce(p_limit, 1), 1), 50) AS lim),
  s AS (
    SELECT sp.post_id, sp.created_at AS saved_at, row_number() OVER (ORDER BY sp.created_at DESC, sp.post_id) AS n
    FROM public.community_saved_posts sp JOIN public.community_posts p ON p.id = sp.post_id JOIN public.communities c ON c.id = p.community_id
    WHERE sp.contact_id = p_contact_id AND sp.sub_account_id = p_sub_account_id AND app.in_portal(c.portal_id)
      AND app.community_post_visible(p_sub_account_id, p_contact_id, sp.post_id)
  )
  SELECT CASE WHEN NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN NULL ELSE jsonb_build_object(
    'offset', o.off,
    'has_more', EXISTS (SELECT 1 FROM s WHERE s.n > o.off + o.lim),
    'posts', coalesce((SELECT jsonb_agg(app.community_post_card(s.post_id, p_contact_id)
        || jsonb_build_object('saved_at', s.saved_at, 'community', (SELECT c.name FROM public.communities c JOIN public.community_posts p ON p.community_id = c.id WHERE p.id = s.post_id))
        ORDER BY s.n) FROM s WHERE s.n > o.off AND s.n <= o.off + o.lim), '[]'::jsonb)) END
  FROM o;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.community_hide_for_me(p_sub_account_id uuid, p_contact_id uuid, p_post_id uuid, p_hidden boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p record;
BEGIN
  SELECT id, agency_id INTO p FROM public.community_posts WHERE id = p_post_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND OR NOT app.community_post_visible(p_sub_account_id, p_contact_id, p_post_id) THEN RETURN NULL; END IF;
  IF coalesce(p_hidden, false) THEN
    INSERT INTO public.community_hidden_posts (agency_id, sub_account_id, post_id, contact_id) VALUES (p.agency_id, p_sub_account_id, p.id, p_contact_id)
    ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.community_hidden_posts WHERE post_id = p.id AND contact_id = p_contact_id;
  END IF;
  RETURN coalesce(p_hidden, false);
END; $$;
--> statement-breakpoint
-- A moderator hides a post or comment from everyone (or shows it again). Resolves open reports about it when hiding.
CREATE OR REPLACE FUNCTION app.student_mod_hide(p_sub_account_id uuid, p_contact_id uuid, p_target_type text, p_target_id uuid, p_hidden boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_community uuid; v_agency uuid;
BEGIN
  IF p_target_type = 'post' THEN
    SELECT community_id, agency_id INTO v_community, v_agency FROM public.community_posts WHERE id = p_target_id AND sub_account_id = p_sub_account_id;
  ELSIF p_target_type = 'comment' THEN
    SELECT p.community_id, cc.agency_id INTO v_community, v_agency FROM public.community_comments cc JOIN public.community_posts p ON p.id = cc.post_id
    WHERE cc.id = p_target_id AND cc.sub_account_id = p_sub_account_id;
  ELSE
    RETURN false;
  END IF;
  IF v_community IS NULL OR app.community_moderator_role(p_sub_account_id, p_contact_id, v_community) IS NULL THEN RETURN false; END IF;
  IF coalesce(p_hidden, false) THEN
    INSERT INTO public.community_moderation_hides (agency_id, sub_account_id, post_id, comment_id, hidden_by_contact_id)
    VALUES (v_agency, p_sub_account_id, CASE WHEN p_target_type = 'post' THEN p_target_id END, CASE WHEN p_target_type = 'comment' THEN p_target_id END, p_contact_id)
    ON CONFLICT DO NOTHING;
    UPDATE public.community_reports SET status = 'resolved', resolved_by_contact_id = p_contact_id, resolved_at = now()
    WHERE status = 'open' AND sub_account_id = p_sub_account_id
      AND ((p_target_type = 'post' AND post_id = p_target_id) OR (p_target_type = 'comment' AND comment_id = p_target_id));
  ELSE
    DELETE FROM public.community_moderation_hides WHERE sub_account_id = p_sub_account_id
      AND ((p_target_type = 'post' AND post_id = p_target_id) OR (p_target_type = 'comment' AND comment_id = p_target_id));
  END IF;
  RETURN true;
END; $$;
--> statement-breakpoint
-- A member opened a post: one more view.
CREATE OR REPLACE FUNCTION app.community_post_view(p_sub_account_id uuid, p_contact_id uuid, p_post_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p record;
BEGIN
  SELECT id, agency_id INTO p FROM public.community_posts WHERE id = p_post_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND OR NOT app.community_post_visible(p_sub_account_id, p_contact_id, p_post_id) THEN RETURN; END IF;
  INSERT INTO public.community_post_stats (post_id, agency_id, sub_account_id, view_count) VALUES (p.id, p.agency_id, p_sub_account_id, 1)
  ON CONFLICT (post_id) DO UPDATE SET view_count = public.community_post_stats.view_count + 1;
END; $$;
--> statement-breakpoint

-- ── Reports ──────────────────────────────────────────────────────────────────────────────────────────────────────
-- A member reports a post, a comment or another member. One open report per reporter and target (a second one just
-- answers the first), 30 open reports per member at most.
CREATE OR REPLACE FUNCTION app.community_report(p_sub_account_id uuid, p_contact_id uuid, p_target_type text, p_target_id uuid, p_reason text, p_note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid; v_id uuid; v_post uuid; v_author uuid; v_portal uuid;
BEGIN
  IF p_reason NOT IN ('spam', 'harassment', 'inappropriate', 'other') THEN RAISE EXCEPTION 'pick a reason' USING ERRCODE = '22023'; END IF;
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account_id;
  IF p_target_type = 'post' THEN
    SELECT author_contact_id INTO v_author FROM public.community_posts WHERE id = p_target_id AND sub_account_id = p_sub_account_id;
    IF NOT FOUND OR NOT app.community_post_visible(p_sub_account_id, p_contact_id, p_target_id) THEN RETURN NULL; END IF;
  ELSIF p_target_type = 'comment' THEN
    SELECT post_id, author_contact_id INTO v_post, v_author FROM public.community_comments WHERE id = p_target_id AND sub_account_id = p_sub_account_id;
    IF NOT FOUND OR NOT app.community_post_visible(p_sub_account_id, p_contact_id, v_post) THEN RETURN NULL; END IF;
  ELSIF p_target_type = 'member' THEN
    IF NOT app.student_has_access(p_sub_account_id, p_contact_id)
       OR NOT EXISTS (SELECT 1 FROM app.portal_people(p_sub_account_id) pp WHERE pp.contact_id = p_target_id) THEN RETURN NULL; END IF;
    v_author := p_target_id;
    v_portal := app.current_portal();
  ELSE
    RETURN NULL;
  END IF;
  IF v_author = p_contact_id THEN RAISE EXCEPTION 'you can''t report yourself' USING ERRCODE = '22023'; END IF;
  IF (SELECT count(*) FROM public.community_reports WHERE reporter_contact_id = p_contact_id AND status = 'open') >= 30 THEN
    RAISE EXCEPTION 'too many open reports' USING ERRCODE = '54000';
  END IF;
  INSERT INTO public.community_reports (agency_id, sub_account_id, portal_id, reporter_contact_id, target_type, post_id, comment_id, member_contact_id, reason, note)
  VALUES (v_agency, p_sub_account_id, v_portal, p_contact_id, p_target_type,
    CASE WHEN p_target_type = 'post' THEN p_target_id END, CASE WHEN p_target_type = 'comment' THEN p_target_id END,
    CASE WHEN p_target_type = 'member' THEN p_target_id END, p_reason, left(nullif(btrim(p_note), ''), 500))
  ON CONFLICT (reporter_contact_id, target_type, coalesce(post_id, comment_id, member_contact_id)) WHERE status = 'open' DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    SELECT id INTO v_id FROM public.community_reports WHERE reporter_contact_id = p_contact_id AND status = 'open' AND target_type = p_target_type
      AND coalesce(post_id, comment_id, member_contact_id) = p_target_id;
    RETURN jsonb_build_object('id', v_id, 'created', false);
  END IF;
  RETURN jsonb_build_object('id', v_id, 'created', true);
END; $$;
--> statement-breakpoint
-- Whether the viewer moderates where a report points: the community of the post or comment, or (for a member) the
-- main community of the report's portal.
CREATE OR REPLACE FUNCTION app.community_report_moderator(p_sub_account_id uuid, p_contact_id uuid, p_report_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((SELECT app.community_moderator_role(p_sub_account_id, p_contact_id, coalesce(
      (SELECT p.community_id FROM public.community_posts p WHERE p.id = r.post_id),
      (SELECT p.community_id FROM public.community_comments cc JOIN public.community_posts p ON p.id = cc.post_id WHERE cc.id = r.comment_id),
      (SELECT c.id FROM public.communities c WHERE c.sub_account_id = r.sub_account_id AND c.kind = 'general' AND c.portal_id = r.portal_id LIMIT 1))) IS NOT NULL
    FROM public.community_reports r WHERE r.id = p_report_id AND r.sub_account_id = p_sub_account_id), false);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.community_report_moderator(uuid, uuid, uuid) FROM public;
--> statement-breakpoint
-- Open reports a portal moderator can act on in one community (and, in the main community, reports about members),
-- one row per reported thing with how many reported it and why.
CREATE OR REPLACE FUNCTION app.student_mod_reports(p_sub_account_id uuid, p_contact_id uuid, p_community_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH r AS (
    SELECT r.*, coalesce(r.post_id, (SELECT cc.post_id FROM public.community_comments cc WHERE cc.id = r.comment_id)) AS on_post
    FROM public.community_reports r
    WHERE r.sub_account_id = p_sub_account_id AND r.status = 'open'
      AND (EXISTS (SELECT 1 FROM public.community_posts p WHERE p.id = r.post_id AND p.community_id = p_community_id)
        OR EXISTS (SELECT 1 FROM public.community_comments cc JOIN public.community_posts p ON p.id = cc.post_id WHERE cc.id = r.comment_id AND p.community_id = p_community_id)
        OR (r.target_type = 'member' AND EXISTS (SELECT 1 FROM public.communities c WHERE c.id = p_community_id AND c.kind = 'general' AND c.portal_id = r.portal_id)))
  ), g AS (
    SELECT target_type, coalesce(post_id, comment_id, member_contact_id) AS target_id, min(on_post::text)::uuid AS post_id,
      count(*)::int AS reports, jsonb_agg(DISTINCT reason) AS reasons, min(created_at) AS first_at, (array_agg(id ORDER BY created_at))[1] AS report_id,
      (array_agg(note ORDER BY created_at) FILTER (WHERE note IS NOT NULL))[1] AS note
    FROM r GROUP BY 1, 2
  )
  SELECT CASE WHEN app.community_moderator_role(p_sub_account_id, p_contact_id, p_community_id) IS NULL THEN NULL ELSE coalesce((
    SELECT jsonb_agg(jsonb_build_object('report_id', g.report_id, 'target_type', g.target_type, 'target_id', g.target_id, 'post_id', g.post_id,
      'reports', g.reports, 'reasons', g.reasons, 'note', g.note, 'first_at', g.first_at,
      'hidden', EXISTS (SELECT 1 FROM public.community_moderation_hides h WHERE h.post_id = g.target_id OR h.comment_id = g.target_id),
      'preview', CASE g.target_type
        WHEN 'post' THEN (SELECT jsonb_build_object('title', p.title, 'body', left(p.body, 300), 'author', app.community_author(p.author_contact_id, p.author_user_id))
                          FROM public.community_posts p WHERE p.id = g.target_id)
        WHEN 'comment' THEN (SELECT jsonb_build_object('body', left(cc.body, 300), 'author', app.community_author(cc.author_contact_id, cc.author_user_id))
                             FROM public.community_comments cc WHERE cc.id = g.target_id)
        ELSE jsonb_build_object('author', app.community_author(g.target_id, NULL)) END) ORDER BY g.first_at)
    FROM g), '[]'::jsonb) END;
$$;
--> statement-breakpoint
-- A moderator resolves or dismisses a report: every open report about the same thing closes with it.
CREATE OR REPLACE FUNCTION app.student_mod_resolve_report(p_sub_account_id uuid, p_contact_id uuid, p_report_id uuid, p_status text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.community_reports;
BEGIN
  IF p_status NOT IN ('resolved', 'dismissed') THEN RAISE EXCEPTION 'resolve or dismiss' USING ERRCODE = '22023'; END IF;
  SELECT * INTO r FROM public.community_reports WHERE id = p_report_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND OR NOT app.community_report_moderator(p_sub_account_id, p_contact_id, p_report_id) THEN RETURN false; END IF;
  UPDATE public.community_reports SET status = p_status, resolved_by_contact_id = p_contact_id, resolved_at = now()
  WHERE sub_account_id = p_sub_account_id AND status = 'open' AND target_type = r.target_type
    AND coalesce(post_id, comment_id, member_contact_id) = coalesce(r.post_id, r.comment_id, r.member_contact_id);
  RETURN true;
END; $$;
--> statement-breakpoint

-- ── The composer's choices and the member's posts ────────────────────────────────────────────────────────────────
-- The portal's tags and whether members may add polls (the portal the member is in).
CREATE OR REPLACE FUNCTION app.student_feed_options(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN NULL ELSE jsonb_build_object(
    'tags', coalesce((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'slug', t.slug, 'color', t.color) ORDER BY t.position, t.name)
      FROM public.community_tags t WHERE t.sub_account_id = p_sub_account_id AND app.in_portal(t.portal_id)), '[]'::jsonb),
    'member_polls', coalesce((SELECT bool_and(s.member_polls) FROM public.community_feed_settings s
      WHERE s.sub_account_id = p_sub_account_id AND app.in_portal(s.portal_id)), true)) END;
$$;
--> statement-breakpoint
-- A member's posts in the communities the viewer is in (their profile's Posts tab).
CREATE OR REPLACE FUNCTION app.student_member_posts(p_sub_account_id uuid, p_contact_id uuid, p_member_id uuid, p_offset integer, p_limit integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH o AS (SELECT least(greatest(coalesce(p_offset, 0), 0), 10000) AS off, least(greatest(coalesce(p_limit, 1), 1), 50) AS lim),
  s AS (
    SELECT p.id, row_number() OVER (ORDER BY p.created_at DESC, p.id) AS n
    FROM public.community_posts p JOIN public.communities c ON c.id = p.community_id
    WHERE p.sub_account_id = p_sub_account_id AND p.author_contact_id = p_member_id AND app.in_portal(c.portal_id)
      AND app.community_post_visible(p_sub_account_id, p_contact_id, p.id)
  )
  SELECT CASE WHEN p_member_id IS NULL OR NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN NULL ELSE jsonb_build_object(
    'offset', o.off,
    'has_more', EXISTS (SELECT 1 FROM s WHERE s.n > o.off + o.lim),
    'posts', coalesce((SELECT jsonb_agg(app.community_post_card(s.id, p_contact_id)
        || jsonb_build_object('community', (SELECT c.name FROM public.communities c JOIN public.community_posts p ON p.community_id = c.id WHERE p.id = s.id))
        ORDER BY s.n) FROM s WHERE s.n > o.off AND s.n <= o.off + o.lim), '[]'::jsonb)) END
  FROM o;
$$;
--> statement-breakpoint

-- ── Search ───────────────────────────────────────────────────────────────────────────────────────────────────────
-- 1157's search plus events and tags, filters and tabs. p_filters: {"kind": "all" | "posts" | "comments" | "members" |
-- "courses" | "events" | "tags", "community_id": "<uuid>", "tag": "<slug>"}. Ten of each kind for "all", 30 for one kind.
-- Only what the member can open: posts and comments of their communities (never locked or hidden groups, never
-- content a moderator hid), published courses of their portal, lessons of their courses, events of their communities.
CREATE OR REPLACE FUNCTION app.student_search_v2(p_sub_account_id uuid, p_contact_id uuid, p_q text, p_filters jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_q text := left(lower(trim(coalesce(p_q, ''))), 100); v_like text;
  v_kind text := CASE WHEN p_filters ->> 'kind' IN ('posts', 'comments', 'members', 'courses', 'events', 'tags') THEN p_filters ->> 'kind' ELSE 'all' END;
  v_community uuid; v_tag text := nullif(left(coalesce(p_filters ->> 'tag', ''), 40), ''); v_lim int;
BEGIN
  IF (char_length(v_q) < 2 AND v_tag IS NULL) OR NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN NULL; END IF;
  BEGIN v_community := nullif(p_filters ->> 'community_id', '')::uuid; EXCEPTION WHEN others THEN v_community := NULL; END;
  v_lim := CASE WHEN v_kind = 'all' THEN 10 ELSE 30 END;
  v_like := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  RETURN jsonb_build_object(
    'kind', v_kind,
    'posts', CASE WHEN v_kind IN ('all', 'posts') THEN coalesce((SELECT jsonb_agg(x.j ORDER BY x.created_at DESC) FROM (
      SELECT p.created_at, jsonb_build_object('id', p.id, 'community_id', p.community_id, 'community', c.name, 'title', p.title,
        'body', left(p.body, 300), 'author', app.community_author(p.author_contact_id, p.author_user_id), 'created_at', p.created_at,
        'comment_count', p.comment_count, 'like_count', p.like_count,
        'tags', coalesce((SELECT jsonb_agg(jsonb_build_object('name', t.name, 'slug', t.slug, 'color', t.color) ORDER BY t.position)
          FROM public.community_post_tags pt JOIN public.community_tags t ON t.id = pt.tag_id WHERE pt.post_id = p.id), '[]'::jsonb)) AS j
      FROM public.community_posts p JOIN public.communities c ON c.id = p.community_id
      WHERE p.sub_account_id = p_sub_account_id
        AND (char_length(v_q) < 2 OR lower(coalesce(p.title, '')) LIKE v_like OR lower(p.body) LIKE v_like)
        AND (v_community IS NULL OR p.community_id = v_community)
        AND (v_tag IS NULL OR EXISTS (SELECT 1 FROM public.community_post_tags pt JOIN public.community_tags t ON t.id = pt.tag_id WHERE pt.post_id = p.id AND t.slug = v_tag))
        AND app.community_post_visible(p_sub_account_id, p_contact_id, p.id)
      ORDER BY p.created_at DESC LIMIT v_lim) x), '[]'::jsonb) ELSE '[]'::jsonb END,
    'comments', CASE WHEN v_kind IN ('all', 'comments') AND char_length(v_q) >= 2 THEN coalesce((SELECT jsonb_agg(x.j ORDER BY x.created_at DESC) FROM (
      SELECT cc.created_at, jsonb_build_object('id', cc.id, 'post_id', p.id, 'community_id', p.community_id, 'post', coalesce(p.title, left(p.body, 80)),
        'body', left(cc.body, 300), 'author', app.community_author(cc.author_contact_id, cc.author_user_id), 'created_at', cc.created_at) AS j
      FROM public.community_comments cc JOIN public.community_posts p ON p.id = cc.post_id
      WHERE cc.sub_account_id = p_sub_account_id AND lower(cc.body) LIKE v_like
        AND (v_community IS NULL OR p.community_id = v_community)
        AND (v_tag IS NULL OR EXISTS (SELECT 1 FROM public.community_post_tags pt JOIN public.community_tags t ON t.id = pt.tag_id WHERE pt.post_id = p.id AND t.slug = v_tag))
        AND app.community_post_visible(p_sub_account_id, p_contact_id, p.id)
        AND (NOT EXISTS (SELECT 1 FROM public.community_moderation_hides h WHERE h.comment_id = cc.id)
          OR app.community_moderator_role(p_sub_account_id, p_contact_id, p.community_id) IS NOT NULL)
      ORDER BY cc.created_at DESC LIMIT v_lim) x), '[]'::jsonb) ELSE '[]'::jsonb END,
    'members', CASE WHEN v_kind IN ('all', 'members') AND char_length(v_q) >= 2 AND v_community IS NULL AND v_tag IS NULL THEN
      coalesce((SELECT jsonb_agg(jsonb_build_object('contact_id', x.contact_id, 'name', x.name, 'team', x.team) ORDER BY x.name) FROM (
      SELECT pm.contact_id, app.member_display_name(pm.contact_id) AS name, pm.team
      FROM app.portal_people(p_sub_account_id) pm
      WHERE lower(app.member_display_name(pm.contact_id)) LIKE v_like
      ORDER BY 2 LIMIT v_lim) x), '[]'::jsonb) ELSE '[]'::jsonb END,
    'courses', CASE WHEN v_kind IN ('all', 'courses') AND char_length(v_q) >= 2 AND v_community IS NULL AND v_tag IS NULL THEN
      coalesce((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'title', x.title, 'access', x.access) ORDER BY x.title) FROM (
      SELECT co.id, co.title, EXISTS (SELECT 1 FROM public.course_enrollments e WHERE e.course_id = co.id AND e.contact_id = p_contact_id AND e.status = 'active') AS access
      FROM public.courses co
      WHERE co.sub_account_id = p_sub_account_id AND co.status = 'published' AND app.in_portal(co.portal_id)
        AND (lower(co.title) LIKE v_like OR lower(coalesce(co.description, '')) LIKE v_like)
      ORDER BY co.title LIMIT v_lim) x), '[]'::jsonb) ELSE '[]'::jsonb END,
    'lessons', CASE WHEN v_kind IN ('all', 'courses') AND char_length(v_q) >= 2 AND v_community IS NULL AND v_tag IS NULL THEN
      coalesce((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'title', x.title, 'course_id', x.course_id, 'course', x.course) ORDER BY x.course, x.title) FROM (
      SELECT l.id, l.title, co.id AS course_id, co.title AS course
      FROM public.course_lessons l
      JOIN public.course_modules m ON m.id = l.module_id
      JOIN public.courses co ON co.id = m.course_id
      JOIN public.course_enrollments e ON e.course_id = co.id AND e.contact_id = p_contact_id AND e.status = 'active'
      WHERE co.sub_account_id = p_sub_account_id AND app.course_visible(co.status, e.source) AND app.in_portal(co.portal_id) AND lower(l.title) LIKE v_like
      ORDER BY co.title, l.title LIMIT v_lim) x), '[]'::jsonb) ELSE '[]'::jsonb END,
    'events', CASE WHEN v_kind IN ('all', 'events') AND char_length(v_q) >= 2 AND v_tag IS NULL THEN coalesce((SELECT jsonb_agg(x.j ORDER BY x.starts_at DESC) FROM (
      SELECT ev.starts_at, jsonb_build_object('id', ev.id, 'title', ev.title, 'community_id', cm.id, 'community', cm.name, 'starts_at', ev.starts_at,
        'repeat', ev.repeat, 'location', ev.location) AS j
      FROM public.community_events ev JOIN public.communities cm ON cm.id = ev.community_id
      WHERE ev.sub_account_id = p_sub_account_id AND (lower(ev.title) LIKE v_like OR lower(coalesce(ev.description, '')) LIKE v_like)
        AND (v_community IS NULL OR cm.id = v_community)
        AND app.community_is_member(p_sub_account_id, p_contact_id, cm.id)
      ORDER BY ev.starts_at DESC LIMIT v_lim) x), '[]'::jsonb) ELSE '[]'::jsonb END,
    'tags', CASE WHEN v_kind IN ('all', 'tags') AND char_length(v_q) >= 2 THEN coalesce((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'slug', t.slug, 'color', t.color) ORDER BY t.position, t.name)
      FROM public.community_tags t WHERE t.sub_account_id = p_sub_account_id AND app.in_portal(t.portal_id) AND (lower(t.name) LIKE v_like OR t.slug LIKE v_like)), '[]'::jsonb)
      ELSE '[]'::jsonb END);
END; $$;
--> statement-breakpoint

-- ── Grants: the portal functions are app_service's only; anon and the team's sessions get none ──────────────────
REVOKE ALL ON FUNCTION app.community_post_visible(uuid, uuid, uuid), app.community_extras_check(uuid, uuid, uuid, jsonb),
  app.community_submit_rich_post(uuid, uuid, uuid, text, text, jsonb), app.student_pending_files(uuid, uuid, uuid),
  app.student_post_files(uuid, uuid, uuid), app.student_post_file(uuid, uuid, uuid), app.community_react(uuid, uuid, text, uuid, text),
  app.community_reactors(uuid, uuid, text, uuid), app.community_save_post(uuid, uuid, uuid, boolean), app.student_saved_posts(uuid, uuid, integer, integer),
  app.community_hide_for_me(uuid, uuid, uuid, boolean), app.student_mod_hide(uuid, uuid, text, uuid, boolean), app.community_post_view(uuid, uuid, uuid),
  app.community_report(uuid, uuid, text, uuid, text, text), app.student_mod_reports(uuid, uuid, uuid), app.student_mod_resolve_report(uuid, uuid, uuid, text),
  app.student_feed_options(uuid, uuid), app.student_member_posts(uuid, uuid, uuid, integer, integer), app.student_search_v2(uuid, uuid, text, jsonb)
  FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.community_submit_rich_post(uuid, uuid, uuid, text, text, jsonb), app.student_pending_files(uuid, uuid, uuid),
  app.student_post_files(uuid, uuid, uuid), app.student_post_file(uuid, uuid, uuid), app.community_react(uuid, uuid, text, uuid, text),
  app.community_reactors(uuid, uuid, text, uuid), app.community_save_post(uuid, uuid, uuid, boolean), app.student_saved_posts(uuid, uuid, integer, integer),
  app.community_hide_for_me(uuid, uuid, uuid, boolean), app.student_mod_hide(uuid, uuid, text, uuid, boolean), app.community_post_view(uuid, uuid, uuid),
  app.community_report(uuid, uuid, text, uuid, text, text), app.student_mod_reports(uuid, uuid, uuid), app.student_mod_resolve_report(uuid, uuid, uuid, text),
  app.student_feed_options(uuid, uuid), app.student_member_posts(uuid, uuid, uuid, integer, integer), app.student_search_v2(uuid, uuid, text, jsonb)
  TO app_service;
