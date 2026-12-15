ALTER TABLE "member_profiles" ADD COLUMN "headline" text;--> statement-breakpoint
ALTER TABLE "member_profiles" ADD COLUMN "links" jsonb;--> statement-breakpoint
ALTER TABLE "member_profiles" ADD CONSTRAINT "member_profiles_headline_check" CHECK ("member_profiles"."headline" is null or char_length("member_profiles"."headline") <= 80);--> statement-breakpoint
ALTER TABLE "member_profiles" ADD CONSTRAINT "member_profiles_links_check" CHECK ("member_profiles"."links" is null or (jsonb_typeof("member_profiles"."links") = 'array' and jsonb_array_length("member_profiles"."links") <= 5));--> statement-breakpoint

-- Members tab: a headline and links on profiles (docs/COMMUNITY.md "Members tab"). A member writes a one-line headline
-- (shown under their name on their card and profile) and up to 5 links on My profile; the profile page shows an About
-- section with the bio, headline and links, only when there's something in it.
--
-- Additive: two columns with checks, an audit trigger, a new function; app.member_directory and app.student_profile are
-- replaced with the same signatures and grants. The old single `link` stays: saving links also sets it to the first one,
-- and profiles saved before have their `link` read as their only link.

-- Changes to the headline and links are audited like the rest of the profile.
CREATE TRIGGER audit_about AFTER UPDATE OF headline, links ON public.member_profiles FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

-- A profile's links: the saved list, else the old single link.
CREATE FUNCTION app.member_links(p_links jsonb, p_link text) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(p_links, CASE WHEN p_link IS NOT NULL THEN jsonb_build_array(p_link) END, '[]'::jsonb);
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.member_links(jsonb, text) FROM public, anon, authenticated;
--> statement-breakpoint

-- Saves the member's headline and links from My profile, after the signed student session. Links keep only web
-- addresses (http or https, up to 300 characters), without repeats, at most 5; the first is also saved as `link`.
-- False without access.
CREATE FUNCTION app.student_save_about(p_sub_account_id uuid, p_contact_id uuid, p_headline text, p_links jsonb) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c record;
  v_headline text := left(nullif(trim(regexp_replace(coalesce(p_headline, ''), '\s+', ' ', 'g')), ''), 80);
  v_links jsonb;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN false; END IF;
  IF p_links IS NOT NULL AND jsonb_typeof(p_links) <> 'array' THEN
    RAISE EXCEPTION 'Links must be a list.' USING ERRCODE = '22023';
  END IF;
  SELECT coalesce(jsonb_agg(u ORDER BY n), '[]'::jsonb) INTO v_links FROM (
    SELECT u, min(n) AS n FROM (
      SELECT trim(e.value #>> '{}') AS u, e.n
      FROM jsonb_array_elements(coalesce(p_links, '[]'::jsonb)) WITH ORDINALITY AS e(value, n)
      WHERE jsonb_typeof(e.value) = 'string'
    ) s
    WHERE u ~* '^https?://[^[:space:]"<>]+$' AND length(u) <= 300
    GROUP BY u ORDER BY min(n) LIMIT 5
  ) t;
  SELECT agency_id, sub_account_id INTO c FROM public.contacts WHERE id = p_contact_id AND sub_account_id = p_sub_account_id;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.member_profiles AS mp (agency_id, sub_account_id, contact_id, headline, links, link)
  VALUES (c.agency_id, c.sub_account_id, p_contact_id, v_headline, v_links, v_links ->> 0)
  ON CONFLICT (contact_id) DO UPDATE SET headline = excluded.headline, links = excluded.links, link = excluded.link
  WHERE (mp.headline, mp.links, mp.link) IS DISTINCT FROM (excluded.headline, excluded.links, excluded.link);
  RETURN true;
END; $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.student_save_about(uuid, uuid, text, jsonb) FROM public, anon, authenticated;
--> statement-breakpoint

GRANT EXECUTE ON FUNCTION app.student_save_about(uuid, uuid, text, jsonb) TO app_service;
--> statement-breakpoint

-- The directory as JSON (1161), now with each person's headline and links; search also looks in the headline.
CREATE OR REPLACE FUNCTION app.member_directory(p_sub_account_id uuid, p_viewer uuid, p_q text, p_filter text, p_sort text,
  p_limit integer, p_offset integer, p_only uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_q text := lower(left(nullif(trim(coalesce(p_q, '')), ''), 60));
  v_filter text := CASE WHEN p_filter IN ('team', 'admins') THEN 'admins' WHEN p_filter = 'online' THEN 'online' ELSE 'all' END;
  v_sort text := CASE WHEN p_sort IN ('newest', 'name') THEN p_sort ELSE 'recent' END;
  v_limit int := least(greatest(coalesce(p_limit, 30), 1), 100);
  v_offset int := greatest(coalesce(p_offset, 0), 0);
  v_online timestamptz := now() - interval '5 minutes';
  v jsonb;
BEGIN
  WITH d AS (
    SELECT x.*, (x.team OR x.role IN ('owner', 'admin', 'moderator')) AS staff, coalesce(x.last_active > v_online, false) AS online,
      mp.headline, app.member_links(mp.links, mp.link) AS links
    FROM app.portal_directory(p_sub_account_id) x
    LEFT JOIN public.member_profiles mp ON mp.contact_id = x.contact_id
    WHERE p_only IS NULL OR x.contact_id = p_only
  ), f AS (
    SELECT d.*, row_number() OVER (ORDER BY
        CASE WHEN v_sort = 'name' THEN lower(d.name) END,
        CASE WHEN v_sort = 'newest' THEN d.joined_at END DESC NULLS LAST,
        CASE WHEN v_sort = 'recent' THEN d.last_active END DESC NULLS LAST,
        d.joined_at DESC NULLS LAST, lower(d.name), d.contact_id) AS rn
    FROM d
    WHERE (v_filter <> 'admins' OR d.staff) AND (v_filter <> 'online' OR d.online)
      AND (v_q IS NULL OR position(v_q IN lower(d.name)) > 0 OR position(v_q IN d.handle) > 0
        OR position(v_q IN lower(coalesce(d.location, ''))) > 0 OR position(v_q IN lower(coalesce(d.headline, ''))) > 0)
  )
  SELECT jsonb_build_object(
    'filter', v_filter, 'sort', v_sort, 'offset', v_offset, 'limit', v_limit,
    'community', (SELECT jsonb_build_object('id', c.id, 'name', c.name, 'description', c.description, 'cover_image_url', c.cover_image_url)
      FROM public.communities c WHERE c.sub_account_id = p_sub_account_id AND c.kind = 'general' ORDER BY c.created_at LIMIT 1),
    'counts', (SELECT jsonb_build_object('members', count(*), 'admins', count(*) FILTER (WHERE d.staff), 'team', count(*) FILTER (WHERE d.staff),
      'online', count(*) FILTER (WHERE d.online)) FROM d),
    'total', (SELECT count(*) FROM f),
    'members', coalesce((SELECT jsonb_agg(jsonb_build_object('contact_id', f.contact_id, 'name', f.name, 'handle', f.handle,
        'role', f.role, 'team', f.team, 'points', f.points, 'level', app.community_level(f.points), 'headline', f.headline,
        'bio', f.bio, 'link', f.link, 'links', f.links, 'location', f.location, 'avatar_url', f.avatar_url,
        'joined_at', f.joined_at, 'last_active', f.last_active, 'online', f.online,
        'me', p_viewer IS NOT NULL AND f.contact_id = p_viewer) ORDER BY f.rn)
      FROM f WHERE f.rn > v_offset AND f.rn <= v_offset + v_limit), '[]'::jsonb)
  ) INTO v;
  RETURN v;
END; $$;
--> statement-breakpoint

-- My profile (1161), now with the headline and links.
CREATE OR REPLACE FUNCTION app.student_profile(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN NULL ELSE (
    SELECT jsonb_build_object('name', app.member_display_name(p_contact_id), 'full_name', app.member_full_name(p_contact_id),
      'headline', mp.headline, 'bio', mp.bio, 'link', mp.link, 'links', app.member_links(mp.links, mp.link),
      'location', mp.location, 'avatar_url', mp.avatar_url,
      'notify_replies', coalesce(mp.notify_replies, true), 'notify_announcements', coalesce(mp.notify_announcements, true),
      'notify_unlocks', coalesce(mp.notify_unlocks, true),
      'points', pts.points, 'level', app.community_level(pts.points))
    FROM (SELECT coalesce((SELECT p.points FROM app.community_points(p_sub_account_id, '-infinity') p WHERE p.contact_id = p_contact_id), 0) AS points) pts
    LEFT JOIN public.member_profiles mp ON mp.contact_id = p_contact_id AND mp.sub_account_id = p_sub_account_id) END;
$$;
